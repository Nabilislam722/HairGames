import mongoose from "mongoose";

// One Mad Scientist run: opened when its start transaction is checked, and verified once the result
// the game reports passes checkRun (backend/services/madScientist.js).
const madScientistSessionSchema = new mongoose.Schema({
  sessionId: { type: String, required: true, unique: true },
  startTxHash: { type: String, required: true, unique: true, lowercase: true },
  wallet: { type: String, required: true, lowercase: true, index: true },
  status: { type: String, enum: ["open", "verified", "rejected"], default: "open" },
  score: { type: Number },
  kills: { type: Number },
  sector: { type: Number },
  wave: { type: Number },
  globalWave: { type: Number },
  durationMs: { type: Number },
  raidId: { type: Number },
  weapon: { type: Number },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 6 * 60 * 60 * 1000) },
});
madScientistSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const VERIFIED_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export default mongoose.model("MadScientistSession", madScientistSessionSchema);
