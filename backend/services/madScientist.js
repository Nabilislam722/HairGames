import { ethers } from "ethers";

// Mad Scientist: Lab Rampage. The game is served from client/public/mad-scientist/ (copied there by
// the game repo's `npm run build:hairgames`). Its runs can't be replayed, so the game reports each
// run's result and checkRun makes sure the result is possible under the game's rules before the
// backend signs it.

export const MAD_SCIENTIST_ABI = [
  "function startRun()",
  "function activeRuns(address) view returns (uint64 runId, uint64 startedAt, bool active)",
  "event RunStarted(address indexed player, uint256 runId)",
  "event RunCompleted(address indexed player, uint256 indexed runId, uint256 score, uint256 kills, uint256 wave, uint256 durationMs, uint256 raidId, bytes32 sessionId)",
];

const iface = new ethers.Interface(MAD_SCIENTIST_ABI);
const RESULT_TYPE = "tuple(uint32 score, uint32 kills, uint16 wave, uint32 durationMs, uint32 raidId)";

// ─── The game's rules that bound a run ──────────────────────────────────
// From js/data.js and js/game.js in the game's repo (Nabilislam722/Web3-Games, mad-scientist/).
// Change these together with the game.

const WAVES_PER_SECTOR = 5;
/** The cheapest guard's score (Enemy01) at no combo: every kill scores at least this. */
const MIN_KILL_SCORE = 100;
/** The combo multiplier rises by 0.5 every 5 kills in a row, up to ×4 (`comboMult`). */
const MAX_COMBO = 4;
/** An elite guard scores 3×: 2× on top of a normal kill. */
const ELITE_EXTRA = 2;
/** Clearing a wave adds 100 × the wave's number in its sector (`waveCleared`). */
const WAVE_CLEAR_BONUS = 100;
/**
 * No wave can be cleared faster: its first guards arrive 0.9 s after it starts, and the next one
 * starts at least 1.6 s after it's cleared.
 */
const MIN_WAVE_MS = 2000;
const MIN_RUN_MS = 3000;
const MAX_RUN_MS = 3 * 60 * 60 * 1000;
const MAX_WAVES = 500;
const MAX_RAID_ID = 0xffffffff;

/**
 * The best guard a run can have met by the time it reached `waves` waves. Guards join at set waves
 * (`ENEMY_UNLOCK`), and the Drone Swarm raid brings the 150-point drone from the first wave.
 */
function bestGuardScore(waves) {
  if (waves >= 7) return 220; // Enemy10 joins at wave index 6
  if (waves === 6) return 180; // Enemy04, index 5
  if (waves === 5) return 170; // Enemy03, index 4
  return 150; // Enemy09, the drone
}

/** Guards wave index g can bring: it spends 4.5 + 1.7 per wave + 2 per sector, and each costs at least 1. */
const maxGuards = (g) => Math.floor(4.5 + 1.7 * g + 2 * Math.floor(g / WAVES_PER_SECTOR)) + 1;
/** Elites wave index g can bring: 1 + the sector's index on a sector's 5th wave, otherwise 1. */
const maxElites = (g) => (g % WAVES_PER_SECTOR === WAVES_PER_SECTOR - 1 ? 1 + Math.floor(g / WAVES_PER_SECTOR) : 1);

const sumWaves = (waves, perWave) => {
  let total = 0;
  for (let g = 0; g < waves; g++) total += perWave(g);
  return total;
};

/** The highest combo multipliers `kills` kills can add up to: one unbroken combo from the first kill. */
function bestComboTotal(kills) {
  let total = 0;
  for (let n = 1; n <= kills; n++) total += Math.min(MAX_COMBO, 1 + Math.floor(n / 5) * 0.5);
  return total;
}

/** The highest score `kills` kills over `waves` waves can make. */
export function maxScore(kills, waves) {
  const best = bestGuardScore(waves);
  const elites = Math.min(kills, sumWaves(waves, maxElites));
  const killScore = best * (bestComboTotal(kills) + ELITE_EXTRA * MAX_COMBO * elites);
  const clearBonus = sumWaves(waves, (g) => WAVE_CLEAR_BONUS * ((g % WAVES_PER_SECTOR) + 1));
  return killScore + clearBonus;
}

export const maxKills = (waves) => sumWaves(waves, maxGuards);

const RESULT_FIELDS = ["score", "kills", "sector", "wave", "globalWave", "durationMs", "raidId", "weapon"];

/**
 * Checks a run's result as the game reported it. Returns { ok: true, result } with just the
 * expected fields, or { ok: false, reason }.
 *
 * These checks stop results the game can't produce, not every cheat: a scripted browser can still
 * report a possible result. The contract also refuses a save sooner than the run's length after its
 * start, so a longer claimed run costs real waiting.
 */
export function checkRun(input) {
  const r = {};
  for (const field of RESULT_FIELDS) {
    const value = input?.[field];
    if (!Number.isSafeInteger(value) || value < 0) return { ok: false, reason: `${field} is not a whole number` };
    r[field] = value;
  }
  if (r.weapon < 1 || r.weapon > 10) return { ok: false, reason: "unknown gun" };
  if (r.raidId > MAX_RAID_ID) return { ok: false, reason: "unknown raid" };
  if (r.wave < 1 || r.wave > WAVES_PER_SECTOR || r.sector < 1) return { ok: false, reason: "sector or wave out of range" };
  if (r.globalWave < 1 || r.globalWave > MAX_WAVES) return { ok: false, reason: "waves out of range" };
  // Waves reached is where the run ended; dying in a new sector's intro counts the waves before it.
  const before = (r.sector - 1) * WAVES_PER_SECTOR;
  if (r.globalWave !== before + r.wave && !(r.wave === 1 && r.sector > 1 && r.globalWave === before)) {
    return { ok: false, reason: "sector, wave and waves reached disagree" };
  }
  if (r.durationMs < MIN_RUN_MS || r.durationMs > MAX_RUN_MS) return { ok: false, reason: "run length out of range" };
  if ((r.globalWave - 1) * MIN_WAVE_MS > r.durationMs) return { ok: false, reason: "more waves than the time played allows" };
  if (r.kills > maxKills(r.globalWave)) return { ok: false, reason: "more kills than those waves have guards" };
  if (r.score < MIN_KILL_SCORE * r.kills) return { ok: false, reason: "score too low for the kills" };
  if (r.score > maxScore(r.kills, r.globalWave)) return { ok: false, reason: "score higher than those kills can make" };
  return { ok: true, result: r };
}

// ─── Chain ──────────────────────────────────────────────────────────────

export async function signRunResult(wallet, { player, runId, result, sessionId, contract, chainId }) {
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "uint256", RESULT_TYPE, "bytes32", "address", "uint256"],
    [player, BigInt(runId), [result.score, result.kills, result.wave, result.durationMs, result.raidId], sessionId, contract, BigInt(chainId)]
  );
  return wallet.signMessage(ethers.getBytes(ethers.keccak256(encoded)));
}

/** Whether a transaction's data is a startRun call. */
export function isStartRun(txData) {
  try {
    return iface.parseTransaction({ data: txData })?.name === "startRun";
  } catch {
    return false;
  }
}

function findEvent(receipt, contractAddress, name) {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
    try {
      const parsed = iface.parseLog(log);
      if (parsed?.name === name) return parsed.args;
    } catch {
      // not one of ours
    }
  }
  return null;
}

export const findRunStarted = (receipt, contractAddress) => findEvent(receipt, contractAddress, "RunStarted");
export const findRunCompleted = (receipt, contractAddress) => findEvent(receipt, contractAddress, "RunCompleted");
