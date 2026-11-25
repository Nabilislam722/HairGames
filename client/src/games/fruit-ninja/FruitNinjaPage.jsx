import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useAccount } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import {
  Play,
  RotateCcw,
  Scissors,
  Trophy,
  ChevronRight,
  Sparkles,
  Wallet,
  Loader2,
} from "lucide-react";
import GameCanvas from "./components/GameCanvas";
import HUD, { BombLegend } from "./components/HUD";
import {
  createInitialState,
  resetForPlay,
  continueAfterLevelUp,
  getLevelConfig,
  getTotalLevels,
} from "./lib/engine";
import { friendlyHubError, useHubRun } from "@/lib/hub";
import { PlayWithBadge, hubStepLabel } from "@/components/arena/HubPlay";

// Max Fruit Slicer on HairGames Hub V2 (lib/hub.js): every game starts a run on the hub, and its score is
// checked by the server and saved when the game ends (services/reportedGames.js). It pays no HP of its
// own: it counts toward daily tasks.
const BEST_KEY = "fruit-slash-best";
const SESSION_PATH = "/api/hub/game/fruit_ninja/session";
const VERIFY_PATH = "/api/hub/game/fruit_ninja/verify";

const bentoContainer = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.05 } },
};
const bentoItem = {
  hidden: { opacity: 0, y: 16, scale: 0.96 },
  show: { opacity: 1, y: 0, scale: 1 },
};
const CTA_FOCUS = "focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/70";

