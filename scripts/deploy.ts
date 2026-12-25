/**
 * Deploys AI4 Veiled Mandate + PlainMandateVault baseline.
 *   Local:       npx hardhat run scripts/deploy.ts
 *   BSC testnet: VEILED_NETWORK=bscTestnet DEPLOYER_PRIVATE_KEY=... npx hardhat run scripts/deploy.ts
 *                (the network comes from VEILED_NETWORK; `--network` is ignored by this script)
 * On BSC testnet the official cUSDCMock is used; locally, MockUSDC + MockCUSDC are deployed.
 * Nothing is deployed by the test suite. Do not run the testnet deploy without the owner's approval.
 */
import { network } from 'hardhat';
import { writeFileSync, mkdirSync } from 'node:fs';

const CUSDC_MOCK_BSC_TESTNET = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const USDC_MOCK_BSC_TESTNET = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc';

const networkName = process.env.HARDHAT_NETWORK ?? 'hardhatMainnet';
const connection = await network.create(process.env.VEILED_NETWORK ?? 'hardhatMainnet');
const { viem } = connection;
const publicClient = await viem.getPublicClient();
const chainId = await publicClient.getChainId();

type Hex = `0x${string}`;

const deployments: Record<string, { address: string; txHash: string; blockNumber: string; gasUsed: string }> = {};

async function deploy(name: string, args: readonly unknown[]) {
  const { contract, deploymentTransaction } = await viem.sendDeploymentTransaction(
    name as 'AI4VeiledMandateVault',
    args as never,
  );
  const receipt = await publicClient.waitForTransactionReceipt({ hash: deploymentTransaction.hash });
  if (receipt.status !== 'success') throw new Error(`Deployment of ${name} failed: ${deploymentTransaction.hash}`);
  deployments[name] = {
    address: contract.address,
    txHash: deploymentTransaction.hash,
    blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
  };
  return contract.address as Hex;
}

let cusdc: Hex;
let usdc: Hex;
if (chainId === 97) {
  cusdc = CUSDC_MOCK_BSC_TESTNET;
  usdc = USDC_MOCK_BSC_TESTNET;
} else {
  usdc = await deploy('MockUSDC', []);
  cusdc = await deploy('MockCUSDC', [usdc]);
}
const vault = await deploy('AI4VeiledMandateVault', [cusdc]);
const plain = await deploy('PlainMandateVault', [usdc]);

const [deployer] = await viem.getWalletClients();
const explorer = chainId === 97 ? 'https://testnet.bscscan.com' : null;

const out = {
  chainId,
  network: chainId === 97 ? 'bscTestnet' : `chain ${chainId}`,
  deployedAt: new Date().toISOString(),
  deployer: deployer?.account?.address ?? null,
  usdcMock: usdc,
  cUSDC: cusdc,
  veiledMandateVault: vault,
  plainMandateVault: plain,
  deployments,
  explorerLinks: explorer
    ? Object.fromEntries(
        Object.entries(deployments).map(([n, d]) => [n, { address: `${explorer}/address/${d.address}`, tx: `${explorer}/tx/${d.txHash}` }]),
      )
    : null,
};
console.log(out);
mkdirSync('deployments', { recursive: true });
writeFileSync(`deployments/${chainId}.json`, JSON.stringify(out, null, 2) + '\n');
