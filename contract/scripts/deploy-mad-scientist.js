import hre from 'hardhat';
async function main() {
  const signer = process.env.SIGNER_ADDRESS;
  if (!signer || !hre.ethers.isAddress(signer)) {
    throw new Error('Set SIGNER_ADDRESS in contract/.env to the address of the backend SERVER_PRIVATE_KEY.');
  }
  const fee = hre.ethers.parseEther(process.env.MAD_SCIENTIST_SUBMISSION_FEE_ETH || '0.000006');

  console.log(`Deploying MadScientist (signer ${signer}, fee ${hre.ethers.formatEther(fee)} ETH)...`);
  const factory = await hre.ethers.getContractFactory('MadScientist');
  const contract = await factory.deploy(signer, fee);
  await contract.waitForDeployment();
  const address = await contract.getAddress();

  console.log(`MadScientist deployed to: ${address}`);
  console.log('\nNext:');
  console.log(`  backend        ECOSYSTEM_CONTRACTS.mad_scientist = "${address}" in backend/config/constants.js`);
  console.log(`  client/.env    VITE_MAD_SCIENTIST_CONTRACT=${address}`);
  // The fee goes to verify in wei, as the contract received it.
  console.log(`  verify         npx hardhat verify --network hemi ${address} ${signer} ${fee}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
