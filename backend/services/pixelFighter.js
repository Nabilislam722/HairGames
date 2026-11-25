import { randomInt } from "node:crypto";
import { CHARACTER_IDS, DIFFICULTIES, RULES_ID, replayMatch } from "./pixelFighterEngine.js";

// pixelFighterEngine.js is the game's own engine, bundled by the pixel-fighter repo's
// `npm run build:hairgames`, which also builds client/public/pixel-fighter/. Rebuild both together,
// and restart the backend after replacing it.

export { CHARACTER_IDS, DIFFICULTIES, replayMatch };

/**
 * Fingerprint of the engine this process loaded (it's part of the module). The game build sends
 * the same value, so matches played on another engine are refused instead of failing the replay.
 */
export function rulesFingerprint() {
  return RULES_ID;
}

/** The CPU for a new match: a random fighter other than the player's, and the seed of its AI. */
export function drawOpponent(p1) {
  const pool = CHARACTER_IDS.filter((id) => id !== p1);
  return { p2: pool[randomInt(pool.length)], seed: randomInt(1, 0x7fffffff) };
}
