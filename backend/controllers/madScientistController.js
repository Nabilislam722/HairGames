import { randomBytes } from "node:crypto";
import { ethers } from "ethers";
import MadScientistSession, { VERIFIED_SESSION_TTL_MS } from "../models/MadScientistSession.js";
import { ECOSYSTEM_CONTRACTS } from "../config/constants.js";
import { provider, getServerWallet } from "../config/provider.js";
import { MAD_SCIENTIST_ABI, checkRun, findRunStarted, isStartRun, signRunResult } from "../services/madScientist.js";
import { logSuspicious } from "../services/moderation.js";

const HEMI_CHAIN_ID = 43111n;
const RPC_TIMEOUT_MS = 6000;
const START_LOOKUP_TRIES = 6;
const START_CONFIRM_WAIT_MS = 9000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, what) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Hemi RPC timed out reading ${what}`)), RPC_TIMEOUT_MS)),
  ]);

const httpError = (status, message) => Object.assign(new Error(message), { status });
const isHash = (value) => /^0x[0-9a-f]{64}$/.test(value);

function contractAddress() {
  const address = ECOSYSTEM_CONTRACTS.mad_scientist;
  if (!address) throw httpError(503, "Mad Scientist is not connected to its contract yet.");
  return address;
}

const gameContract = () => new ethers.Contract(contractAddress(), MAD_SCIENTIST_ABI, provider);

function sendError(res, error, fallback) {
  if (!error.status) console.error("Mad Scientist error:", error.message);
  res.status(error.status || 500).json({ error: error.status ? error.message : fallback });
}

async function findTransaction(hash) {
  for (let i = 0; i < START_LOOKUP_TRIES; i++) {
    const tx = await withTimeout(provider.getTransaction(hash), "the start transaction").catch(() => null);
    if (tx) return tx;
    await sleep(1500);
  }
  return null;
}

// POST /api/mad-scientist/session { wallet, startTxHash }
// Checks the start transaction (even while it's pending): one session per start.
export const startMadSession = async (req, res) => {
  try {
    const { wallet } = req.body;
    const startTxHash = String(req.body.startTxHash ?? "").toLowerCase();
    if (!wallet || !ethers.isAddress(wallet)) throw httpError(400, "A valid wallet address is required.");
    if (!isHash(startTxHash)) throw httpError(400, "A start transaction is required.");

    const existing = await MadScientistSession.findOne({ startTxHash });
    if (existing) {
      if (existing.wallet !== wallet.toLowerCase()) {
        logSuspicious(req, wallet, "mad_start_reused", "Reused a Mad Scientist run start for another wallet", {
          startTxHash, startedBy: existing.wallet,
        });
        throw httpError(409, "That start transaction belongs to a different run.");
      }
      return res.json({ sessionId: existing.sessionId });
    }

    const tx = await findTransaction(startTxHash);
    if (!tx) throw httpError(404, "Couldn't find your start transaction yet. Please try again.");
    if (
      tx.from.toLowerCase() !== wallet.toLowerCase() ||
      tx.to?.toLowerCase() !== contractAddress().toLowerCase() ||
      !isStartRun(tx.data)
    ) {
      logSuspicious(req, wallet, "mad_foreign_start", "Asked for a run with a transaction that doesn't start one", {
        startTxHash, txFrom: tx.from, txTo: tx.to,
      });
      throw httpError(400, "That transaction doesn't start a Mad Scientist run.");
    }

    try {
      const session = await MadScientistSession.create({ sessionId: ethers.hexlify(randomBytes(32)), startTxHash, wallet });
      res.json({ sessionId: session.sessionId });
    } catch (error) {
      if (error.code !== 11000) throw error;
      res.json({ sessionId: (await MadScientistSession.findOne({ startTxHash })).sessionId });
    }
  } catch (error) {
    sendError(res, error, "Could not start the run. Please try again.");
  }
};

// POST /api/mad-scientist/verify { wallet, sessionId, result }
// Checks the run's result is possible (checkRun) and signs it for the run its start opened.
export const verifyMadRun = async (req, res) => {
  try {
    const { wallet } = req.body;
    const sessionId = String(req.body.sessionId ?? "").toLowerCase();
    if (!wallet || !ethers.isAddress(wallet)) throw httpError(400, "A valid wallet address is required.");
    if (!isHash(sessionId)) throw httpError(400, "Unknown run.");

    const session = await MadScientistSession.findOne({ sessionId, wallet: wallet.toLowerCase() });
    if (!session) throw httpError(404, "This run expired or does not exist. Play a new one.");
    if (session.status === "rejected") throw httpError(400, "This run was rejected.");

    // The first result for a session is the one that counts; asking again returns it, freshly signed.
    if (session.status === "open") {
      const check = checkRun(req.body.result);
      if (!check.ok) {
        session.status = "rejected";
        await session.save();
        logSuspicious(req, wallet, "mad_impossible_run", `Reported a run the game can't produce: ${check.reason}`, {
          sessionId, result: req.body.result,
        });
        throw httpError(400, `The run did not check out (${check.reason}).`);
      }
      Object.assign(session, check.result, {
        status: "verified",
        expiresAt: new Date(Date.now() + VERIFIED_SESSION_TTL_MS),
      });
      await session.save();
    }

    const address = contractAddress();
    const receipt = await provider.waitForTransaction(session.startTxHash, 1, START_CONFIRM_WAIT_MS).catch(() => null);
    if (!receipt) throw httpError(409, "Your run's start isn't confirmed on chain yet. Try again in a moment.");
    if (receipt.status !== 1) throw httpError(409, "Your run's start failed on chain, so this run can't be saved.");
    const started = findRunStarted(receipt, address);
    if (!started || started.player.toLowerCase() !== wallet.toLowerCase()) {
      throw httpError(409, "Your start transaction doesn't match this run.");
    }
    const run = await withTimeout(gameContract().activeRuns(wallet), "your open run");
    if (!run.active || run.runId !== started.runId) {
      throw httpError(409, "You started another run after this one, so this one can't be saved.");
    }

    const result = {
      score: session.score,
      kills: session.kills,
      wave: session.globalWave,
      durationMs: session.durationMs,
      raidId: session.raidId,
    };
    const signature = await signRunResult(getServerWallet(), {
      player: wallet,
      runId: started.runId,
      result,
      sessionId: session.sessionId,
      contract: address,
      chainId: HEMI_CHAIN_ID,
    });

    res.json({
      ...result,
      sessionId: session.sessionId,
      runId: started.runId.toString(),
      submitAfter: Number(run.startedAt) + Math.floor(session.durationMs / 1000),
      signature,
    });
  } catch (error) {
    sendError(res, error, "Could not verify the run. Please try again.");
  }
};
