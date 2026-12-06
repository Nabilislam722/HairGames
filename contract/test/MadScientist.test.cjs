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

    const result = { score: 245, kills: 14, wave: 3, durationMs: 61500, raidId: 6412 };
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
      .to.emit(c, "RunCompleted").withArgs(player.address, 1, 245, 14, 3, 61500, 6412, sessionId);
    await expect(c.connect(player).submitRun(result, sessionId, sig, { value: fee })).to.be.revertedWith("MadScientist: no open run");

    const s = await c.stats(player.address);
    expect(s.runs).to.equal(1); expect(s.bestScore).to.equal(245); expect(s.bestWave).to.equal(3);
    expect(s.totalScore).to.equal(245); expect(s.totalKills).to.equal(14);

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
  // In HairGames every kill scores 100 and clearing a wave adds 100 × its number. This run died in
  // wave 3 of sector 1 with 14 kills, after clearing waves 1 and 2: 1,400 + 100 + 200 = 1,700, which
  // is also its HP.
  const run = { score: 1700, kills: 14, sector: 1, wave: 3, globalWave: 3, durationMs: 61500, raidId: 0, weapon: 1 };

  it("accepts runs the game can produce", async () => {
    const { checkRun, possibleScores, maxKills, MAX_SCORE } = await service();
    expect(possibleScores(14, 3)).to.deep.equal([1700, 2000]);
    expect(checkRun(run)).to.deep.equal({ ok: true, result: run });
    // Died between waves, after clearing wave 3: its bonus counts too.
    expect(checkRun({ ...run, score: 2000 }).ok).to.equal(true);
    // Died in the intro of sector 2, before its first wave: the game reports wave 1 and 5 waves, all cleared.
    expect(checkRun({ ...run, sector: 2, wave: 1, globalWave: 5, kills: 12, score: 1200 + 1500 }).ok).to.equal(true);
    // A long run stops at the 3,000 cap.
    expect(checkRun({ ...run, sector: 2, wave: 5, globalWave: 10, kills: maxKills(10), score: MAX_SCORE, durationMs: 300000 }).ok).to.equal(true);
    // Extra fields from the game are ignored.
    expect(checkRun({ ...run, potions: 9 }).result).to.deep.equal(run);
  });

  it("refuses runs the game can't produce", async () => {
    const { checkRun, maxKills } = await service();
    const reason = (r) => checkRun(r).reason;
    expect(reason({ ...run, kills: maxKills(3) + 1, score: 2200 })).to.equal("more kills than those waves have guards");
    expect(reason({ ...run, sector: 2, wave: 5, globalWave: 10, kills: 100, score: 3001, durationMs: 300000 })).to.equal("score above the game's 3,000 cap");
    expect(reason({ ...run, score: 1750 })).to.equal("score doesn't match the kills and waves cleared");
    expect(reason({ ...run, score: 1600 })).to.equal("score doesn't match the kills and waves cleared");
    expect(reason({ ...run, kills: 15 })).to.equal("score doesn't match the kills and waves cleared");
    expect(reason({ ...run, sector: 2, wave: 5, globalWave: 10, durationMs: 17999 })).to.equal("more waves than the time played allows");
    expect(reason({ ...run, sector: 2, wave: 3, globalWave: 7 })).to.equal("sector, wave and waves reached disagree");
    expect(reason({ ...run, wave: 6, globalWave: 6 })).to.equal("sector or wave out of range");
    expect(reason({ ...run, durationMs: 2000 })).to.equal("run length out of range");
    expect(reason({ ...run, durationMs: 4 * 60 * 60 * 1000 })).to.equal("run length out of range");
    expect(reason({ ...run, weapon: 11 })).to.equal("unknown gun");
    expect(reason({ ...run, raidId: 2 ** 32 })).to.equal("unknown raid");
    expect(reason({ ...run, score: 1700.5 })).to.equal("score is not a whole number");
    expect(reason({ ...run, kills: -1 })).to.equal("kills is not a whole number");
    expect(reason({ ...run, kills: "14" })).to.equal("kills is not a whole number");
    expect(reason(null)).to.equal("score is not a whole number");
  });

  it("pays 100 HP a kill, up to 3,000 a run", async () => {
    const { possibleScores } = await service();
    // Died in wave 1 with 5 kills: 500 HP, or 600 if the wave was cleared first.
    expect(possibleScores(5, 1)).to.deep.equal([500, 600]);
    // 30 kills over 4 cleared waves would be 3,000 + 1,000: the run stops at 3,000.
    expect(possibleScores(30, 4)[1]).to.equal(3000);
  });
});
