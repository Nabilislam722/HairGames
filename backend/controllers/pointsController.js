import { ethers } from "ethers";
import UserProfile from "../models/UserProfile.js";
import ProcessedTx from "../models/ProcessedTx.js";
import DailyTaskClaim from "../models/DailyTaskClaim.js";
import { Award } from "lucide-react";

/**
 * GET /api/points/get
 */
export const getPoints = async (req, res) => {
  const { wallet } = req.query;
  if (!wallet) return res.status(400).json({ error: "Wallet required" });

  try {
    const user = await UserProfile.findOne({ wallet: wallet.toLowerCase() });
    res.json({
      wallet: wallet.toLowerCase(),
      points: user ? user.points : 0,
      tasks: user ? user.completedTasks : []
    });
  } catch (error) {
    console.error("getPoints error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * GET /api/points/history?wallet=0x...&days=14
 * What the wallet earned in the last `days` days (14 by default, at most 31), newest first: game payouts
 * from the payout ledger, and daily task rewards (where hub games pay their HP). The client groups them by
 * its own local day.
 */
export const getPointsHistory = async (req, res) => {
  const { wallet } = req.query;
  if (!ethers.isAddress(wallet)) return res.status(400).json({ error: "Wallet required" });
  const days = Math.min(Math.max(Math.floor(Number(req.query.days)) || 14, 1), 31);
  const since = new Date(Date.now() - days * 86400000);
  const walletLower = wallet.toLowerCase();

  try {
    const [games, tasks] = await Promise.all([
      ProcessedTx.find({ wallet: walletLower, createdAt: { $gte: since } }, { hp: 1, createdAt: 1, _id: 0 })
        .sort({ createdAt: -1 }).limit(5000).lean(),
      DailyTaskClaim.find({ wallet: walletLower, createdAt: { $gte: since } }, { reward: 1, createdAt: 1, _id: 0 }).lean(),
    ]);
    const payouts = [
      ...games.map(p => ({ at: p.createdAt.getTime(), hp: p.hp })),
      ...tasks.map(c => ({ at: c.createdAt.getTime(), hp: c.reward })),
    ].sort((a, b) => b.at - a.at);
    res.json({ wallet: walletLower, since: since.getTime(), payouts });
  } catch (error) {
    console.error("getPointsHistory error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * POST /api/points/claim
 */
export const claimTask = async (req, res) => {
  // HAIR Points to add
  let AWARD_HP = 100;
  const { wallet, task } = req.body;
  const walletLower = wallet?.toLowerCase();

  if (!walletLower || (task !== 'twitter_follow' && task !== 'hairy_person' && task !== 'hairy_holder' && task !== 'hair_discord')) {
    return res.status(400).json({ error: "Invalid claim request" });
  }

  try {
    let user = await UserProfile.findOne({ wallet: walletLower });
    if (user && user.completedTasks && user.completedTasks.includes(task)) {
      return res.status(400).json({ error: "Task already completed", alreadyDone: true });
    }
    if(task === 'hairy_holder'){
       AWARD_HP = 10000;
    }
    else if(task === 'hair_discord'){
       AWARD_HP = 2000;
    }

    const updatedUser = await UserProfile.findOneAndUpdate(
      { wallet: walletLower, completedTasks: { $ne: task } },
      {
        $inc: { points: AWARD_HP },
        $addToSet: { completedTasks: task },
        $set: { lastSyncedAt: new Date() }
      },
      { upsert: true, new: true }
    );

    if (!updatedUser) return res.status(400).json({ error: "Task already processed" });

    res.json({ 
      success: true, 
      newTotal: updatedUser.points, 
      tasks: updatedUser.completedTasks 
    });
  } catch (err) {
    console.error("Claim Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};