import { useAccount } from "wagmi";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import {
  Gift, Loader2, CheckCircle2, ExternalLink, Clock3, Plus, Minus, Wallet, TriangleAlert, RotateCw, ArrowDownToLine,
} from "lucide-react";
import { shortAddress } from "@/components/arena/AddressAvatar";
import { SectionHead } from "@/components/arena/Heads";
import { EXPLORER_URL } from "@/lib/activity";
import { useRewards, formatAmount, CLAIMING_OPEN, REWARD_TOKENS } from "@/lib/rewards";
import "@/styles/hg.css";
import "@/styles/rewards.css";

const txUrl = (hash) => `${EXPLORER_URL}/tx/${hash}`;

function formatWhen(date) {
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString(undefined, {
    month: "short", day: "numeric", year: sameYear ? undefined : "numeric", hour: "numeric", minute: "2-digit",
  });
}

// The card for a token the wallet can claim: how much, and the Claim button.
function ClaimCard({ reward, address, step, onClaim }) {
  const { token } = reward;
  const symbol = token.symbol;

  let label = `Claim ${formatAmount(reward.claimable, symbol)} ${symbol}`;
  if (step?.phase === "confirm") label = <><Loader2 size={14} className="spin" /> Confirm in wallet</>;
  else if (step?.phase === "pending") label = <><Loader2 size={14} className="spin" /> Claiming</>;
  else if (step?.phase === "error") label = "Try again";

  return (
    <article className="rwc card eligible" style={{ "--c": token.color }}>
      <div className="rwc-top">
        <img src={token.logo} alt="" className="rwc-logo" width={44} height={44} />
        <div>
          <p className="rwc-kicker">{token.name}</p>
          <p className="rwc-token">{symbol}</p>
        </div>
        <span className="rwc-pill eligible"><CheckCircle2 size={11} /> Eligible</span>
      </div>

      <p className="rwc-lbl">You can claim</p>
      <p className="rwc-amt">{formatAmount(reward.claimable, symbol)}<small>{symbol}</small></p>

      <dl className="rwc-rows">
        <div><dt>Wallet</dt><dd>{shortAddress(address)}</dd></div>
        <div><dt>Claimed so far</dt><dd>{formatAmount(reward.claimed, symbol)} {symbol}</dd></div>
        <div><dt>Network</dt><dd>Hemi</dd></div>
      </dl>

      {step?.phase === "error" && <p className="rwc-err" role="alert">{step.error}</p>}

      <div className="rwc-act" aria-live="polite">
        <button
          type="button"
          className="btn btn-g btn-lg rwc-btn"
          onClick={() => onClaim(reward)}
          disabled={step?.phase === "confirm" || step?.phase === "pending"}
        >
          {label}
        </button>
      </div>

      <p className="rwc-foot">
        {step?.hash ? (
          <a className="rwc-link" href={txUrl(step.hash)} target="_blank" rel="noopener noreferrer">
            View transaction <ExternalLink size={11} />
          </a>
        ) : "Sent straight to your wallet. You only pay the gas."}
      </p>
    </article>
  );
}

// The same card shell for everything that isn't a claim: connect, loading, caught up, not eligible.
function StatusCard({ icon, tone, title, text, children }) {
  return (
    <article className="rwc card rwc-status">
      <span className={`rwc-badge${tone ? ` ${tone}` : ""}`} aria-hidden>{icon}</span>
      <h2 className="rwc-title">{title}</h2>
      <p className="rwc-text">{text}</p>
      {children}
    </article>
  );
}

const NEXT_PRIZE = "Weekly event winners get HEMI, and your next prize will show up here after the event.";

// Shown when there's nothing to claim: right after a claim, after earlier claims, or never allocated.
function CaughtUpCard({ rewards, address, onAddToWallet }) {
  const just = rewards.find(r => r.lastClaim);
  const claimedBefore = rewards.filter(r => r.claimed > 0n);

  if (just) {
    const { token, lastClaim } = just;
    return (
      <StatusCard
        icon={<CheckCircle2 size={24} />}
        tone="ok"
        title="Claimed!"
        text={`${formatAmount(lastClaim.amount, token.symbol)} ${token.symbol} is in your wallet. ${NEXT_PRIZE}`}
      >
        <p className="rwc-links">
          <a className="rwc-link" href={txUrl(lastClaim.hash)} target="_blank" rel="noopener noreferrer">
            View transaction <ExternalLink size={11} />
          </a>
          <button type="button" className="rwc-link" onClick={() => onAddToWallet(token.symbol)}>
            <Plus size={11} /> Add {token.symbol} to wallet
          </button>
        </p>
      </StatusCard>
    );
  }

  if (claimedBefore.length > 0) {
    const totals = claimedBefore.map(r => `${formatAmount(r.claimed, r.token.symbol)} ${r.token.symbol}`).join(" and ");
    return (
      <StatusCard
        icon={<Clock3 size={24} />}
        title="Nothing to claim right now"
        text={`You've claimed ${totals} so far. ${NEXT_PRIZE}`}
      >
        <p className="rwc-links">
          {claimedBefore.map(r => (
            <button key={r.token.symbol} type="button" className="rwc-link" onClick={() => onAddToWallet(r.token.symbol)}>
              <Plus size={11} /> Add {r.token.symbol} to wallet
            </button>
          ))}
        </p>
      </StatusCard>
    );
  }

  return (
    <StatusCard
      icon={<Gift size={24} />}
      title="Not eligible yet"
      text={`${shortAddress(address)} has no rewards to claim right now. ${NEXT_PRIZE}`}
    />
  );
}

