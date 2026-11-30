const { expect } = require("chai");
const { ethers } = require("hardhat");

const units = (n) => ethers.parseUnits(String(n), 18);

async function deploy() {
  const [admin, alice, bob, carol, allocator, stranger] = await ethers.getSigners();
  const hemi = await (await ethers.getContractFactory("MockERC20")).deploy("Hemi", "HEMI");
  const rewards = await (await ethers.getContractFactory("RewardDistributor")).deploy(admin.address, 86400, await hemi.getAddress());
  await hemi.mint(admin.address, units(1_000_000));
  return { rewards, hemi, admin, alice, bob, carol, allocator, stranger, address: await rewards.getAddress() };
}

describe("RewardDistributor", () => {
  it("only allocates what it holds, and pays each wallet what it was allocated", async () => {
    const { rewards, hemi, admin, alice, bob, address } = await deploy();

    // Nothing funded yet: an allocation would be a promise it can't keep.
    await expect(rewards.allocate(alice.address, units(150), ""))
      .to.be.revertedWithCustomError(rewards, "NotEnoughFunding").withArgs(units(150), 0);

    await hemi.transfer(address, units(200));
    await expect(rewards.bulkAllocate([alice.address, bob.address], [units(150), units(50)], "Weekly event · week 46"))
      .to.emit(rewards, "Allocated").withArgs(alice.address, 1, units(150), units(150))
      .and.to.emit(rewards, "Allocated").withArgs(bob.address, 1, units(50), units(50))
      .and.to.emit(rewards, "AllocationBatch").withArgs(1, admin.address, "Weekly event · week 46", 2, units(200));

    // Fully allocated: one more token would be more than it holds.
    await expect(rewards.allocate(alice.address, 1, "")).to.be.revertedWithCustomError(rewards, "NotEnoughFunding");
    expect(await rewards.outstanding()).to.equal(units(200));
    expect(await rewards.surplus()).to.equal(0);

    // What the Rewards page reads, and the claim it sends.
    expect(await rewards.allocated(alice.address)).to.equal(units(150));
    expect(await rewards.claimed(alice.address)).to.equal(0);
    await expect(rewards.connect(alice).claim())
      .to.emit(rewards, "Claimed").withArgs(alice.address, units(150), alice.address)
      .and.to.emit(hemi, "Transfer").withArgs(address, alice.address, units(150));
    expect(await hemi.balanceOf(alice.address)).to.equal(units(150));
    expect(await rewards.claimed(alice.address)).to.equal(units(150));
    expect(await rewards.allocationOf(alice.address)).to.deep.equal([units(150), units(150), 0n]);

    // Nothing left: claiming again, or claiming without an allocation, fails.
    await expect(rewards.connect(alice).claim()).to.be.revertedWithCustomError(rewards, "NothingToClaim");
    await expect(rewards.connect(admin).claim()).to.be.revertedWithCustomError(rewards, "NothingToClaim");

    // Next week's prize adds up on top.
    await hemi.transfer(address, units(100));
    await rewards.allocate(alice.address, units(100), "Weekly event · week 47");
    expect(await rewards.allocationOf(alice.address)).to.deep.equal([units(250), units(150), units(100)]);
    await rewards.connect(alice).claim();
    expect(await hemi.balanceOf(alice.address)).to.equal(units(250));

    expect(await rewards.claimableOf([alice.address, bob.address])).to.deep.equal([0n, units(50)]);
    expect(await rewards.totalAllocated()).to.equal(units(300));
    expect(await rewards.totalClaimed()).to.equal(units(250));
    expect(await rewards.outstanding()).to.equal(units(50));
  });

  it("rejects a batch sent twice and malformed batches", async () => {
    const { rewards, hemi, alice, bob, address } = await deploy();
    await hemi.transfer(address, units(10_000));

    await rewards.bulkAllocate([alice.address], [units(10)], "Weekly event · week 46");
    expect(await rewards.isNoteUsed("Weekly event · week 46")).to.equal(true);
    await expect(rewards.bulkAllocate([alice.address], [units(10)], "Weekly event · week 46"))
      .to.be.revertedWithCustomError(rewards, "NoteAlreadyUsed").withArgs("Weekly event · week 46");
    // Batches without a note aren't checked.
    await rewards.allocate(alice.address, units(1), "");
    await rewards.allocate(alice.address, units(1), "");
    expect(await rewards.allocated(alice.address)).to.equal(units(12));

    await expect(rewards.bulkAllocate([], [], "a")).to.be.revertedWithCustomError(rewards, "EmptyBatch");
    await expect(rewards.bulkAllocate([alice.address], [1, 2], "b")).to.be.revertedWithCustomError(rewards, "LengthMismatch");
    await expect(rewards.bulkAllocate([ethers.ZeroAddress], [1], "c")).to.be.revertedWithCustomError(rewards, "ZeroAddress");
    await expect(rewards.bulkAllocate([bob.address], [0], "d")).to.be.revertedWithCustomError(rewards, "ZeroAmount");
    const tooMany = Array.from({ length: 501 }, () => bob.address);
    await expect(rewards.bulkAllocate(tooMany, tooMany.map(() => 1), "e"))
      .to.be.revertedWithCustomError(rewards, "BatchTooLarge").withArgs(501, 500);
    // A failed batch doesn't use up its note.
    expect(await rewards.isNoteUsed("a")).to.equal(false);
  });

  it("allocates a full batch of 500 wallets in one transaction", async () => {
    const { rewards, hemi, address } = await deploy();
    await hemi.transfer(address, units(50_000));
    const wallets = Array.from({ length: 500 }, () => ethers.Wallet.createRandom().address);
    const tx = await rewards.bulkAllocate(wallets, wallets.map(() => units(100)), "Season 12");
    const { gasUsed } = await tx.wait();
    console.log(`      bulkAllocate, 500 new wallets: ${gasUsed.toLocaleString("en")} gas`);
    expect(gasUsed).to.be.lessThan(20_000_000n);
    expect(await rewards.outstanding()).to.equal(units(50_000));
  });

  it("takes back unclaimed allocations and withdraws only what nobody is owed", async () => {
    const { rewards, hemi, admin, alice, bob, address } = await deploy();
    await hemi.transfer(address, units(300));
    await rewards.bulkAllocate([alice.address, bob.address], [units(100), units(100)], "");
    await rewards.connect(alice).claim();

    // Alice already has hers; Bob's can be taken back, but no more than he's owed.
    await expect(rewards.deallocate(alice.address, 1, "")).to.be.revertedWithCustomError(rewards, "MoreThanUnclaimed").withArgs(alice.address, 0);
    await expect(rewards.deallocate(bob.address, units(101), "")).to.be.revertedWithCustomError(rewards, "MoreThanUnclaimed");
    await expect(rewards.bulkDeallocate([bob.address], [units(40)], "Wrong prize"))
      .to.emit(rewards, "Deallocated").withArgs(bob.address, 2, units(40), units(60))
      .and.to.emit(rewards, "DeallocationBatch").withArgs(2, admin.address, "Wrong prize", 1, units(40));

    // Held 200, owed 60 to Bob: 140 is free.
    expect(await rewards.surplus()).to.equal(units(140));
    await expect(rewards.withdraw(admin.address, units(141))).to.be.revertedWithCustomError(rewards, "MoreThanSurplus").withArgs(units(140));
    await expect(rewards.withdraw(admin.address, units(140))).to.emit(rewards, "Withdrawn").withArgs(admin.address, units(140));
    expect(await hemi.balanceOf(address)).to.equal(units(60));

    // Bob can still claim everything he's owed.
    await rewards.connect(bob).claim();
    expect(await hemi.balanceOf(bob.address)).to.equal(units(60));
    expect(await hemi.balanceOf(address)).to.equal(0);
  });

  it("pauses claims but not allocating", async () => {
    const { rewards, hemi, alice, stranger, address } = await deploy();
    await hemi.transfer(address, units(100));
    await rewards.allocate(alice.address, units(50), "");

    await expect(rewards.connect(stranger).pause()).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    await rewards.pause();
    await expect(rewards.connect(alice).claim()).to.be.revertedWithCustomError(rewards, "EnforcedPause");
    await rewards.allocate(alice.address, units(50), "");
    await rewards.unpause();
    await rewards.connect(alice).claim();
    expect(await hemi.balanceOf(alice.address)).to.equal(units(100));
  });

  it("lets allocators send rewards straight to wallets", async () => {
    const { rewards, hemi, alice, bob, carol, allocator, stranger, address } = await deploy();
    await hemi.transfer(address, units(100));
    const ALLOCATOR = await rewards.ALLOCATOR_ROLE();
    await rewards.grantRole(ALLOCATOR, allocator.address);

    await rewards.connect(allocator).bulkAllocate([alice.address, bob.address], [units(30), units(20)], "");
    await expect(rewards.connect(stranger).claimFor(alice.address)).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    await expect(rewards.connect(allocator).claimFor(alice.address))
      .to.emit(rewards, "Claimed").withArgs(alice.address, units(30), allocator.address);
    await expect(rewards.connect(allocator).claimFor(carol.address)).to.be.revertedWithCustomError(rewards, "NothingToClaim");

    // Carol has nothing and Alice already has hers: both are skipped.
    await rewards.connect(allocator).claimForMany([alice.address, bob.address, carol.address]);
    expect(await hemi.balanceOf(alice.address)).to.equal(units(30));
    expect(await hemi.balanceOf(bob.address)).to.equal(units(20));
  });

  it("keeps every admin action behind its role", async () => {
    const { rewards, hemi, admin, alice, allocator, stranger, address } = await deploy();
    const ALLOCATOR = await rewards.ALLOCATOR_ROLE();
    await rewards.grantRole(ALLOCATOR, allocator.address);
    await hemi.transfer(address, units(100));

    await expect(rewards.connect(stranger).allocate(alice.address, 1, "")).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    await expect(rewards.connect(stranger).bulkAllocate([alice.address], [1], "")).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    await expect(rewards.connect(stranger).deallocate(alice.address, 1, "")).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    // An allocator can't take the funds.
    await expect(rewards.connect(allocator).withdraw(allocator.address, 1)).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");
    await expect(rewards.connect(allocator).recoverERC20(await hemi.getAddress(), allocator.address, 1)).to.be.revertedWithCustomError(rewards, "AccessControlUnauthorizedAccount");

    // The reward token only leaves through withdraw(); other tokens sent by mistake can be recovered.
    await expect(rewards.recoverERC20(await hemi.getAddress(), admin.address, 1)).to.be.revertedWithCustomError(rewards, "CannotRecoverRewardToken");
    const other = await (await ethers.getContractFactory("MockERC20")).deploy("Other", "OTH");
    await other.mint(address, 5);
    await expect(rewards.recoverERC20(await other.getAddress(), admin.address, 5))
      .to.emit(rewards, "TokensRecovered").withArgs(await other.getAddress(), admin.address, 5);

    // fund() pulls approved tokens and logs it.
    await hemi.approve(address, units(25));
    await expect(rewards.fund(units(25))).to.emit(rewards, "Funded").withArgs(admin.address, units(25));
    expect(await rewards.surplus()).to.equal(units(125));
  });
});
