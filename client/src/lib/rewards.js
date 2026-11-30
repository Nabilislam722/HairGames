import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useReadContracts, useWatchAsset, useWriteContract } from "wagmi";
import { decodeEventLog, encodeEventTopics, formatUnits, pad, parseAbi } from "viem";
import { hemi } from "@/lib/hemi";
import { useHemiNetwork } from "@/lib/useHemiNetwork";
import { EXPLORER_URL } from "@/lib/activity";

/*
 * Rewards: tokens the team allocates to a wallet, which the player claims on Hemi. Weekly event
 * prizes pay HEMI. Each token has its own claim contract (contract/contracts/RewardDistributor.sol):
 * the team allocates an amount to each wallet, and the page shows the connected wallet what it's
 * eligible to claim. The page uses three of its functions:
 *
 *   allocated(account)  everything ever allocated to the wallet, in base units. Allocations add up,
 *                       so each week's prizes can go on top of what's already there.
 *   claimed(account)    how much of that the wallet has already claimed
 *   claim()             sends allocated - claimed to msg.sender
 *
 * The wallet's history (prizes added, claims, prizes taken back) comes from the contract's events,
 * read through the Hemi explorer's log search, which also gives each event its time.
 *
 * The HEMI contract is deployed at the address below; VITE_HEMI_REWARDS_CONTRACT overrides it, e.g.
 * for a test deployment. A token without a contract address isn't shown.
 */

export const REWARD_TOKENS = {
  HEMI: {
    symbol: "HEMI",
    name: "Weekly event prize",
    address: "0x99e3dE3817F6081B2568208337ef83295b7f591D",
    decimals: 18,
    logo: "/hemi.png",
    color: "#ff3d00",
    contract: import.meta.env.VITE_HEMI_REWARDS_CONTRACT || "0x1ab60663e02A502808575Fc8EF4f8daF46De056B",
  },
};

// The parts of contract/contracts/RewardDistributor.sol this page uses. The errors let a failed claim
// be explained in words.
export const CLAIM_ABI = parseAbi([
  "function allocated(address account) view returns (uint256)",
  "function claimed(address account) view returns (uint256)",
  "function claim()",
  "error NothingToClaim()",
  "error EnforcedPause()",
]);

// The contract's events the history is built from.
const HISTORY_ABI = parseAbi([
  "event Allocated(address indexed account, uint256 indexed batchId, uint256 amount, uint256 newAllocation)",
  "event Deallocated(address indexed account, uint256 indexed batchId, uint256 amount, uint256 newAllocation)",
  "event Claimed(address indexed account, uint256 amount, address indexed by)",
  "event AllocationBatch(uint256 indexed batchId, address indexed by, string note, uint256 wallets, uint256 total)",
  "event DeallocationBatch(uint256 indexed batchId, address indexed by, string note, uint256 wallets, uint256 total)",
]);
const topicOf = (eventName) => encodeEventTopics({ abi: HISTORY_ABI, eventName })[0];

const LIVE_TOKENS = Object.values(REWARD_TOKENS).filter((t) => t.contract);

/** Whether any claim is set up yet. */
export const CLAIMING_OPEN = LIVE_TOKENS.length > 0;

/** A token amount in base units as a readable number, like 25,000 or 1,250.5. */
export function formatAmount(units, symbol) {
  const n = Number(formatUnits(units, REWARD_TOKENS[symbol].decimals));
  if (n > 0 && n < 0.000001) return "<0.000001";
  return n.toLocaleString("en", { maximumFractionDigits: n > 0 && n < 1 ? 6 : 2 });
}

function claimError(e) {
  const text = e?.shortMessage || e?.message || "";
  if (e?.name === "UserRejectedRequestError" || /user (rejected|denied)|rejected the request/i.test(text)) {
    return "You cancelled the claim in your wallet.";
  }
  const reverted = e?.walk?.((err) => err?.name === "ContractFunctionRevertedError");
  if (reverted?.data?.errorName === "EnforcedPause") return "Claims are paused right now. Try again a little later.";
  if (reverted?.data?.errorName === "NothingToClaim") return "There's nothing left to claim on this wallet.";
  return text.split("\n")[0] || "The claim didn't go through. Try again.";
}

// ─── History ────────────────────────────────────────────────────────────

