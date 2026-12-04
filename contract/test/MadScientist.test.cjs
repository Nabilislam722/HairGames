const { expect } = require("chai");
const { ethers, network } = require("hardhat");

// The backend's own signing and checks, so the test proves the contract and the backend agree.
const service = () => import("../../backend/services/madScientist.js");

describe("MadScientist", () => {
  it("saves a checked run once and rejects bad ones", async () => {
    const { signRunResult } = await service();
    const [owner, player, other] = await ethers.getSigners();
    const signer = ethers.Wallet.createRandom();
    const fee = ethers.parseEther("0.000006");
    const c = await (await ethers.getContractFactory("MadScientist")).deploy(signer.address, fee);
    const contract = await c.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const sessionId = ethers.hexlify(ethers.randomBytes(32));

    await expect(c.connect(player).startRun()).to.emit(c, "RunStarted").withArgs(player.address, 1);

    const result = { score: 2450, kills: 14, wave: 3, durationMs: 61500, raidId: 6412 };
    const sign = (r, runId = 1) => signRunResult(signer, { player: player.address, runId, result: r, sessionId, contract, chainId });
    const sig = await sign(result);

    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: finished too fast");
    await network.provider.send("evm_increaseTime", [62]);
    await network.provider.send("evm_mine");

    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: 0 })).to.be.revertedWith("MadScientist: incorrect fee");
    await expect(c.connect(player).submitRun({ ...result, score: 9999 }, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: invalid signature");
    await expect(c.connect(player).submitRun({ ...result, raidId: 0 }, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: invalid signature");
    await expect(c.connect(player).submitRun(result, ethers.ZeroHash, sig, { value: fee })).to.be.revertedWith("MadScientist: invalid signature");
    await expect(c.connect(other).submitRun(result, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: no open run");

    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: fee }))
      .to.emit(c, "RunCompleted").withArgs(player.address, 1, 2450, 14, 3, 61500, 6412, sessionId);
    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: no open run");

    const s = await c.stats(player.address);
    expect(s.runs).to.equal(1); expect(s.bestScore).to.equal(2450); expect(s.bestWave).to.equal(3);
    expect(s.totalScore).to.equal(2450); expect(s.totalKills).to.equal(14);

    // A signature for run 1 can't be used on run 2.
    await c.connect(player).startRun();
    await network.provider.send("evm_increaseTime", [62]);
    await network.provider.send("evm_mine");
    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: invalid signature");
    await expect(c.connect(player).submitRun(result, sessionId, await sign(result, 2), { value: fee })).to.emit(c, "RunCompleted");

    // Paused: no starts or saves.
    await c.pause();
    await expect(c.connect(player).startRun()).to.be.revertedWithCustomError(c, "EnforcedPause");
    await c.unpause();

    expect(await ethers.provider.getBalance(contract)).to.equal(fee * 2n);
    await expect(c.connect(player).claimFees(player.address)).to.be.reverted;
    await expect(c.claimFees(owner.address)).to.emit(c, "FeesWithdrawn").withArgs(owner.address, fee * 2n);
  });
});

describe("Mad Scientist result checks (backend/services/madScientist.js)", () => {
  // A run that died early in wave 3 of sector 1: 14 kills, all of them possible.
  const run = { score: 2450, kills: 14, sector: 1, wave: 3, globalWave: 3, durationMs: 61500, raidId: 0, weapon: 1 };

  it("accepts runs the game can produce", async () => {
    const { checkRun, maxScore, maxKills } = await service();
    expect(checkRun(run)).to.deep.equal({ ok: true, result: run });
    // Died in the intro of sector 2, before its first wave: the game reports wave 1 and 5 waves.
    expect(checkRun({ ...run, sector: 2, wave: 1, globalWave: 5, kills: 30, score: 9000 }).ok).to.equal(true);
    // The highest score the kills and waves allow, and the most kills the waves allow.
    const kills = maxKills(10);
    expect(checkRun({ ...run, sector: 2, wave: 5, globalWave: 10, kills, score: maxScore(kills, 10), durationMs: 300000 }).ok).to.equal(true);
    // Extra fields from the game are ignored.
    expect(checkRun({ ...run, potions: 9 }).result).to.deep.equal(run);
  });

  it("refuses runs the game can't produce", async () => {
    const { checkRun, maxScore, maxKills } = await service();
    const reason = (r) => checkRun(r).reason;
    expect(reason({ ...run, kills: maxKills(3) + 1, score: 200000 })).to.equal("more kills than those waves have guards");
    expect(reason({ ...run, score: run.kills * 100 - 1 })).to.equal("score too low for the kills");
    expect(reason({ ...run, score: maxScore(run.kills, run.globalWave) + 1 })).to.equal("score higher than those kills can make");
    expect(reason({ ...run, sector: 2, wave: 5, globalWave: 10, durationMs: 17999 })).to.equal("more waves than the time played allows");
    expect(reason({ ...run, sector: 2, wave: 3, globalWave: 7 })).to.equal("sector, wave and waves reached disagree");
    expect(reason({ ...run, wave: 6, globalWave: 6 })).to.equal("sector or wave out of range");
    expect(reason({ ...run, durationMs: 2000 })).to.equal("run length out of range");
    expect(reason({ ...run, durationMs: 4 * 60 * 60 * 1000 })).to.equal("run length out of range");
    expect(reason({ ...run, weapon: 11 })).to.equal("unknown gun");
    expect(reason({ ...run, raidId: 2 ** 32 })).to.equal("unknown raid");
    expect(reason({ ...run, score: 2450.5 })).to.equal("score is not a whole number");
    expect(reason({ ...run, kills: -1 })).to.equal("kills is not a whole number");
    expect(reason({ ...run, kills: "14" })).to.equal("kills is not a whole number");
    expect(reason(null)).to.equal("score is not a whole number");
  });

  it("keeps an early death's score low", async () => {
    // A run that reaches wave 4 can't reach the 3,000 HP cap (a 30,000 score) at scale 0.1.
    const { maxScore, maxKills } = await service();
    expect(maxScore(maxKills(4), 4)).to.be.lessThan(30000);
  });
});
