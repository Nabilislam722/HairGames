// Moto Rush anti-cheat: the backend replays the recorded controls with the game's own physics (loaded
// from client/public/moto-rush) and signs only what that replay produced (see the hub controller).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));

export const GAME_DIR = resolve(process.env.MOTO_RUSH_DIR || join(here, "..", "..", "client", "public", "moto-rush"));
// detmath must load before planck
export const PHYSICS_FILES = ["js/detmath.js", "vendor/planck.min.js", "js/levels.js", "js/sim.js"];

export const LEVEL_COUNT = 500;
export const STEP = 1 / 120;
export const MAX_STEPS = 120 * 60 * 15;
const MAX_INPUT_RUNS = 50_000;

export function rulesFingerprint(gameDir = GAME_DIR) {
  const hash = createHash("sha256");
  for (const file of PHYSICS_FILES) {
    const text = readFileSync(join(gameDir, file), "utf8").replace(/\r\n/g, "\n");
    hash.update(`${file}\n${text}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

let physics = null;
export function loadPhysics() {
  if (physics) return physics;
  const context = vm.createContext({});
  context.self = context;
  for (const file of PHYSICS_FILES) {
    vm.runInContext(readFileSync(join(GAME_DIR, file), "utf8"), context, { filename: file });
  }
  physics = { Sim: context.MotoSim.Sim, BIKES: context.MotoSim.BIKES, LEVELS: context.MotoLevels.LEVELS };
  return physics;
}

export const bikeCount = () => loadPhysics().BIKES.length;
export const bikeInfo = (bike) => loadPhysics().BIKES[bike];

// inputs: [[mask, steps], ...] with gas 1, brake 2, back 4, fwd 8
function decodeInputs(inputs) {
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_INPUT_RUNS) return null;
  let total = 0;
  for (const run of inputs) {
    if (!Array.isArray(run) || run.length !== 2) return null;
    const [mask, steps] = run;
    if (!Number.isInteger(mask) || mask < 0 || mask > 15 || !Number.isInteger(steps) || steps < 1) return null;
    total += steps;
    if (total > MAX_STEPS) return null;
  }
  return total;
}
const toInput = (mask) => ({ gas: !!(mask & 1), brake: !!(mask & 2), back: !!(mask & 4), fwd: !!(mask & 8) });

export function replayRide({ levelId, bike, inputs, reviveStep = null }) {
  const { Sim, BIKES, LEVELS } = loadPhysics();
  if (!Number.isInteger(levelId) || levelId < 1 || levelId > LEVELS.length) return { valid: false, reason: "unknown level" };
  if (!Number.isInteger(bike) || bike < 0 || bike >= BIKES.length) return { valid: false, reason: "unknown bike" };
  const total = decodeInputs(inputs);
  if (total === null) return { valid: false, reason: "malformed inputs" };
  if (reviveStep !== null && (!Number.isInteger(reviveStep) || reviveStep < 1 || reviveStep >= total)) {
    return { valid: false, reason: "malformed revive" };
  }

  const sim = new Sim(levelId - 1, bike);
  let step = 0;
  for (const [mask, steps] of inputs) {
    const inp = toInput(mask);
    for (let i = 0; i < steps; i++, step++) {
      if (step === reviveStep && !sim.revive()) return { valid: false, reason: "revive not allowed here" };
      sim.step(inp, STEP);
      sim.drainEvents();
      if (sim.state === "finished") {
        const t = sim.result();
        return { valid: true, finished: true, timeMs: Math.round(t * 1000), stars: sim.starsFor(t), steps: step + 1 };
      }
    }
  }
  return { valid: true, finished: false, reason: sim.state === "crashed" ? "crashed" : "did not reach the finish" };
}
