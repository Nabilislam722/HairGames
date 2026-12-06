// HairGames embedding. HairGames (game.hairtoken.xyz) serves a copy of this game at /mad-scientist/
// and shows it in an iframe on its Mad Scientist page. Two URL flags change the game there:
//
//   ?hairgames  hides the game's own Hemi wallet and "Submit to Hemi" button: HairGames saves runs
//               itself. Block Raids still play on their Bitcoin seed.
//   ?chain      also has the page start every run on chain before it begins, and hands the run's
//               result back when it ends. The HairGames server checks the result before signing it.
//
// Page and game talk through same-origin postMessage. The game sends { source: 'mad-scientist' }:
//   { type: 'start', requestId, raidId }      start a run on chain (raidId 0 for a normal run)
//   { type: 'finished', sessionId, result }   the run ended; result is described at reportRun
// and the page answers a start with { source: 'hairgames' }:
//   { type: 'session', requestId, sessionId } the run is started: play
//   { type: 'error', requestId }              it wasn't (the page shows why): stay on the menu
//
// `npm run build:hairgames -- <path to the HairGames repo>` copies the game there.

const params = new URLSearchParams(location.search);

export const HAIRGAMES = params.has('hairgames') && window.parent !== window;
export const CHAIN = HAIRGAMES && params.has('chain');

/**
 * In HairGames the score is the run's Hair Points: every kill scores a flat 100 (elites and combos
 * don't change it), clearing a wave still adds 100 × its number, and the score stops at 3,000,
 * HairGames' most per play. The HairGames backend checks the score against the same rule (checkRun
 * in backend/services/madScientist.js), so change both together. Outside HairGames KILL_SCORE is
 * null and a kill scores the guard's points × elite × combo as usual.
 */
export const KILL_SCORE = HAIRGAMES ? 100 : null;
export const SCORE_CAP = HAIRGAMES ? 3000 : Infinity;

const pending = new Map();
let nextRequest = 0;

if (HAIRGAMES) {
  addEventListener('message', (e) => {
    if (e.source !== window.parent || e.origin !== location.origin) return;
    const msg = e.data;
    if (msg?.source !== 'hairgames') return;
    const request = pending.get(msg.requestId);
    if (!request) return;
    pending.delete(msg.requestId);
    if (msg.type === 'session' && typeof msg.sessionId === 'string') request.resolve(msg.sessionId);
    else request.reject(new Error('The run was not started.'));
  });
}

const send = (msg) => window.parent.postMessage({ source: 'mad-scientist', ...msg }, location.origin);

/** Asks the page to start a run on chain. Resolves with the run's session id, rejects if it didn't. */
export function requestRun(raid) {
  const requestId = ++nextRequest;
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    send({ type: 'start', requestId, raidId: raid ? raid.raidId : 0 });
  });
}

/**
 * Hands a finished run to the page. `result` holds whole numbers only:
 * score, kills, sector and wave (where the run ended, both from 1), globalWave (waves reached in
 * all), durationMs (time played, pauses not counted), raidId (0 for a normal run) and weapon (1–10).
 */
export function reportRun(sessionId, result) {
  send({ type: 'finished', sessionId, result });
}
