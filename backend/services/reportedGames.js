// Hub games the server can't replay: they're played in the browser and only their result is reported.
// Proof of Patience, Max Fruit Slicer, Void Striker, Space Huggers, Need for Hair and Max Prø Fishing.
//
// Before the server signs a result, the game's rules here check it, as their old signing endpoints did:
// the shape of every field, what a run can plausibly score, and for Proof of Patience whether the score
// fits the run's answers, length and fire rate. The score saved on chain is worked out here, never taken
// as is, and so is the play time the run can earn (see the hub controller).
//
// Each game: check(result) returns { score, details, durationMs } or { error }. `details` are the fields
// of the game's result data (DETAILS in hub.js), and durationMs is how long the run was played.
import { GAME_CONFIG } from "../config/constants.js";

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const MINUTE = 60_000;
const MAX_RUN_MS = 60 * MINUTE; // longer runs are capped, not rejected

// What a run's reported fields must be: integers within [min, max].
function readFields(result, spec) {
  const out = {};
  for (const [key, [min, max]] of Object.entries(spec)) {
    const v = Number(result?.[key]);
    if (!isInt(v, min, max)) return { error: `bad ${key}` };
    out[key] = v;
  }
  return out;
}

// Proof of Patience: best real runs score about 8,500 on phones (7,500 on PC); the ceiling leaves
// headroom for exceptional runs without letting inflated scores through.
const POP = { MAX_SCORE: 15_000, TOLERANCE: 1.25, MAX_ANSWERS_PER_SECOND: 8, MAX_SHOTS_PER_SECOND: 17 };
const popHonestScoreCeiling = (a, h) => 170 * a * (a + 1) + 1_310 * a + 3 * h * a + 20 * h + 8_300;

export function popImplausibleReason({ score, survivalSeconds, answered, shots, hits }) {
  if (hits > shots) return "More hits than shots.";
  if (score > POP.MAX_SCORE) return "Score is above the maximum.";
  const duration = survivalSeconds + 1;
  const ceiling = Math.min(popHonestScoreCeiling(answered, hits) * POP.TOLERANCE, POP.MAX_SCORE);
  if (score > ceiling) return "Score is higher than this run's answers could produce.";
  if (answered > duration * POP.MAX_ANSWERS_PER_SECOND) return "More answers than the round length allows.";
  if (shots > duration * POP.MAX_SHOTS_PER_SECOND + 1) return "More shots than the fire rate allows.";
  return null;
}

export const REPORTED_GAMES = {
  proof_of_patience: {
    check(result) {
      const r = readFields(result, {
        score: [0, POP.MAX_SCORE], survivalSeconds: [0, 3600], answered: [0, 100_000], shots: [0, 1_000_000], hits: [0, 1_000_000],
      });
      if (r.error) return r;
      const implausible = popImplausibleReason(r);
      if (implausible) return { error: implausible };
      const { score, ...details } = r;
      return { score, details, durationMs: r.survivalSeconds * 1000 };
    },
  },

  // The game stops its score at 3,000.
  fruit_ninja: {
    check(result) {
      const r = readFields(result, {
        finalScore: [0, 3000], levelReached: [0, 10_000], fruitsSliced: [0, 1_000_000], durationMs: [0, 24 * 60 * MINUTE],
      });
      if (r.error) return r;
      if (r.fruitsSliced > (r.durationMs / 1000) * 12 + 12) return { error: "More fruit sliced than the run's length allows." };
      return { score: r.finalScore, details: { levelReached: r.levelReached, fruitsSliced: r.fruitsSliced, durationMs: r.durationMs }, durationMs: r.durationMs };
    },
  },

  // Void Striker: the game caps a level's score at 65,535.
  default_legacy: {
    check(result) {
      const r = readFields(result, { score: [0, 65_535], level: [1, 10_000], durationMs: [0, 24 * 60 * MINUTE] });
      if (r.error) return r;
      return { score: r.score, details: { level: r.level, durationMs: r.durationMs }, durationMs: r.durationMs };
    },
  },

  // Space Huggers: one run per level; the score comes from the level's kills and the lives left.
  space_huggers: {
    check(result) {
      const r = readFields(result, { level: [1, 10_000], kills: [0, 10_000], livesRemaining: [0, 99], durationMs: [0, 24 * 60 * MINUTE] });
      if (r.error) return r;
      const score = Math.min(r.kills * 30 + r.livesRemaining * 100, 65_535);
      return { score, details: { level: r.level, kills: r.kills, livesRemaining: r.livesRemaining, durationMs: r.durationMs }, durationMs: r.durationMs };
    },
  },

  // Need for Hair: points count down from the start, so a faster race scores more.
  racing_game: {
    check(result) {
      const r = readFields(result, { timeTakenMs: [5_000, 30 * MINUTE] });
      if (r.error) return r;
      const score = Math.max(0, GAME_CONFIG.RACE_INITIAL_POINTS - Math.floor(r.timeTakenMs / 1000) * GAME_CONFIG.RACE_POINTS_DECREMENT_PER_SECOND);
      return { score, details: { timeMs: r.timeTakenMs }, durationMs: r.timeTakenMs };
    },
  },

  // Max Prø Fishing: the game stops its score at 3,000.
  fishing_party: {
    check(result) {
      const r = readFields(result, { finalScore: [0, 3000], totalFish: [0, 100_000], durationMs: [0, 24 * 60 * MINUTE] });
      if (r.error) return r;
      if (r.totalFish > (r.durationMs / 1000) * 5 + 5) return { error: "More fish than the run's length allows." };
      return { score: r.finalScore, details: { totalFish: r.totalFish, durationMs: r.durationMs }, durationMs: r.durationMs };
    },
  },
};

export { MAX_RUN_MS };
