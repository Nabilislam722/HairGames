import hre from 'hardhat';

// Deploys a RewardDistributor for one token. REWARD_TOKEN picks it by symbol (default HEMI), or takes
// any token address. The deployer becomes the admin and holds every role.
const TOKENS = {
  HEMI: '0x99e3dE3817F6081B2568208337ef83295b7f591D',
  HAIR: '0x5B774f563C902FA7b203FB7029ed6eD4Ce274705',
};
const TOKEN_ABI = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];

async function main() {
  const { ethers } = hre;
  const [deployer] = await ethers.getSigners();
  const choice = process.env.REWARD_TOKEN || 'HEMI';
  const token = TOKENS[choice.toUpperCase()] ?? (ethers.isAddress(choice) ? choice : null);
  if (!token) throw new Error(`REWARD_TOKEN must be ${Object.keys(TOKENS).join(' or ')}, or a token address.`);
  const adminDelay = Number(process.env.REWARDS_ADMIN_DELAY_SECONDS ?? 86400);
  const symbol = await new ethers.Contract(token, TOKEN_ABI, deployer).symbol();

  console.log(`Deploying RewardDistributor for ${symbol} (${token}), admin ${deployer.address}, admin delay ${adminDelay}s...`);
  const contract = await (await ethers.getContractFactory('HairGamesV2RewardDistributor')).deploy(deployer.address, adminDelay, token);
  await contract.waitForDeployment();
  const address = await contract.getAddress();

  console.log(`HairGamesV2RewardDistributor (${symbol}) deployed to: ${address}`);
  console.log('\nNext:');
  console.log(`  client/.env     VITE_${symbol}_REWARDS_CONTRACT=${address}`);
  console.log(`  contract/.env   REWARDS_CONTRACT=${address}   (for npm run allocate)`);
  console.log(`  fund            send ${symbol} to ${address}`);
  console.log(`  allocate        put wallet,amount lines in contract/allocations.csv, then npm run allocate`);
  console.log(`  verify          npx hardhat verify --network hemi ${address} ${deployer.address} ${adminDelay} ${token}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
