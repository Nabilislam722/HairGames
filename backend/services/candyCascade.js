// Candy Cascade anti-cheat: the backend replays the player's exact moves with the game's own engine
// and signs only what that replay produced (see the hub controller). The engine is loaded from the
// game's source in this repo (client/src/games/candy-cascade/game/src/core), the same files the
// deployed game is built from; a rules fingerprint catches the two drifting apart.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const CORE_DIR = resolve(
  process.env.CANDY_CASCADE_CORE_DIR || join(here, "..", "..", "client", "src", "games", "candy-cascade", "game", "src", "core")
);

// The game's level count.
export const LEVEL_COUNT = 500;

// Same algorithm as tools/rules-fingerprint.mjs in the game repo: sha256 over every core file,
// sorted by name, with line endings normalised. Must match the build's baked-in value.
export function rulesFingerprint(coreDir = CORE_DIR) {
  const hash = createHash("sha256");
  const files = readdirSync(coreDir).filter((f) => f.endsWith(".js")).sort();
  for (const file of files) {
    const text = readFileSync(join(coreDir, file), "utf8").replace(/\r\n/g, "\n");
    hash.update(`${file}\n${text}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

let replayModule = null;

// Resolves to { valid: true, win, score, stars, movesLeft, moves } or { valid: false, reason }.
export async function replayLevel(levelId, seed, moves) {
  replayModule ??= await import(pathToFileURL(join(CORE_DIR, "replay.js")).href);
  return replayModule.replayLevel(levelId, seed, moves);
}
