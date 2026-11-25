import React, { useState, useRef, useCallback, useEffect } from "react";
import { useAccount } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import CanvasGame from "./components/CanvasGame";
import HUD from "./components/HUD";
import TouchControls from "./components/TouchControls";
import { initAudio, playClickSound, playHoverSound } from "./lib/audio";
import { friendlyHubError, useHubRun } from "@/lib/hub";
import { PlayWithBadge, hubStepLabel } from "@/components/arena/HubPlay";

// Max Prø Fishing on HairGames Hub V2 (lib/hub.js): every game starts a run on the hub, and its score is
// checked by the server and saved when the game ends (services/reportedGames.js). It pays no HP of its
// own: it counts toward daily tasks.
const SESSION_PATH = "/api/hub/game/fishing_party/session";
const VERIFY_PATH = "/api/hub/game/fishing_party/verify";

const FRESH_STATS = {
  level: 1,
  lives: 3,
  score: 0,
  fishCollected: 0,
  fishRequired: 20,
  totalFish: 0,
  maxLevelReached: 1,
};

// submitStatus: "idle" | "initializing_session" | "error_starting" | "generating" (saving) | "success" | "error"
export default function Mxfishing() {
  const [gameState, setGameState] = useState("START");
  const [isPortrait, setIsPortrait] = useState(false);
  const [stats, setStats] = useState(FRESH_STATS);

  // ── Hub state ───────────────────────────────────────────────────────────
  const { address: walletAddress, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const hub = useHubRun("fishing_party");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState("idle");
  const [submitError, setSubmitError] = useState("");

  const gameRef = useRef(null);
  const runStartRef = useRef(0); // when this game's run started (ms)
  const saveStartedRef = useRef(false); // a retry picks the save up where it stopped

  // Check for portrait orientation dynamically
  useEffect(() => {
    const checkOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth);
    };

    checkOrientation();
    window.addEventListener("resize", checkOrientation);
    window.addEventListener("orientationchange", checkOrientation);

    return () => {
      window.removeEventListener("resize", checkOrientation);
      window.removeEventListener("orientationchange", checkOrientation);
    };
  }, []);

  const handleConnectWallet = () => openConnectModal?.();

  // ── START GAME: a run on the hub ────────────────────────────────────────
  const handleStart = async () => {
    initAudio();
    playClickSound();
    setSubmitError("");
    if (!isConnected) {
      handleConnectWallet();
      return;
    }

    try {
      setSubmitStatus("initializing_session");
      await hub.start({ params: 0, sessionPath: SESSION_PATH });
      hub.dismissStart();

      try {
        const el = document.documentElement;
        if (el.requestFullscreen) await el.requestFullscreen();
      } catch (error) {
        console.warn("Fullscreen denied/unsupported:", error);
      }

      setStats(FRESH_STATS);
      runStartRef.current = Date.now();
      saveStartedRef.current = false;
      setSubmitStatus("idle");
      setGameState("PLAYING");
    } catch (err) {
      console.error("Couldn't start the game:", err);
      hub.dismissStart();
      setSubmitError(friendlyHubError(err));
      setSubmitStatus("error_starting");
    }
  };

  // ── SCORE: saved when the game ends ─────────────────────────────────────
  const handleSubmitScore = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setSubmitStatus("generating");
    setSubmitError("");
    try {
      if (saveStartedRef.current) {
        await hub.retrySave();
      } else {
        saveStartedRef.current = true;
        await hub.save({
          verifyPath: VERIFY_PATH,
          body: { result: { finalScore: stats.score, totalFish: stats.totalFish, durationMs: Date.now() - runStartRef.current } },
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
  };

  // ── AUTO-SUBMIT: save the moment a game ends, no button ─────────────────
  useEffect(() => {
    if ((gameState === "GAME_OVER" || gameState === "VICTORY") && submitStatus === "idle" && !isSubmitting) {
      handleSubmitScore();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameState]);

  const handleJoystickMove = useCallback((x, y) => {
    gameRef.current?.setMoveVector(x, y);
  }, []);

  const bottomControlSpace = gameState === "PLAYING" && isPortrait ? 140 : 0;

  const startButtonLabel = () => {
    if (submitStatus === "initializing_session") return (hubStepLabel("start", hub.starting) || "Starting...").toUpperCase();
    return "START GAME";
  };

  const startButtonDisabled = submitStatus === "initializing_session";

  return (
    <div
      className="relative w-full h-[100dvh] flex flex-col items-center justify-center overflow-hidden bg-zinc-900"
      style={{
        touchAction: "none",
        overscrollBehavior: "none",
        fontFamily: "var(--font-sans, 'Inter', sans-serif)",
      }}
    >
      {/* Global Wallet Info bar */}
      {gameState !== "PLAYING" && (
        <div className="absolute top-4 right-4 z-[60]">
          {walletAddress ? (
            <div className="flex items-center gap-3 bg-black/50 backdrop-blur-md px-4 py-2 rounded-full border border-white/20 text-xs shadow-md">
              <span className="font-mono text-blue-300">{walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}</span>
              <PlayWithBadge />
            </div>
          ) : (
            <button
              onClick={handleConnectWallet}
              className="bg-blue-600/30 hover:bg-blue-600/50 backdrop-blur-md px-4 py-2 rounded-full border border-blue-500/30 text-xs font-semibold text-white tracking-wider transition-all duration-300"
            >
              Connect Wallet
            </button>
          )}
        </div>
      )}

      {/* Game Canvas Container */}
      <div
        className="relative shadow-2xl bg-black overflow-hidden shrink-0 rounded-xl border border-white/10 transition-all duration-300 z-0"
        style={{
          aspectRatio: "16/10",
          width: `min(100vw, calc((100vh - ${bottomControlSpace}px) * 1.6))`,
          height: `min(calc(100vh - ${bottomControlSpace}px), 62.5vw)`,
        }}
      >
        <CanvasGame
          ref={gameRef}
          gameState={gameState}
          setGameState={setGameState}
          setStats={setStats}
        />

        {gameState === "PLAYING" && (
          <>
            <HUD stats={stats} />
            {!isPortrait && (
              <div className="absolute inset-0 flex flex-col justify-end items-center pb-6 pointer-events-none z-20">
                <div className="pointer-events-auto">
                  <TouchControls onMove={handleJoystickMove} />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Portrait Controls */}
      {gameState === "PLAYING" && isPortrait && (
        <div
          className="relative w-full flex items-center justify-center shrink-0 overflow-hidden"
          style={{ height: `${bottomControlSpace}px` }}
        >
          <div className="relative flex justify-center w-full max-w-sm pt-30 z-20">
            <TouchControls onMove={handleJoystickMove} />
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* START SCREEN (With Stateful Session Start) */}
      {/* ========================================== */}
      {gameState === "START" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-white z-50 text-center overflow-hidden bg-zinc-950">
          <div className="absolute inset-0 z-0 pointer-events-none">
            <div className="absolute top-0 left-0 w-full h-[55%] bg-gradient-to-b from-indigo-900 via-purple-600 to-orange-400"></div>
            <div className="absolute bottom-0 left-0 w-full h-[45%] bg-gradient-to-b from-[#0CA4FF] to-blue-900"></div>
            <div className="absolute top-[55%] left-1/2 -translate-x-1/2 -translate-y-1/2 w-48 h-48 md:w-64 md:h-64 bg-gradient-to-b from-yellow-100 to-yellow-400 rounded-full shadow-[0_0_60px_rgba(250,204,21,0.6)]"></div>
          </div>

          <div className="relative z-20 flex flex-col items-center justify-center px-4 py-2 w-full max-w-2xl h-full">
            <div className="mb-3 md:mb-6 flex flex-col items-center">
              <h1 className="text-4xl sm:text-5xl md:text-7xl font-black text-transparent bg-clip-text bg-gradient-to-br from-white to-blue-100 drop-shadow-lg tracking-tight leading-none mb-1 md:mb-2">
                FISHING
              </h1>
              <h1 className="text-4xl sm:text-5xl md:text-7xl font-black text-transparent bg-clip-text bg-gradient-to-br from-blue-300 to-blue-600 drop-shadow-lg tracking-tight leading-none">
                PARTY
              </h1>
            </div>

            <div className="bg-black/30 backdrop-blur-md p-4 md:p-8 rounded-2xl border border-white/20 mb-4 md:mb-8 w-full shadow-2xl">
              <ul className="space-y-2 md:space-y-4 text-xs md:text-base text-left text-white/90">
                <li className="flex items-start gap-2 md:gap-3">
                  <span className="text-yellow-400 font-bold mt-0.5">❖</span>
                  <span><strong className="text-white">NAVIGATE</strong> using WASD, Arrow Keys, or the Joystick.</span>
                </li>
                <li className="flex items-start gap-2 md:gap-3">
                  <span className="text-blue-400 font-bold mt-0.5">❖</span>
                  <span><strong className="text-white">CATCH</strong> target fish to rack up points.</span>
                </li>
                <li className="flex items-start gap-2 md:gap-3">
                  <span className="text-red-400 font-bold mt-0.5">❖</span>
                  <span><strong className="text-white">AVOID</strong> dangerous deep-sea creatures.</span>
                </li>
                <li className="flex items-start gap-2 md:gap-3">
                  <span className="text-green-400 font-bold mt-0.5">❖</span>
                  <span><strong className="text-white">COMPLETE</strong> all 5 levels to win the game.</span>
                </li>
              </ul>
            </div>

            {submitStatus === "error_starting" && (
              <div className="text-xs text-red-400 font-bold max-w-md bg-red-950/40 p-3 rounded-lg border border-red-500/20 mb-4 text-center">
                🚫 Couldn't start the game: {submitError}
              </div>
            )}

            <button
              onClick={handleStart}
              onMouseEnter={playHoverSound}
              disabled={startButtonDisabled}
              className="px-8 py-3 md:px-12 md:py-4 text-white font-bold rounded-full transition-all duration-300 text-sm md:text-xl tracking-wide hover:-translate-y-1 active:translate-y-0 disabled:opacity-80 bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-400 hover:to-blue-500 shadow-[0_0_20px_rgba(59,130,246,0.5)] hover:shadow-[0_0_30px_rgba(59,130,246,0.8)]"
              style={{ touchAction: "manipulation" }}
            >
              {startButtonLabel()}
            </button>
          </div>
        </div>
      )}

      {/* GAME OVER Overlay */}
      {gameState === "GAME_OVER" && (
        <div className="absolute inset-0 bg-zinc-950/90 backdrop-blur-sm flex flex-col items-center justify-center text-white z-50 text-center px-4 overflow-hidden">
          <h2 className="text-4xl md:text-6xl font-black text-red-500 mb-4 tracking-tight drop-shadow-md">
            GAME OVER
          </h2>

          <div className="bg-white/5 backdrop-blur-md border border-white/10 p-5 rounded-2xl w-full max-w-sm mb-4 shadow-2xl">
            <div className="space-y-3 text-sm md:text-base">
              <div className="flex justify-between items-center border-b border-white/10 pb-2">
                <span className="text-gray-400 uppercase text-xs font-semibold tracking-wider">Final Score</span>
                <span className="text-xl md:text-2xl font-bold text-yellow-400 font-mono">
                  {stats.score}
                </span>
              </div>
              <div className="flex justify-between items-center border-b border-white/10 pb-2">
                <span className="text-gray-400 uppercase text-xs font-semibold tracking-wider">Total Fish</span>
                <span className="text-lg md:text-xl text-blue-300 font-mono">
                  {stats.totalFish}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400 uppercase text-xs font-semibold tracking-wider">Highest Level</span>
                <span className="text-lg md:text-xl text-green-400 font-mono">
                  {stats.maxLevelReached}
                </span>
              </div>
            </div>
          </div>

          <div className="w-full max-w-sm mb-6">
            {submitStatus === "success" && (
              <div className="bg-green-500/10 border border-green-500/30 rounded-2xl p-4 text-center">
                <p className="text-green-400 font-bold text-sm">🎉 SCORE SAVED ON CHAIN!</p>
                <p className="text-xs text-white/80 mt-1">
                  It counts toward your daily tasks.
                </p>
              </div>
            )}

            {submitStatus !== "success" && (
              <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex flex-col items-center justify-center gap-3">
                {submitStatus === "generating" && <div className="text-xs text-blue-300 animate-pulse font-semibold">{hubStepLabel("save", hub.saving) || "Saving your score..."}</div>}
                {submitStatus === "error" && (
                  <>
                    <div className="text-xs text-red-400 font-semibold text-center leading-snug">Error: {submitError}</div>
                    <button
                      onClick={handleSubmitScore}
                      disabled={isSubmitting}
                      className="w-full py-3 bg-gradient-to-r from-yellow-500 to-amber-500 hover:from-yellow-400 hover:to-amber-400 text-zinc-950 font-extrabold rounded-xl transition-all duration-300 text-xs uppercase tracking-wider shadow-lg hover:-translate-y-0.5 active:translate-y-0"
                    >
                      Retry Save
                    </button>
                  </>
                )}
                {submitStatus === "idle" && (
                  <div className="text-xs text-zinc-400 font-semibold">Getting the save ready...</div>
                )}
              </div>
            )}
          </div>

          <button
            onClick={handleStart}
            onMouseEnter={playHoverSound}
            className="px-8 py-3 cursor-pointer bg-white/10 hover:bg-white/20 text-white border border-white/30 font-bold rounded-full transition-all duration-300 text-xs uppercase tracking-widest hover:-translate-y-1 active:translate-y-0"
          >
            Try Again
          </button>
        </div>
      )}

      {/* VICTORY Overlay */}
      {gameState === "VICTORY" && (
        <div className="absolute inset-0 bg-blue-950/90 backdrop-blur-sm flex flex-col items-center justify-center text-white z-50 text-center px-4 overflow-hidden">
          <h2 className="text-3xl md:text-6xl font-black text-transparent bg-clip-text bg-gradient-to-r from-yellow-300 to-yellow-500 mb-2 tracking-tight">
            CONGRATULATIONS!
          </h2>
          <p className="text-blue-300 mb-4 text-xs uppercase tracking-[0.2em] font-semibold">
            You Finished the Adventure
          </p>

          <div className="bg-black/40 backdrop-blur-md border border-yellow-500/30 p-5 rounded-2xl w-full max-w-sm mb-4 shadow-[0_0_40px_rgba(234,179,8,0.15)]">
            <div className="space-y-3">
              <div className="flex justify-between items-center border-b border-white/10 pb-2">
                <span className="text-blue-200 uppercase text-xs font-semibold tracking-wider">Final Score</span>
                <span className="text-2xl md:text-3xl font-bold text-yellow-400 font-mono">
                  {stats.score}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-blue-200 uppercase text-xs font-semibold tracking-wider">Total Fish</span>
                <span className="text-lg md:text-xl text-white font-mono">
                  {stats.totalFish}
                </span>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-white/10">
              <span className="inline-block px-3 py-1 bg-green-500/20 text-green-300 text-[10px] font-bold rounded-full uppercase tracking-wider border border-green-500/30">
                All 5 Levels Cleared
              </span>
            </div>
          </div>

          <div className="w-full max-w-sm mb-6">
            {submitStatus === "success" && (
              <div className="bg-green-500/10 border border-green-500/30 rounded-2xl p-4 text-center shadow-md">
                <p className="text-green-400 font-bold text-sm">🎉 SCORE SAVED ON CHAIN!</p>
                <p className="text-xs text-white/80 mt-1">
                  It counts toward your daily tasks.
                </p>
              </div>
            )}

            {submitStatus !== "success" && (
              <div className="bg-black/20 border border-yellow-500/20 rounded-2xl p-4 flex flex-col items-center justify-center gap-3">
                {submitStatus === "generating" && <div className="text-xs text-blue-300 animate-pulse font-semibold">{hubStepLabel("save", hub.saving) || "Saving your score..."}</div>}
                {submitStatus === "error" && (
                  <>
                    <div className="text-xs text-red-400 font-semibold text-center leading-snug">Error: {submitError}</div>
                    <button
                      onClick={handleSubmitScore}
                      disabled={isSubmitting}
                      className="w-full py-3 bg-gradient-to-r from-yellow-400 to-amber-500 hover:from-yellow-300 hover:to-amber-400 text-zinc-950 font-black rounded-xl transition-all duration-300 text-xs uppercase tracking-wider shadow-lg hover:-translate-y-0.5 active:translate-y-0"
                    >
                      Retry Save
                    </button>
                  </>
                )}
                {submitStatus === "idle" && (
                  <div className="text-xs text-zinc-400 font-semibold">Getting the save ready...</div>
                )}
              </div>
            )}
          </div>

          <button
            onClick={handleStart}
            onMouseEnter={playHoverSound}
            className="px-8 py-3 bg-yellow-400 hover:bg-yellow-300 text-blue-950 font-black rounded-full transition-all duration-300 text-xs uppercase tracking-widest shadow-[0_0_20px_rgba(250,204,21,0.4)] hover:shadow-[0_0_30px_rgba(250,204,21,0.6)] hover:-translate-y-1 active:translate-y-0"
          >
            Play Again
          </button>
        </div>
      )}
    </div>
  );
}