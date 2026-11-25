import { useEffect, useRef, useState } from "react";
import { Zap, Wallet, Loader2, X, Check, ChevronRight, AlertCircle } from "lucide-react";
import {
  useGameSession, formatSessionEth, playsFor, SESSION_TOP_UPS, SESSION_DEFAULT_TOP_UP, SESSION_DAYS,
} from "@/lib/gameSession";

// Shown when a game is about to start without a working game session (lib/hub.js), or when the player
// asks for it from a game's header: daily tasks count only games started with a session. The player
// starts one (or renews it, adds funds, or switches back to the key) and the game goes on as soon as the
// key can send; or plays with the wallet (remembered until the tasks reset); or closes it, which cancels
// the start. Mounted once, in main.jsx.
//
// It looks like the Dashboard's session panel (SessionBar, styles/hg.css), but those styles only load on
// the site's pages and this also shows over games, so its colors are spelled out here.

// Per state: the card, the icon badge and the tag, like the session panel's normal, low and ended looks.
const TONES = {
  lime: {
    card: "border-[#b8ff3a]/30 bg-[linear-gradient(180deg,rgba(184,255,58,0.11),#141110_200px)]",
    icon: "bg-[#b8ff3a] text-[#0b0908] shadow-[0_0_26px_rgba(184,255,58,0.45)]",
    tag: "bg-[#b8ff3a]/15 text-[#b8ff3a]",
  },
  amber: {
    card: "border-[#ffc233]/40 bg-[linear-gradient(180deg,rgba(255,194,51,0.11),#141110_200px)]",
    icon: "bg-[#ffc233] text-[#0b0908] shadow-[0_0_26px_rgba(255,194,51,0.4)]",
    tag: "bg-[#ffc233]/15 text-[#ffc233]",
  },
  ended: {
    card: "border-white/[0.13] bg-[#141110]",
    icon: "bg-white/10 text-[#f5f2ee]",
    tag: "bg-[#ff4d3d]/15 text-[#ff8a7d]",
  },
};

const PERKS = [
  "No wallet popups while you play",
  "Your games count toward daily tasks",
  "End anytime: the leftover ETH comes back",
];

const LABEL = "font-tech text-[10px] font-bold uppercase tracking-[0.14em] text-[#f5f2ee]/45";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#b8ff3a]";