const HISTORY_ICON = { allocated: Gift, claimed: ArrowDownToLine, removed: Minus };

function HistoryRow({ entry }) {
  const token = REWARD_TOKENS[entry.symbol];
  const Icon = HISTORY_ICON[entry.kind];
  const amount = formatAmount(entry.amount, entry.symbol);

  let title;
  let detail;
  let sign = "";
  if (entry.kind === "allocated") {
    title = entry.note || token.name;
    detail = "Prize added";
    sign = "+";
  } else if (entry.kind === "removed") {
    title = entry.note || token.name;
    detail = "Taken back by the team";
    sign = "−";
  } else {
    title = "Claimed";
    detail = entry.byTeam ? "Sent to your wallet by the team" : "Sent to your wallet";
  }

  return (
    <li className={`rwh-row ${entry.kind}`}>
      <span className="rwh-ico" aria-hidden><Icon size={16} /></span>
      <div className="rwh-main">
        <p className="rwh-title">{title}</p>
        <p className="rwh-sub">{detail} · {formatWhen(entry.at)}</p>
      </div>
      <p className="rwh-amt">{sign}{amount}<small>{entry.symbol}</small></p>
      <a className="rwh-tx" href={txUrl(entry.tx)} target="_blank" rel="noopener noreferrer" title="View transaction" aria-label="View transaction">
        <ExternalLink size={13} />
      </a>
    </li>
  );
}

// Everything that happened to this wallet's rewards, newest first.
function History({ history }) {
  if (history.status === "idle" || (history.status === "ready" && history.entries.length === 0)) return null;
  return (
    <section className="rwh">
      <SectionHead title="History" count={history.entries.length || null} />
      {history.status === "loading" && history.entries.length === 0 ? (
        <div className="rwh-list" aria-busy="true">
          <div className="tbl-skel" />
          <div className="tbl-skel" />
        </div>
      ) : history.status === "error" && history.entries.length === 0 ? (
        <p className="rwh-msg">
          Your history couldn't load right now.{" "}
          <button type="button" className="rwc-link" onClick={() => history.retry()}><RotateCw size={11} /> Try again</button>
        </p>
      ) : (
        <ul className="rwh-list">
          {history.entries.map(e => <HistoryRow key={e.id} entry={e} />)}
        </ul>
      )}
    </section>
  );
}

export default function Rewards() {
  const { address, isConnected } = useAccount();
  const { rewards, status, steps, claim, addToWallet, retry, history } = useRewards(address);
  const eligible = rewards.filter(r => r.state === "eligible");

  let cards;
  if (!isConnected || !address) {
    cards = (
      <StatusCard icon={<Wallet size={24} />} title="Check your eligibility" text="Connect your wallet to see if it has rewards to claim.">
        <ConnectButton.Custom>
          {({ openConnectModal }) => (
            <button type="button" className="btn btn-o btn-lg" onClick={openConnectModal}>
              <Wallet size={14} /> Connect wallet
            </button>
          )}
        </ConnectButton.Custom>
      </StatusCard>
    );
  } else if (!CLAIMING_OPEN) {
    cards = (
      <StatusCard
        icon={<Clock3 size={24} />}
        title="Claiming opens soon"
        text="Rewards are being allocated. Check back soon to see if your wallet is eligible."
      />
    );
  } else if (status === "loading") {
    cards = <StatusCard icon={<Loader2 size={24} className="spin" />} title="Checking your wallet" text="Looking up your allocation on Hemi." />;
  } else if (status === "error") {
    cards = (
      <StatusCard icon={<TriangleAlert size={24} />} title="Couldn't check your rewards" text="Hemi didn't answer. Try again in a moment.">
        <button type="button" className="btn btn-n" onClick={() => retry()}><RotateCw size={12} /> Try again</button>
      </StatusCard>
    );
  } else if (eligible.length === 0) {
    cards = <CaughtUpCard rewards={rewards} address={address} onAddToWallet={addToWallet} />;
  } else {
    cards = eligible.map(r => (
      <ClaimCard key={r.token.symbol} reward={r} address={address} step={steps[r.token.symbol]} onClaim={claim} />
    ));
  }

  return (
    <div className="hg">
      <header className="rw-head">
        <p className="ph-eyebrow"><Gift size={13} /> Hairdrop</p>
        <h1 className="ph-title">Claim <em>rewards</em></h1>
        <p className="ph-sub">
          Weekly event prizes are paid in HEMI. If your wallet has an allocation, claim it here and it goes
          straight to your wallet on Hemi.
        </p>
      </header>
      <div className="rw-cards hg-stagger">{cards}</div>
      {isConnected && address && CLAIMING_OPEN && <History history={history} />}
    </div>
  );
}
