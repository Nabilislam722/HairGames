import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, Loader2, AlertCircle } from "lucide-react";
import { useAccount } from "wagmi";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { Button } from "@/components/ui/button";
import { HUB_ADDRESS, friendlyHubError, useHubRun } from "@/lib/hub";
import { PlayWithBadge, hubStepLabel } from "@/components/arena/HubPlay";

// Space Huggers on HairGames Hub V2 (lib/hub.js). The game (public/SpaceHuggers) starts playing as soon as
// it loads and tells this page when a level ends (SPACE_HUGGERS_LEVEL_COMPLETE, with its total kills),
// then waits for WEB3_TX_SUCCESS to go on. Each stretch of play from one save to the next is a run on the
// hub: it starts when the game is ready, and the next one starts right after each save, before the game
// goes on. The server works out each level's score from its kills and the lives left.
const SESSION_PATH = "/api/hub/game/space_huggers/session";
const VERIFY_PATH = "/api/hub/game/space_huggers/verify";

export default function SpaceHuggersGame() {
  const { address, isConnected } = useAccount();
  const hub = useHubRun("space_huggers");
  const hubRef = useRef(hub); // a new object every render; callbacks read the latest through this
  hubRef.current = hub;
  const onChain = !!HUB_ADDRESS;

  const [saving, setSaving] = useState(null); // { level, kills } while a level is being saved
  const [error, setError] = useState(null);

  const iframeRef = useRef(null);
  const runRef = useRef(null); // { startedAt, promise } for the open run
  const pendingRef = useRef(null); // the level being saved
  // The game's level sequence: levels go in order, and total kills only reset with level 1.
  const expectedLevelRef = useRef(1);
  const lastTotalKillsRef = useRef(0);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  const tellGame = () => iframeRef.current?.contentWindow?.postMessage({ type: "WEB3_TX_SUCCESS" }, "*");

  // Opens a run if none is open; resolves once it has (or rejects if it couldn't).
  const ensureRun = useCallback(() => {
    if (!runRef.current) {
      const run = { startedAt: Date.now() };
      run.promise = hubRef.current.start({ params: 0, sessionPath: SESSION_PATH }).then(
        () => hubRef.current.dismissStart(),
        (err) => {
          if (runRef.current === run) runRef.current = null;
          throw err;
        },
      );
      runRef.current = run;
    }
    return runRef.current.promise;
  }, []);

  // The game plays from the moment it loads. (A failed start is tried again at the end of the level.)
  useEffect(() => {
    if (onChain && isConnected && address) ensureRun().catch(() => {});
  }, [onChain, isConnected, address, ensureRun]);

  // Saves the pending level and opens the next run, then lets the game go on.
  const saveLevel = useCallback(async (retry = false) => {
    const level = pendingRef.current;
    if (!level) return;
    setError(null);
    try {
      const hub = hubRef.current;
      if (retry) await hub.retrySave();
      else {
        await ensureRun();
        const run = runRef.current;
        runRef.current = null; // the next stretch of play is a new run
        await hub.save({
          verifyPath: VERIFY_PATH,
          body: { result: { level: level.level, kills: level.kills, livesRemaining: level.livesRemaining, durationMs: Date.now() - run.startedAt } },
        });
      }
      hub.dismissSave();
      expectedLevelRef.current = level.level + 1;
      lastTotalKillsRef.current = level.totalKills;
      pendingRef.current = null;
      setSaving(null);
      ensureRun().catch(() => {});
      tellGame();
    } catch (err) {
      setError(friendlyHubError(err));
    }
  }, [ensureRun]);

  const skipLevel = () => {
    const level = pendingRef.current;
    if (level) {
      expectedLevelRef.current = level.level + 1;
      lastTotalKillsRef.current = level.totalKills;
    }
    pendingRef.current = null;
    hubRef.current.dismissSave();
    setSaving(null);
    setError(null);
    ensureRun().catch(() => {});
    tellGame();
  };

  const handlers = useRef(null);
  handlers.current = (data) => {
    if (pendingRef.current) return; // a level is being saved already
    if (!onChain || !isConnected) {
      tellGame(); // nothing to save without a wallet: let the game go on
      return;
    }
    const { level, livesRemaining, kills: totalKills } = data;
    if (level === 1) {
      // A new game: the sequence starts over.
      expectedLevelRef.current = 1;
      lastTotalKillsRef.current = 0;
    } else if (totalKills < lastTotalKillsRef.current || level !== expectedLevelRef.current) {
      console.error("Space Huggers: level out of sequence, not saved", { level, expected: expectedLevelRef.current });
      tellGame();
      return;
    }
    pendingRef.current = { level, livesRemaining, totalKills, kills: totalKills - lastTotalKillsRef.current };
    setSaving({ level, kills: pendingRef.current.kills });
    saveLevel();
  };

  useEffect(() => {
    const onMessage = (event) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data?.type === "SPACE_HUGGERS_LEVEL_COMPLETE") handlers.current(event.data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div className="flex flex-col h-screen bg-background relative">
      {saving && !error && (
        <div className="absolute inset-0 bg-neutral-950/85 backdrop-blur-md z-50 flex flex-col items-center justify-center text-white p-4">
          <Loader2 className="h-12 w-12 animate-spin text-cyan-500 mb-4" />
          <h2 className="text-2xl font-bold tracking-wider text-cyan-400 animate-pulse font-mono">SAVING LEVEL {saving.level}</h2>
          <p className="text-neutral-400 mt-2 text-sm font-mono bg-white/5 border border-white/10 px-4 py-1.5 rounded">
            Level: {saving.level} | Kills: {saving.kills}
          </p>
          <p className="text-xs text-neutral-500 mt-4 font-mono">{hubStepLabel("save", hub.saving) || hubStepLabel("start", hub.starting)}</p>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 bg-neutral-950/90 backdrop-blur-md z-50 flex flex-col items-center justify-center text-white p-6 max-w-xl mx-auto text-center">
          <AlertCircle className="h-14 w-14 text-rose-500 mb-4" />
          <h2 className="text-xl font-bold tracking-wider text-rose-400 font-mono uppercase">Couldn't save the level</h2>
          <p className="text-sm text-neutral-400 mt-2 bg-rose-500/10 border border-rose-500/20 px-4 py-2 rounded font-mono break-all">{error}</p>
          <div className="flex gap-4 mt-6">
            <Button variant="destructive" onClick={skipLevel} className="font-mono text-xs uppercase tracking-wider">
              Skip & Continue
            </Button>
            <Button variant="outline" onClick={() => saveLevel(true)} className="font-mono text-xs uppercase tracking-wider">
              Retry
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
        <Link href="/dashboard">
          <Button variant="ghost" size="sm" className="gap-2 text-muted-foreground hover:text-white">
            <ArrowLeft className="h-4 w-4" /> Back to Dashboard
          </Button>
        </Link>
        <div className="flex items-center gap-4">
          {onChain && isConnected && <PlayWithBadge />}
          {onChain && !isConnected && <ConnectButton label="Connect to save your levels" showBalance={false} chainStatus="none" />}
          <span className="hidden sm:inline text-sm font-semibold text-white">Space Huggers</span>
        </div>
      </div>

      <iframe
        ref={iframeRef}
        src="/SpaceHuggers/index.html"
        className="flex-1 w-full border-none"
        title="Space Huggers"
        allow="autoplay"
      />
    </div>
  );
}