// The explorer's Etherscan-style log search, decoded. Events this page doesn't use are skipped.
async function explorerLogs(params) {
  const url = new URL("/api", EXPLORER_URL);
  for (const [key, value] of Object.entries({ module: "logs", action: "getLogs", fromBlock: "0", toBlock: "latest", ...params })) {
    url.searchParams.set(key, value);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Explorer answered ${res.status}`);
  const { result } = await res.json();
  // "No logs found" comes back as an empty list; anything that isn't a list is an error message.
  if (!Array.isArray(result)) throw new Error(String(result));
  return result.flatMap((log) => {
    try {
      const { eventName, args } = decodeEventLog({ abi: HISTORY_ABI, topics: log.topics.filter(Boolean), data: log.data });
      return [{
        eventName,
        args,
        tx: log.transactionHash,
        at: new Date(parseInt(log.timeStamp, 16) * 1000),
        order: parseInt(log.blockNumber, 16) * 100000 + parseInt(log.logIndex || "0x0", 16),
      }];
    } catch {
      return [];
    }
  });
}

/**
 * A wallet's history across the reward tokens, newest first. Each entry has a `kind`: "allocated"
 * (a prize was added), "claimed" or "removed" (a prize was taken back), and its batch's note when
 * the team gave it one.
 */
async function loadHistory(address) {
  const walletTopic = pad(address.toLowerCase(), { size: 32 });
  const perToken = await Promise.all(LIVE_TOKENS.map(async (token) => {
    // Every event of this wallet: Allocated, Deallocated and Claimed all index the wallet first.
    const mine = await explorerLogs({ address: token.contract, topic1: walletTopic });
    const has = (name) => mine.some((e) => e.eventName === name);
    const [added, removed] = await Promise.all([
      has("Allocated") ? explorerLogs({ address: token.contract, topic0: topicOf("AllocationBatch") }) : [],
      has("Deallocated") ? explorerLogs({ address: token.contract, topic0: topicOf("DeallocationBatch") }) : [],
    ]);
    const notes = (batches) => new Map(batches.map((b) => [b.args.batchId, b.args.note]));
    const addedNotes = notes(added);
    const removedNotes = notes(removed);

    return mine.flatMap((e) => {
      const base = { id: `${e.tx}-${e.order}`, symbol: token.symbol, tx: e.tx, at: e.at, order: e.order, amount: e.args.amount };
      switch (e.eventName) {
        case "Allocated":
          return [{ ...base, kind: "allocated", note: addedNotes.get(e.args.batchId) || "" }];
        case "Deallocated":
          return [{ ...base, kind: "removed", note: removedNotes.get(e.args.batchId) || "" }];
        case "Claimed":
          return [{ ...base, kind: "claimed", byTeam: e.args.by.toLowerCase() !== address.toLowerCase() }];
        default:
          return [];
      }
    });
  }));
  return perToken.flat().sort((a, b) => b.order - a.order);
}

// ─── The hook ───────────────────────────────────────────────────────────

/**
 * The connected wallet's allocation per token, claim() for each, and its history.
 *
 * Each reward has `allocated`, `claimed` and `claimable` (bigints) and a `state`: "eligible"
 * (something to claim), "claimed" (allocated and all claimed) or "none". `lastClaim` is set when the
 * wallet claimed it on this page: { hash, amount }. `steps` holds the claim in progress per token:
 * { phase: "confirm" | "pending" | "error", hash?, error? }.
 */
export function useRewards(address) {
  const [steps, setSteps] = useState({});
  // Claims made on this page, per token: { hash, amount, claimedAtLeast, at }.
  const [claimedHere, setClaimedHere] = useState({});
  const currentAddress = useRef(address);
  currentAddress.current = address;

  // A new wallet starts from a clean slate.
  useEffect(() => {
    setSteps({});
    setClaimedHere({});
  }, [address]);

  const reads = useReadContracts({
    contracts: !address
      ? []
      : LIVE_TOKENS.flatMap((t) => ["allocated", "claimed"].map((functionName) => ({
          address: t.contract,
          abi: CLAIM_ABI,
          functionName,
          args: [address],
          chainId: hemi.id,
        }))),
    query: { enabled: !!address && LIVE_TOKENS.length > 0, refetchInterval: 30000 },
  });
  const refetch = reads.refetch;

  const historyQuery = useQuery({
    queryKey: ["reward-history", address, LIVE_TOKENS.map((t) => t.contract)],
    queryFn: () => loadHistory(address),
    enabled: !!address && LIVE_TOKENS.length > 0,
    staleTime: 30000,
  });
  const refetchHistory = historyQuery.refetch;

  const rewards = useMemo(() => LIVE_TOKENS.map((token, i) => {
    let allocated = 0n;
    let claimed = 0n;
    const [a, c] = [reads.data?.[i * 2], reads.data?.[i * 2 + 1]];
    if (a?.status === "success") allocated = a.result;
    if (c?.status === "success") claimed = c.result;
    // Right after a claim, an RPC node that hasn't seen it yet would still show it as claimable.
    const here = claimedHere[token.symbol];
    if (here && claimed < here.claimedAtLeast) claimed = here.claimedAtLeast;
    if (allocated < claimed) allocated = claimed;
    const claimable = allocated - claimed;
    return {
      token,
      allocated,
      claimed,
      claimable,
      state: claimable > 0n ? "eligible" : allocated > 0n ? "claimed" : "none",
      lastClaim: here ? { hash: here.hash, amount: here.amount } : null,
    };
  }), [reads.data, claimedHere]);

  // The explorer can take a few seconds to show a new claim, so claims made here are added right away.
  const history = useMemo(() => {
    const entries = historyQuery.data ?? [];
    const local = Object.entries(claimedHere)
      .filter(([, c]) => !entries.some((e) => e.tx.toLowerCase() === c.hash.toLowerCase()))
      .map(([symbol, c]) => ({ id: c.hash, symbol, tx: c.hash, at: c.at, amount: c.amount, kind: "claimed", byTeam: false }));
    return {
      entries: [...local, ...entries],
      status: !address ? "idle" : historyQuery.isLoading ? "loading" : historyQuery.isError ? "error" : "ready",
      retry: refetchHistory,
    };
  }, [address, historyQuery.data, historyQuery.isLoading, historyQuery.isError, claimedHere, refetchHistory]);

  let status = "ready";
  if (!address) status = "idle";
  else if (reads.isLoading) status = "loading";
  else if (reads.isError || reads.data?.some((d) => d.status === "failure")) status = "error";

  const publicClient = usePublicClient({ chainId: hemi.id });
  const { writeContractAsync } = useWriteContract();
  const { watchAssetAsync } = useWatchAsset();
  const { ensureHemi } = useHemiNetwork();

  const claim = useCallback(async (reward) => {
    const { token } = reward;
    const symbol = token.symbol;
    const wallet = address;
    const setStep = (step) => {
      if (currentAddress.current !== wallet) return;
      setSteps((s) => {
        const next = { ...s };
        if (step) next[symbol] = step;
        else delete next[symbol];
        return next;
      });
    };

    setStep({ phase: "confirm" });
    try {
      await ensureHemi();
      const hash = await writeContractAsync({ address: token.contract, abi: CLAIM_ABI, functionName: "claim", chainId: hemi.id });
      setStep({ phase: "pending", hash });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        throw new Error("The claim transaction failed on chain. Your reward is still here, so you can try again.");
      }
      if (currentAddress.current !== wallet) return;
      setClaimedHere((c) => ({
        ...c,
        [symbol]: { hash, amount: reward.claimable, claimedAtLeast: reward.allocated, at: new Date() },
      }));
      setStep(null);
      refetch();
      // Pick up the claim from the explorer once it has indexed it.
      setTimeout(() => refetchHistory(), 4000);
      setTimeout(() => refetchHistory(), 15000);
    } catch (e) {
      setStep({ phase: "error", error: claimError(e) });
      // It may have been claimed already, e.g. from another tab.
      refetch();
    }
  }, [address, ensureHemi, writeContractAsync, publicClient, refetch, refetchHistory]);

  /** Asks the wallet to show a reward token in its list (HEMI isn't there by default). */
  const addToWallet = useCallback(async (symbol) => {
    const token = REWARD_TOKENS[symbol];
    try {
      await watchAssetAsync({
        type: "ERC20",
        options: { address: token.address, symbol: token.symbol, decimals: token.decimals, image: new URL(token.logo, window.location.origin).href },
      });
    } catch {
      // Declined, or the wallet can't add tokens: nothing to do.
    }
  }, [watchAssetAsync]);

  return { rewards, status, steps, claim, addToWallet, retry: refetch, history };
}