function shortAddr(addr) {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export default function fruitninja() {
  const [phase, setPhase] = useState("menu");
  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);

  const stateRef = useRef(
    createInitialState(Number(localStorage.getItem(BEST_KEY) || 0)),
  );

  const { address: walletAddress, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const hub = useHubRun("fruit_ninja");

  const [sessionStatus, setSessionStatus] = useState("idle"); // idle | initializing_session | error_starting
  const [sessionError, setSessionError] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState("idle"); // idle | generating (saving) | success | error
  const [submitError, setSubmitError] = useState("");

  const runStartRef = useRef(0); // when this game's run started (ms)
  const submittedRunRef = useRef(false);
  const saveStartedRef = useRef(false); // a retry picks the save up where it stopped

  const handleConnectWallet = () => openConnectModal?.();

  const start = useCallback(async () => {
    setSessionError("");
    if (!isConnected) {
      handleConnectWallet();
      return;
    }
    try {
      setSessionStatus("initializing_session");
      await hub.start({ params: 0, sessionPath: SESSION_PATH });
      hub.dismissStart();

      stateRef.current = resetForPlay(stateRef.current);
      runStartRef.current = Date.now();
      submittedRunRef.current = false;
      saveStartedRef.current = false;
      setSubmitStatus("idle");
      setSubmitError("");
      setSessionStatus("idle");
      setPhase("playing");
      rerender();
    } catch (err) {
      console.error("Couldn't start the game:", err);
      hub.dismissStart();
      setSessionError(friendlyHubError(err));
      setSessionStatus("error_starting");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, hub, rerender]);

  const submitRun = useCallback(async () => {
    if (isSubmitting || (submittedRunRef.current && submitStatus !== "error")) return;
    submittedRunRef.current = true;
    setIsSubmitting(true);
    setSubmitStatus("generating");
    setSubmitError("");

    const runState = stateRef.current;
    try {
      if (saveStartedRef.current) {
        await hub.retrySave();
      } else {
        saveStartedRef.current = true;
        await hub.save({
          verifyPath: VERIFY_PATH,
          body: {
            result: {
              finalScore: runState.score,
              levelReached: runState.level,
              fruitsSliced: runState.fruitsSliced,
              durationMs: Date.now() - runStartRef.current,
            },
          },
        });
      }
      hub.dismissSave();
      setSubmitStatus("success");
    } catch (err) {
      console.error("Couldn't save the score:", err);
      setSubmitError(friendlyHubError(err));
      setSubmitStatus("error");
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, submitStatus, hub]);

  const nextLevel = useCallback(() => {
    stateRef.current = continueAfterLevelUp(stateRef.current);
    setPhase("playing");
    rerender();
  }, [rerender]);

  const onFrame = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== phase) {
      setPhase(s.phase);
      if (s.phase === "over" && s.score > s.best) {
        s.best = s.score;
        localStorage.setItem(BEST_KEY, String(s.best));
      }
    }
    if (s.phase === "playing") rerender();
  }, [phase, rerender]);

  const s = stateRef.current;
  const cfg = getLevelConfig(s.level);
  const isFinalWin = phase === "levelup" && s.level >= getTotalLevels();
  const runEnded = phase === "over" || isFinalWin;

  useEffect(() => {
    if (runEnded && submitStatus === "idle" && !isSubmitting && !submittedRunRef.current) {
      submitRun();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runEnded]);

  const sessionButtonLabel = (idleLabel = "Play") => {
    if (sessionStatus === "initializing_session") return hubStepLabel("start", hub.starting) || "Starting...";
    return idleLabel;
  };

  const sessionButtonDisabled = sessionStatus === "initializing_session";
  const tryAgainDisabled = sessionButtonDisabled;
  const saveStep = hubStepLabel("save", hub.saving);
  const onCta = start;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black font-sans text-[#2d3436]">
      {phase !== "playing" && (
        <div className="absolute top-4 right-4 z-[60]">
          {walletAddress ? (
            <div className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-mono text-white/70 backdrop-blur-md">
              <Wallet className="h-3.5 w-3.5" />
              {shortAddr(walletAddress)}
              <span className="ml-2 font-sans"><PlayWithBadge /></span>
            </div>
          ) : (
            <button
              onClick={handleConnectWallet}
              className="cursor-pointer rounded-full border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white/80 backdrop-blur-md transition-colors hover:bg-white/20"
            >
              Connect Wallet
            </button>
          )}
        </div>
      )}

      <div className="absolute inset-0">
        <GameCanvas stateRef={stateRef} onFrame={onFrame} />
      </div>

      <AnimatePresence>
        {phase === "playing" && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.3 }}
          >
            <HUD
              score={s.score}
              best={s.best}
              lives={s.lives}
              combo={s.combo}
              level={s.level}
              levelLabel={cfg.label}
              levelScore={s.levelScore}
              levelTarget={cfg.targetScore}
              activeAbilities={s.activeAbilities}
            />
            <BombLegend />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait">
        {phase === "menu" && (
          <MenuScreen
            key="menu"
            best={s.best}
            onStart={onCta}
            ctaLabel={sessionButtonLabel("Play")}
            ctaDisabled={sessionButtonDisabled}
            sessionError={sessionError}
          />
        )}
        {phase === "levelup" && (
          <LevelUpScreen
            key="levelup"
            level={s.level}
            score={s.score}
            onNext={nextLevel}
            isFinal={isFinalWin}
            onRestart={onCta}
            restartLabel={sessionButtonLabel("Play Again")}
            restartDisabled={tryAgainDisabled}
            sessionError={sessionError}
            submitStatus={submitStatus}
            submitError={submitError}
            stepLabel={saveStep}
            isSubmitting={isSubmitting}
            onSubmitRetry={submitRun}
          />
        )}
        {phase === "over" && (
          <GameOverScreen
            key="over"
            score={s.score}
            best={s.best}
            level={s.level}
            onRestart={onCta}
            restartLabel={sessionButtonLabel("Play Again")}
            restartDisabled={tryAgainDisabled}
            sessionError={sessionError}
            submitStatus={submitStatus}
            submitError={submitError}
            stepLabel={saveStep}
            isSubmitting={isSubmitting}
            onSubmitRetry={submitRun}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function SubmitStatusTile({ submitStatus, submitError, stepLabel, isSubmitting, onSubmitRetry }) {
  if (submitStatus === "success") {
    return (
      <motion.div
        variants={bentoItem}
        className="col-span-2 sm:col-span-4 rounded-[24px] border border-[#6ab04c]/30 bg-[#6ab04c]/10 p-4 text-center backdrop-blur-xl"
      >
        <p className="text-sm font-black text-[#6ab04c]">🎉 Score saved on chain</p>
        <p className="mt-1 text-xs font-medium text-white/60">It counts toward your daily tasks.</p>
      </motion.div>
    );
  }

  if (submitStatus === "error") {
    return (
      <motion.div
        variants={bentoItem}
        className="col-span-2 sm:col-span-4 flex flex-col items-center gap-3 rounded-[24px] border border-[#ff6b6b]/30 bg-[#ff6b6b]/10 p-4 text-center backdrop-blur-xl"
      >
        <p className="text-xs font-semibold leading-snug text-[#ff9494]">Error: {submitError}</p>
        <button
          onClick={onSubmitRetry}
          disabled={isSubmitting}
          className="w-full cursor-pointer rounded-full bg-[#ff6b6b] py-2.5 text-xs font-black uppercase tracking-wide text-white hover:bg-[#ee5253] disabled:opacity-50"
        >
          Retry Save
        </button>
      </motion.div>
    );
  }

  return (
    <motion.div
      variants={bentoItem}
      className="col-span-2 sm:col-span-4 flex items-center justify-center gap-2 rounded-[24px] border border-white/10 bg-white/[0.04] p-4 backdrop-blur-xl"
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin text-white/50" />
      <span className="text-xs font-semibold text-white/60">
        {submitStatus === "generating" ? stepLabel || "Saving your score..." : "Getting the save ready..."}
      </span>
    </motion.div>
  );
}

function SessionErrorNote({ sessionError }) {
  if (!sessionError) return null;
  return (
    <motion.p
      variants={bentoItem}
      className="col-span-2 sm:col-span-4 text-center text-[11px] font-semibold text-[#ff9494]"
    >
      🚫 {sessionError}
    </motion.p>
  );
}

function MenuScreen({ best, onStart, ctaLabel, ctaDisabled, sessionError }) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/40 p-6 backdrop-blur-sm"
    >
      <motion.div
        variants={bentoContainer}
        initial="hidden"
        animate="show"
        className="grid w-full max-w-xl grid-cols-2 sm:grid-cols-4 auto-rows-[90px] gap-3"
      >
        <motion.div
          variants={bentoItem}
          className="relative col-span-2 row-span-2 flex flex-col justify-between overflow-hidden rounded-[28px] border border-white/10 bg-white/[0.04] p-6 shadow-[0_0_40px_-15px_rgba(255,107,107,0.35)] backdrop-blur-xl"
        >
          <div className="pointer-events-none absolute -bottom-8 -right-6 select-none text-[120px] leading-none opacity-15">
            🍓
          </div>

          <div className="relative z-10 flex items-center justify-between">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#ff6b6b]/15 text-[#ff6b6b]">
              <Scissors className="h-5 w-5" strokeWidth={2.5} />
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#ff6b6b]/40 bg-[#ff6b6b]/15 px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-[#ff9494]">
              <Sparkles className="h-3 w-3" /> Reflex
            </span>
          </div>

          <div className="relative z-10">
            <h1 className="text-4xl font-black leading-none tracking-tight text-white">
              FRUIT
              <br />
              <span className="text-[#ff6b6b]">SLASH</span>
            </h1>
            <p className="mt-3 text-sm font-medium leading-relaxed text-white/50">
              Slice fruit mid-air, chain combos in one swipe, dodge the bombs.
            </p>
          </div>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center gap-1 rounded-[28px] border border-[#ff6b6b]/25 bg-[#ff6b6b]/10 p-4 backdrop-blur-xl transition-transform hover:scale-[1.03]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-base">
            🔪
          </div>
          <p className="text-sm font-black text-white">Slice</p>
          <p className="text-[11px] font-medium text-white/45">Swipe to cut</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center gap-1 rounded-[28px] border border-[#ff9f43]/30 bg-[#ff9f43]/10 p-4 backdrop-blur-xl transition-transform hover:scale-[1.03]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-base">
            ⚡
          </div>
          <p className="text-sm font-black text-white">Combo</p>
          <p className="text-[11px] font-medium text-white/45">Chain a swipe</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center gap-1 rounded-[28px] border border-white/10 bg-white/[0.04] p-4 backdrop-blur-xl transition-transform hover:scale-[1.03]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-base">
            💣
          </div>
          <p className="text-sm font-black text-white">Bombs</p>
          <p className="text-[11px] font-medium text-white/40">Never touch one</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center gap-1 rounded-[28px] border border-[#ffd93d]/30 bg-[#ffd93d]/10 p-4 backdrop-blur-xl transition-transform hover:scale-[1.03]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-base">
            🏆
          </div>
          <p className="text-lg font-black tabular-nums text-[#ffd93d]">
            {best > 0 ? best : "—"}
          </p>
          <p className="text-[11px] font-medium text-white/45">Best score</p>
        </motion.div>

        <motion.button
          variants={bentoItem}
          onClick={onStart}
          disabled={ctaDisabled}
          className={`cursor-pointer col-span-2 sm:col-span-4 flex items-center justify-center gap-2 rounded-full py-4 text-lg font-black text-white shadow-[0_6px_0_#ee5253] transition-colors active:translate-y-1 active:shadow-[0_2px_0_#ee5253] disabled:cursor-not-allowed disabled:opacity-70 bg-[#ff6b6b] hover:bg-[#ee5253] ${CTA_FOCUS}`}
        >
          {sessionButtonIcon(ctaLabel)}
          {ctaLabel}
        </motion.button>

        <SessionErrorNote sessionError={sessionError} />
      </motion.div>
    </motion.div>
  );
}

function sessionButtonIcon(label) {
  if (label === "Play") return <Play className="h-5 w-5 fill-white" />;
  if (label === "Play Again") return <RotateCcw className="h-5 w-5" />;
  if (label === "Clear stuck session") return null;
  return <Loader2 className="h-5 w-5 animate-spin" />;
}

function LevelUpScreen({
  level,
  score,
  onNext,
  isFinal,
  onRestart,
  restartLabel,
  restartDisabled,
  sessionError,
  submitStatus,
  submitError,
  stepLabel,
  isSubmitting,
  onSubmitRetry,
}) {
  const nextCfg = getLevelConfig(level + 1);
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-6 backdrop-blur-sm"
    >
      <motion.div
        variants={bentoContainer}
        initial="hidden"
        animate="show"
        className="grid w-full max-w-xl grid-cols-2 sm:grid-cols-4 auto-rows-[90px] gap-3"
      >
        <motion.div
          variants={bentoItem}
          className="relative col-span-2 row-span-2 flex flex-col justify-between overflow-hidden rounded-[28px] border border-[#58943f] bg-[#6ab04c] p-6 text-white shadow-sm"
        >
          <div className="pointer-events-none absolute -bottom-8 -right-6 select-none text-[120px] leading-none opacity-15">
            {isFinal ? "🏆" : "✨"}
          </div>
          <div className="relative z-10 flex h-11 w-11 items-center justify-center rounded-2xl bg-white/20">
            <Sparkles className="h-6 w-6 text-white" />
          </div>
          <div className="relative z-10">
            <h2 className="text-3xl font-black leading-tight text-white">
              {isFinal ? "YOU WIN!" : "LEVEL COMPLETE"}
            </h2>
            <p className="mt-2 text-sm font-medium text-white/85">
              {isFinal
                ? "Every level cleared. Legendary slicer."
                : `Level ${level} cleared — next up: ${nextCfg.label}.`}
            </p>
          </div>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-2 row-span-1 flex flex-col justify-center rounded-[28px] border border-[#e0e4d0] bg-white p-4 shadow-sm transition-transform hover:scale-[1.02]"
        >
          <p className="text-[11px] font-black uppercase tracking-widest text-[#a0a590]">Score</p>
          <p className="text-3xl font-black tabular-nums text-[#2d3436]">{score}</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-2 row-span-1 flex flex-col justify-center rounded-[28px] border border-[#ffd93d]/40 bg-[#ffd93d]/15 p-4 transition-transform hover:scale-[1.02]"
        >
          <p className="text-[11px] font-black uppercase tracking-widest text-[#a0a590]">
            {isFinal ? "Levels" : "Next Up"}
          </p>
          <p className="text-3xl font-black tabular-nums text-[#e6a800]">
            {isFinal ? `${getTotalLevels()}/${getTotalLevels()}` : nextCfg.label}
          </p>
        </motion.div>

        {isFinal && (
          <SubmitStatusTile
            submitStatus={submitStatus}
            submitError={submitError}
            stepLabel={stepLabel}
            isSubmitting={isSubmitting}
            onSubmitRetry={onSubmitRetry}
          />
        )}

        <motion.button
          variants={bentoItem}
          onClick={isFinal ? onRestart : onNext}
          disabled={isFinal && restartDisabled}
          className={`cursor-pointer col-span-2 sm:col-span-4 flex items-center justify-center gap-2 rounded-full py-4 text-lg font-black text-white transition-colors active:translate-y-1 disabled:cursor-not-allowed disabled:opacity-60 ${CTA_FOCUS} ${isFinal
              ? "bg-[#ff6b6b] shadow-[0_6px_0_#ee5253] hover:bg-[#ee5253] active:shadow-[0_2px_0_#ee5253]"
              : "bg-[#6ab04c] shadow-[0_6px_0_#58943f] hover:bg-[#5c9941] active:shadow-[0_2px_0_#58943f]"
            }`}
        >
          {isFinal ? (
            <>
              {sessionButtonIcon(restartLabel)}
              {restartLabel}
            </>
          ) : (
            <>
              Next Level
              <ChevronRight className="h-5 w-5" />
            </>
          )}
        </motion.button>

        {isFinal && <SessionErrorNote sessionError={sessionError} />}
      </motion.div>
    </motion.div>
  );
}

function GameOverScreen({
  score,
  best,
  level,
  onRestart,
  restartLabel,
  restartDisabled,
  sessionError,
  submitStatus,
  submitError,
  stepLabel,
  isSubmitting,
  onSubmitRetry,
}) {
  const isNewBest = score >= best && score > 0;
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-6 backdrop-blur-sm"
    >
      <motion.div
        variants={bentoContainer}
        initial="hidden"
        animate="show"
        className="grid w-full max-w-xl grid-cols-2 sm:grid-cols-4 auto-rows-[90px] gap-3"
      >
        <motion.div
          variants={bentoItem}
          className="relative col-span-2 row-span-2 flex flex-col justify-between overflow-hidden rounded-[28px] border border-[#e0e4d0] bg-white p-6 shadow-sm"
        >
          <div className="pointer-events-none absolute -bottom-8 -right-6 select-none text-[120px] leading-none opacity-10">
            🍉
          </div>
          <div className="relative z-10 flex h-11 w-11 items-center justify-center rounded-2xl bg-[#2d3436]/5">
            <Scissors className="h-5 w-5 text-[#2d3436]/50" strokeWidth={2.5} />
          </div>
          <div className="relative z-10">
            <h2 className="text-3xl font-black text-[#2d3436]">GAME OVER</h2>
            {isNewBest ? (
              <motion.span
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.2, type: "spring", stiffness: 260, damping: 12 }}
                className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[#ffd93d] px-3 py-1 text-xs font-black text-[#7a5c00]"
              >
                <Trophy className="h-3.5 w-3.5" /> New best score
              </motion.span>
            ) : (
              <p className="mt-2 text-sm font-medium text-[#636e72]">Nice run — beat it next time.</p>
            )}
          </div>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center rounded-[28px] border border-[#e0e4d0] bg-white p-4 shadow-sm transition-transform hover:scale-[1.03]"
        >
          <p className="text-[10px] font-black uppercase tracking-widest text-[#a0a590]">Score</p>
          <p className="text-2xl font-black tabular-nums text-[#2d3436]">{score}</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-1 row-span-1 flex flex-col justify-center rounded-[28px] border border-[#ffd93d]/40 bg-[#ffd93d]/15 p-4 transition-transform hover:scale-[1.03]"
        >
          <p className="text-[10px] font-black uppercase tracking-widest text-[#a0a590]">Best</p>
          <p className="text-2xl font-black tabular-nums text-[#e6a800]">{best}</p>
        </motion.div>

        <motion.div
          variants={bentoItem}
          className="col-span-2 row-span-1 flex flex-col justify-center rounded-[28px] border border-[#6ab04c]/30 bg-[#6ab04c]/10 p-4 transition-transform hover:scale-[1.02]"
        >
          <p className="text-[10px] font-black uppercase tracking-widest text-[#a0a590]">Level reached</p>
          <p className="text-2xl font-black tabular-nums text-[#5c9941]">{level}</p>
        </motion.div>

        <SubmitStatusTile
          submitStatus={submitStatus}
          submitError={submitError}
          stepLabel={stepLabel}
          isSubmitting={isSubmitting}
          onSubmitRetry={onSubmitRetry}
        />

        <motion.button
          variants={bentoItem}
          onClick={onRestart}
          disabled={restartDisabled}
          className={`cursor-pointer col-span-2 sm:col-span-4 flex items-center justify-center gap-2 rounded-full bg-[#ff6b6b] py-4 text-lg font-black text-white shadow-[0_6px_0_#ee5253] transition-colors hover:bg-[#ee5253] active:translate-y-1 active:shadow-[0_2px_0_#ee5253] disabled:cursor-not-allowed disabled:opacity-60 ${CTA_FOCUS}`}
        >
          {sessionButtonIcon(restartLabel)}
          {restartLabel}
        </motion.button>

        <SessionErrorNote sessionError={sessionError} />
      </motion.div>
    </motion.div>
  );
}