export function PlayGate() {
  const session = useGameSession();
  const { gateOpen, usesKey, closeGate, busy } = session;
  const [amount, setAmount] = useState(SESSION_DEFAULT_TOP_UP);
  const [days, setDays] = useState(SESSION_DAYS[0]);
  const panel = useRef(null);

  // Focus moves into the choice (for keyboards and screen readers), onto the panel itself.
  useEffect(() => {
    if (gateOpen) panel.current?.focus();
  }, [gateOpen]);

  // The session works now (started, renewed, topped up, or switched back to): the game goes on.
  useEffect(() => {
    if (gateOpen && usesKey) closeGate("session");
  }, [gateOpen, usesKey, closeGate]);

  useEffect(() => {
    if (!gateOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !busy) closeGate(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gateOpen, busy, closeGate]);

  if (!gateOpen || usesKey) return null;

  const { status, playWith, balance } = session;
  const active = status === "active";
  const disabled = Boolean(busy);
  const working = busy === "start" || busy === "fund";

  // What's missing, and the one button that fixes it.
  let view;
  if (active && playWith === "wallet") {
    view = {
      tone: "lime", tag: "Session on", title: "Switch to your session",
      text: "Your session is on, but your games are set to use your wallet, so they don't count toward daily tasks.",
      label: "Use my session key", caption: "No confirmation needed.",
      run: () => session.setPlayWith("session"),
    };
  } else if (active) {
    view = {
      tone: "amber", tag: "Low funds", title: "Top up your session",
      text: `Your session key has ${formatSessionEth(balance)} ETH left, not enough for a game. Top it up to keep playing without popups.`,
      amounts: true, label: `Add ${amount} ETH`, busyLabel: "Adding funds…", caption: "One confirmation in your wallet.",
      run: () => session.addFunds(amount),
    };
  } else {
    const ended = status === "expired";
    view = {
      tone: ended ? "ended" : "lime",
      tag: ended ? "Session ended" : "No popups",
      title: ended ? "Renew your session" : "Start a game session",
      text: ended
        ? "Your last session ended. Renew it with one confirmation in your wallet."
        : "Confirm once in your wallet, then play every game without popups.",
      perks: true, amounts: true, days: true,
      label: `${ended ? "Renew session" : "Start session"} · ${amount} ETH`,
      busyLabel: ended ? "Renewing…" : "Starting your session…",
      run: () => session.start({ topUpEth: amount, days }),
    };
  }
  const tone = TONES[view.tone];

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/75 p-3 backdrop-blur-md animate-in fade-in duration-200 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="play-gate-title"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className={`relative max-h-[92vh] outline-none w-full max-w-[440px] overflow-y-auto rounded-2xl border p-6 font-ui text-[#f5f2ee] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.85)] animate-in fade-in zoom-in-95 slide-in-from-bottom-3 duration-200 ${tone.card}`}
      >
        <button
          type="button"
          className={`absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg text-[#f5f2ee]/40 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-30 ${FOCUS}`}
          onClick={() => closeGate(null)}
          disabled={disabled}
          aria-label="Close"
        >
          <X className="h-4.5 w-4.5" />
        </button>

        <div className="flex items-center gap-4 pr-8">
          <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tone.icon}`}>
            <Zap className="h-[22px] w-[22px]" fill="currentColor" strokeWidth={0} />
          </span>
          <div className="min-w-0">
            <span className={`inline-flex rounded-md px-2 py-0.5 font-tech text-[10px] font-bold uppercase tracking-[0.12em] ${tone.tag}`}>
              {view.tag}
            </span>
            <h2 id="play-gate-title" className="mt-1 font-tech text-[19px] font-bold uppercase leading-tight tracking-[0.04em] text-white">
              {view.title}
            </h2>
          </div>
        </div>
        <p className="mt-3 text-[14px] leading-relaxed text-[#f5f2ee]/60">{view.text}</p>

        {view.perks && (
          <ul className="mt-4 space-y-2">
            {PERKS.map((perk) => (
              <li key={perk} className="flex items-center gap-2.5 text-[13px] text-[#f5f2ee]/85">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#b8ff3a]/15 text-[#b8ff3a]">
                  <Check className="h-3 w-3" strokeWidth={3} />
                </span>
                {perk}
              </li>
            ))}
          </ul>
        )}

        {active && playWith === "wallet" && (
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Stat label="Balance" value={`${formatSessionEth(balance)} ETH`} />
            <Stat label="Plays left" value={`≈ ${session.playsLeft}`} />
          </div>
        )}

        {view.amounts && (
          <div className="mt-5">
            <p className={LABEL}>Top-up (ETH)</p>
            <div className="mt-2 grid grid-cols-2 gap-2 min-[400px]:grid-cols-4" role="radiogroup" aria-label="Top-up">
              {SESSION_TOP_UPS.map((v) => {
                const on = v === amount;
                return (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={disabled}
                    onClick={() => setAmount(v)}
                    className={`rounded-xl border px-1 py-2.5 text-center transition-colors disabled:opacity-50 ${FOCUS} ${
                      on ? "border-[#b8ff3a] bg-[#b8ff3a]/10" : "border-white/10 bg-white/[0.03] hover:border-white/25"
                    }`}
                  >
                    <span className={`block font-tech text-[14px] font-bold tabular-nums ${on ? "text-[#b8ff3a]" : "text-white"}`}>{v}</span>
                    <span className="mt-0.5 block text-[11px] text-[#f5f2ee]/50">~{playsFor(v)} plays</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {view.days && (
          <div className="mt-4">
            <p className={LABEL}>Length</p>
            <div className="mt-2 grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1" role="radiogroup" aria-label="Length">
              {SESSION_DAYS.map((d) => {
                const on = d === days;
                return (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={disabled}
                    onClick={() => setDays(d)}
                    className={`rounded-lg py-2 font-tech text-[12px] font-bold uppercase tracking-[0.08em] transition-colors disabled:opacity-50 ${FOCUS} ${
                      on ? "bg-white/10 text-white" : "text-[#f5f2ee]/50 hover:text-white"
                    }`}
                  >
                    {d === 1 ? "1 day" : `${d} days`}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={view.run}
          className={`mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#b8ff3a] font-tech text-[13px] font-bold uppercase tracking-[0.1em] text-[#0b0908] shadow-[0_10px_30px_-12px_rgba(184,255,58,0.7)] transition hover:brightness-110 active:scale-[0.99] disabled:opacity-70 ${FOCUS}`}
        >
          {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" fill="currentColor" strokeWidth={0} />}
          {working ? view.busyLabel : view.label}
        </button>
        {(working || view.caption) && (
          <p className="mt-2 text-center text-[12px] text-[#f5f2ee]/45">
            {working ? "Confirm in your wallet. The game starts by itself." : view.caption}
          </p>
        )}

        {session.error && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-[#ff4d3d]/25 bg-[#ff4d3d]/10 px-3 py-2 text-[12px] text-[#ff9a8f]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {session.error}
          </p>
        )}

        <div className="my-5 flex items-center gap-3 font-tech text-[10px] font-bold uppercase tracking-[0.14em] text-[#f5f2ee]/30">
          <span className="h-px flex-1 bg-white/10" />
          or
          <span className="h-px flex-1 bg-white/10" />
        </div>

        <button
          type="button"
          disabled={disabled}
          onClick={() => closeGate("wallet")}
          className={`group flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.05] disabled:opacity-50 ${FOCUS}`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#f5f2ee]/70">
            <Wallet className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-semibold text-white">Play with my wallet</span>
            <span className="block text-[12px] text-[#f5f2ee]/50">2 confirmations per game · no task progress</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-[#f5f2ee]/30 transition-transform group-hover:translate-x-0.5" />
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
      <p className={LABEL}>{label}</p>
      <p className="mt-1 font-tech text-[15px] font-bold tabular-nums text-white">{value}</p>
    </div>
  );
}
