import fs from 'node:fs';
import path from 'node:path';
import hre from 'hardhat';

// Allocates rewards from a CSV file on a RewardDistributor.
//
//   allocations.csv   one "wallet,amount" per line, amounts in whole tokens (12.5 is fine). A header
//                     line, blank lines and lines starting with # are skipped. A wallet listed twice
//                     gets the sum.
//
// Settings, from the environment or contract/.env:
//   REWARDS_CONTRACT  the RewardDistributor's address
//   NOTE              this batch's note, e.g. "Weekly event · week 47". Required: a note can only be
//                     used once, which stops the same list being paid twice.
//   ALLOCATIONS       the CSV file (default allocations.csv in the contract folder)
//   SEND=yes          actually send. Without it, this only checks the file and prints the plan.
//
// More than 500 wallets are sent in batches of 500, noted "<NOTE> (1/3)" and so on. If a run stops
// halfway, run it again: batches already sent are recognized by their note and skipped.

const BATCH = 500;
const TOKEN_ABI = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];

function readAllocations(file, decimals) {
  const { ethers } = hre;
  const totals = new Map();
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const [wallet, amount, extra] = line.split(',').map((s) => s.trim());
    if (i === 0 && !ethers.isAddress(wallet)) return; // header
    if (extra !== undefined || !ethers.isAddress(wallet) || !/^\d+(\.\d+)?$/.test(amount ?? '')) {
      throw new Error(`${path.basename(file)} line ${i + 1}: expected "wallet,amount", got "${line}"`);
    }
    const units = ethers.parseUnits(amount, decimals);
    if (units === 0n) throw new Error(`${path.basename(file)} line ${i + 1}: amount is 0`);
    const key = ethers.getAddress(wallet);
    if (totals.has(key)) console.log(`  note: ${key} is listed more than once; its amounts are added up`);
    totals.set(key, (totals.get(key) ?? 0n) + units);
  });
  return [...totals];
}

async function main() {
  const { ethers } = hre;
  const [signer] = await ethers.getSigners();
  const address = process.env.REWARDS_CONTRACT;
  const note = process.env.NOTE?.trim();
  const file = path.resolve(process.env.ALLOCATIONS || 'allocations.csv');
  const send = process.env.SEND === 'yes';
  if (!address || !ethers.isAddress(address)) throw new Error('Set REWARDS_CONTRACT to the RewardDistributor address.');
  if (!note) throw new Error('Set NOTE to a name for this batch, e.g. "Weekly event · week 47".');
  if (!fs.existsSync(file)) throw new Error(`No allocations file at ${file}.`);

  const rewards = await ethers.getContractAt('RewardDistributor', address, signer);
  const token = new ethers.Contract(await rewards.token(), TOKEN_ABI, signer);
  const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()]);
  const fmt = (units) => `${ethers.formatUnits(units, decimals)} ${symbol}`;

  const allocations = readAllocations(file, decimals);
  if (allocations.length === 0) throw new Error(`${file} has no allocations.`);
  const batches = [];
  for (let i = 0; i < allocations.length; i += BATCH) batches.push(allocations.slice(i, i + BATCH));
  const noteFor = (i) => (batches.length === 1 ? note : `${note} (${i + 1}/${batches.length})`);

  const sent = await Promise.all(batches.map((_, i) => rewards.isNoteUsed(noteFor(i))));
  const toSend = batches.filter((_, i) => !sent[i]);
  const total = toSend.flat().reduce((sum, [, units]) => sum + units, 0n);
  const surplus = await rewards.surplus();

  console.log(`RewardDistributor ${address} (${symbol})`);
  console.log(`  ${allocations.length} wallets in ${batches.length} batch(es), note "${note}"`);
  if (sent.some(Boolean)) console.log(`  ${sent.filter(Boolean).length} batch(es) already sent earlier; skipping them`);
  console.log(`  to allocate now: ${fmt(total)}`);
  console.log(`  free to allocate: ${fmt(surplus)}`);

  if (toSend.length === 0) return console.log('\nNothing left to send.');
  if (total > surplus) throw new Error(`Not enough ${symbol} in the contract: send it ${fmt(total - surplus)} more first.`);
  if (!(await rewards.hasRole(await rewards.ALLOCATOR_ROLE(), signer.address))) {
    throw new Error(`${signer.address} doesn't have ALLOCATOR_ROLE on this contract.`);
  }
  if (!send) return console.log('\nDry run: nothing sent. Run again with SEND=yes to allocate.');

  for (const [i, batch] of batches.entries()) {
    if (sent[i]) continue;
    const tx = await rewards.bulkAllocate(batch.map(([w]) => w), batch.map(([, u]) => u), noteFor(i));
    console.log(`  batch ${i + 1}/${batches.length}: ${tx.hash}`);
    await tx.wait();
  }
  console.log(`\nAllocated ${fmt(total)} to ${toSend.flat().length} wallets.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
