import { useState, useEffect, useRef } from "react";
import { Link } from "wouter";
import { ArrowLeft, ShieldAlert, CheckCircle2, Loader2, Flag } from "lucide-react";
import { useAccount } from "wagmi";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import RacingGame from "./components/RacingGame";
import { Button } from "@/components/ui/button";
import { HUB_ADDRESS, useHubRun } from "@/lib/hub";
import { PlayWithBadge, hubStepLabel } from "@/components/arena/HubPlay";

// Need for Hair on HairGames Hub V2 (lib/hub.js): every race starts a run on the hub, and its time is
// checked by the server and saved (services/reportedGames.js). Points count down while racing.
const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:3000";
const DEFAULT_POINTS_CONFIG = { initialPoints: 15000, decrementPerSecond: 60 };
const SESSION_PATH = "/api/hub/game/racing_game/session";
const VERIFY_PATH = "/api/hub/game/racing_game/verify";

export default function RacingGamePage() {
  const { isConnected } = useAccount();
  const hub = useHubRun("racing_game");
  const [points, setPoints] = useState(DEFAULT_POINTS_CONFIG.initialPoints);
  const [gameKey, setGameKey] = useState(0);
  const [gameStatus, setGameStatus] = useState("idle"); // idle | starting | playing | submitting | completed | error
  const [errorMessage, setErrorMessage] = useState(null);
  const [failedStep, setFailedStep] = useState(null); // "start" or "save", for Retry
  const [saved, setSaved] = useState(null); // the verified result: { score, timeMs }

  const timerRef = useRef(null);
  const startTimeRef = useRef(0);
  const pointsConfigRef = useRef(DEFAULT_POINTS_CONFIG);

  // The points countdown
  useEffect(() => {
    fetch(`${API_BASE}/api/race/config`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Bad config response"))))
      .then((cfg) => {
        pointsConfigRef.current = { initialPoints: cfg.initialPoints, decrementPerSecond: cfg.decrementPerSecond };
      })
      .catch((err) => console.warn("Points config fetch failed, using defaults:", err));
  }, []);

  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (gameStatus === "playing") {
      startTimeRef.current = Date.now();
      setPoints(pointsConfigRef.current.initialPoints);
      timerRef.current = setInterval(() => {
        setPoints((prev) => Math.max(0, prev - pointsConfigRef.current.decrementPerSecond));
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [gameStatus]);

  const handleGameStart = async () => {
    setErrorMessage(null);
    setSaved(null);
    setGameStatus("starting");
    try {
      await hub.start({ params: 0, sessionPath: SESSION_PATH });
      hub.dismissStart();
      setGameKey((prev) => prev + 1);
      setGameStatus("playing");
    } catch {
      // hub.starting holds the reason
      setFailedStep("start");
      setGameStatus("error");
    }
  };

  const handleGameFinish = async () => {
    if (timerRef.current) clearInterval(timerRef.current);
    setGameStatus("submitting");
    const timeTakenMs = Date.now() - startTimeRef.current;
    try {
      const result = await hub.save({ verifyPath: VERIFY_PATH, body: { result: { timeTakenMs } } });
      setSaved({ score: Number(result.score), timeMs: timeTakenMs });
      hub.dismissSave();
      setGameStatus("completed");
    } catch {
      setFailedStep("save");
      setGameStatus("error");
    }
  };

  const retry = async () => {
    if (failedStep === "start") return handleGameStart();
    setGameStatus("submitting");
    try {
      const result = await hub.retrySave();
      if (result) setSaved({ score: Number(result.score), timeMs: null });
      hub.dismissSave();
      setGameStatus("completed");
    } catch {
      setGameStatus("error");
    }
  };

  const cancel = () => {
    hub.dismissStart();
    hub.dismissSave();
    setGameStatus("idle");
  };

  const busyLabel = gameStatus === "starting" ? hubStepLabel("start", hub.starting) : hubStepLabel("save", hub.saving);
  const shownError = errorMessage ?? hub.starting?.error ?? hub.saving?.error;
  const onChain = !!HUB_ADDRESS;

  return (
    <div className="flex flex-col h-screen bg-black text-white overflow-hidden relative selection:bg-orange-500/30">

      {/* Top Navbar */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0 bg-zinc-950/80 backdrop-blur-md z-10">
        <Link href="/dashboard">
          <Button variant="ghost" size="sm" className="gap-2 text-muted-foreground hover:text-white transition-colors">
            <ArrowLeft className="h-4 w-4" /> Back to Dashboard
          </Button>
        </Link>
        <div className="flex items-center gap-4">
          {isConnected && <PlayWithBadge />}
          <span className="hidden sm:inline text-sm font-semibold text-white">Need for Hair</span>
        </div>
      </div>

      {/* Main Container */}
      <div className="flex-1 flex items-center justify-center p-2 sm:p-4 min-h-0 relative">

        {/* Points while racing */}
        {gameStatus === "playing" && (
          <div className="absolute top-6 right-6 z-20 flex flex-col items-end gap-1 pointer-events-none animate-in fade-in slide-in-from-top-4 duration-300">
            <div className="text-xs font-mono uppercase tracking-widest text-zinc-400">Points</div>
            <div className="text-4xl sm:text-5xl font-black font-mono tracking-tighter text-orange-500 drop-shadow-[0_0_15px_rgba(249,115,22,0.4)] transition-all tabular-nums">
              {points.toLocaleString()}
            </div>
          </div>
        )}

        {/* Responsive Game Frame Wrapper */}
        <div className="w-full max-w-7xl max-h-full aspect-video rounded-xl border border-white/10 overflow-hidden bg-zinc-950 shadow-[0_0_50px_rgba(0,0,0,0.8)] flex items-center justify-center relative">

          <RacingGame key={gameKey} onStart={handleGameStart} onFinish={handleGameFinish} status={gameStatus} />

          {gameStatus === "idle" && (
            <div className="absolute inset-0 bg-black/80 backdrop-blur-md flex flex-col items-center justify-center gap-6 z-40">
              <div className="flex flex-col items-center">
                <Flag className="h-16 w-16 text-orange-500 mb-4" />
                <h2 className="text-3xl font-black tracking-tight uppercase">Ready to Race?</h2>
                <p className="text-zinc-400 font-mono mt-2 text-center px-4">Every race is saved on chain and counts toward your daily tasks.</p>
              </div>
              {onChain && !isConnected ? (
                <ConnectButton showBalance={false} />
              ) : (
                <Button
                  onClick={handleGameStart}
                  className="bg-orange-500 hover:bg-orange-600 text-white font-bold text-lg px-10 py-6 h-auto shadow-[0_0_30px_rgba(249,115,22,0.3)] transition-all uppercase tracking-widest"
                >
                  Start Match
                </Button>
              )}
            </div>
          )}

          {(gameStatus === "starting" || gameStatus === "submitting") && (
            <div className="absolute inset-0 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center gap-4 z-40 animate-in fade-in duration-200">
              <Loader2 className="h-10 w-10 text-orange-500 animate-spin" />
              <div className="text-xl font-bold tracking-tight">
                {gameStatus === "starting" ? "Starting the race..." : "Saving your race..."}
              </div>
              <p className="text-sm text-zinc-400 max-w-xs text-center font-mono">{busyLabel}</p>
            </div>
          )}

          {gameStatus === "completed" && (
            <div className="absolute inset-0 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center gap-4 z-40 animate-in zoom-in-95 duration-200">
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-full text-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.2)]">
                <CheckCircle2 className="h-12 w-12" />
              </div>
              <h2 className="text-2xl font-black tracking-tight uppercase">Race saved!</h2>
              {saved && (
                <p className="text-3xl font-black font-mono text-orange-400 tabular-nums">
                  {saved.score.toLocaleString()} points
                  {saved.timeMs != null && <span className="block text-sm text-zinc-400 font-mono text-center">{(saved.timeMs / 1000).toFixed(2)} s</span>}
                </p>
              )}
              <p className="text-zinc-400 font-mono text-sm max-w-sm text-center">
                Your time is checked and saved on chain. It counts toward your daily tasks.
              </p>
              <Button onClick={() => setGameStatus("idle")} className="mt-4 bg-white text-black hover:bg-zinc-200 font-semibold px-6">
                Race Again
              </Button>
            </div>
          )}

          {gameStatus === "error" && (
            <div className="absolute inset-0 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center gap-4 z-40 px-6">
              <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-full text-red-400">
                <ShieldAlert className="h-12 w-12" />
              </div>
              <h2 className="text-xl font-bold tracking-tight text-red-400">
                {failedStep === "start" ? "Couldn't start the race" : "Couldn't save the race"}
              </h2>
              <p className="text-sm text-zinc-400 max-w-md text-center font-mono bg-zinc-900/50 p-3 rounded border border-white/10">
                {shownError ?? "Something went wrong."}
              </p>
              <div className="flex gap-3 mt-2">
                <Button variant="outline" onClick={cancel} className="border-white/10 hover:bg-white/5 text-white">
                  {failedStep === "start" ? "Cancel" : "Skip"}
                </Button>
                <Button onClick={retry} className="bg-orange-500 text-white hover:bg-orange-600 font-medium">
                  Retry
                </Button>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
