/**
 * BSC testnet (chain 97) scenario runner for AI4 Veiled Mandate.
 *
 * Runs real transactions against the vaults deployed by scripts/deploy.ts:
 *   setup  : mint USDCMock, wrap into cUSDCMock, create mandate, set encrypted limits,
 *            allowlist payees, fund the agent vault
 *   ALLOW  : agent pays Vendor A 40   (within every limit)
 *   BLOCK  : agent pays Vendor A 150  (over the encrypted per-payment cap of 100)
 *   HOLD   : agent pays Vendor B 30 + 30 + 30 (the third crosses the encrypted approval threshold of 60)
 *
 *   VEILED_NETWORK=bscTestnet npx hardhat run scripts/testnet-scenarios.ts
 *
 * Keys are never printed and must never be committed. Provide them with standard env vars:
 *   principal + deployer : DEPLOYER_PRIVATE_KEY (hex) or DEPLOYER_KEY_FILE (JSON {"privateKey": "0x..."} or raw hex, outside the repo)
 *   scripted agent       : AGENT_PRIVATE_KEY (hex) or AGENT_KEY_FILE (same formats; created with a fresh test key if missing).
 *                          If neither is set, a fresh ephemeral agent key is generated in memory for this run.
 * There is no machine-specific default key path.
 * The deployer tops up the agent with a little tBNB for gas.
 * Writes reports/bsc-testnet-deployment.json. Testnet only. Do not run without the owner's approval.
 */
import { network } from 'hardhat';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, formatEther, http, keccak256, parseEventLogs, toHex, zeroAddress,
  type Address, type Hex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBsc, sepolia as viemSepolia } from 'viem/chains';
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { bscTestnet, sepolia } from '@fhevm/sdk/chains';

const RPC = process.env.BSC_TESTNET_RPC_URL ?? 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
const SEPOLIA_RPC = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const DEPLOYER_KEY_FILE = process.env.DEPLOYER_KEY_FILE;
const AGENT_KEY_FILE = process.env.AGENT_KEY_FILE;
const EXPLORER = 'https://testnet.bscscan.com';
const UNIT = 1_000_000n; // 6 decimals
const u = (n: number) => BigInt(n) * UNIT;
const FAR = 4_102_444_800n;
const AGENT_GAS_TARGET = 20_000_000_000_000_000n; // 0.02 tBNB

const erc20Abi = [
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
] as const;
const wrapperAbi = [
  { type: 'function', name: 'wrap', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'setOperator', stateMutability: 'nonpayable', inputs: [{ name: 'operator', type: 'address' }, { name: 'until', type: 'uint48' }], outputs: [] },
] as const;

function normalizeKey(k: string, source: string): Hex {
  const t = k.trim();
  const hex = (t.startsWith('0x') ? t : '0x' + t) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error('Invalid private key from ' + source + ' (expected 32-byte hex)');
  return hex;
}

function loadKeyFile(path: string): Hex {
  const raw = readFileSync(path, 'utf8').trim();
  if (raw.startsWith('{')) {
    const j = JSON.parse(raw) as { privateKey?: string };
    if (!j.privateKey) throw new Error('No privateKey field in ' + path);
    return normalizeKey(j.privateKey, path);
  }
  return normalizeKey(raw, path);
}

function loadDeployerKey(): Hex {
  if (process.env.DEPLOYER_PRIVATE_KEY) return normalizeKey(process.env.DEPLOYER_PRIVATE_KEY, 'DEPLOYER_PRIVATE_KEY');
  if (DEPLOYER_KEY_FILE) return loadKeyFile(DEPLOYER_KEY_FILE);
  throw new Error('Set DEPLOYER_PRIVATE_KEY or DEPLOYER_KEY_FILE (key file outside the repo) before running the testnet scenarios.');
}

function loadAgentKey(): Hex {
  if (process.env.AGENT_PRIVATE_KEY) return normalizeKey(process.env.AGENT_PRIVATE_KEY, 'AGENT_PRIVATE_KEY');
  if (AGENT_KEY_FILE) {
    if (!existsSync(AGENT_KEY_FILE)) {
      const pk = generatePrivateKey();
      writeFileSync(AGENT_KEY_FILE, JSON.stringify({ purpose: 'BSC testnet (chain 97) only scripted agent for AI4 Veiled Mandate.', chainId: 97, address: privateKeyToAccount(pk).address, privateKey: pk }, null, 2) + '\n', { mode: 0o600 });
      chmodSync(AGENT_KEY_FILE, 0o600);
      console.log('Created a fresh testnet-only agent key file at AGENT_KEY_FILE');
    }
    return loadKeyFile(AGENT_KEY_FILE);
  }
  console.log('No AGENT_PRIVATE_KEY or AGENT_KEY_FILE set: using a fresh ephemeral agent key for this run (not saved).');
  return generatePrivateKey();
}

const principal = privateKeyToAccount(loadDeployerKey());
const agent = privateKeyToAccount(loadAgentKey());

const dep = JSON.parse(readFileSync('deployments/97.json', 'utf8')) as {
  chainId: number; usdcMock: Address; cUSDC: Address; veiledMandateVault: Address; plainMandateVault: Address;
  deployments?: Record<string, { address: string; txHash: string; blockNumber: string; gasUsed: string }>;
};
if (dep.chainId !== 97) throw new Error('deployments/97.json is not a chain 97 deployment');

// One chain-97 execution context: the Hardhat bscTestnet connection (reads + writes) and the viem public client share the same RPC.
const connection = await network.create('bscTestnet');
const pc = createPublicClient({ chain: viemBsc, transport: http(RPC) });
const principalWallet = createWalletClient({ account: principal, chain: viemBsc, transport: http(RPC) }) as any;
// `as any`: Hardhat's generated contract type drops read/write when explicit clients are passed (same as the original runner).
const vault = (await connection.viem.getContractAt('AI4VeiledMandateVault', dep.veiledMandateVault, {
  client: { public: pc as any, wallet: principalWallet },
})) as any;
const chainId = await pc.getChainId();
if (chainId !== 97) throw new Error('RPC is chain ' + chainId + ', expected 97');
const hardhatChainId = await (await connection.viem.getPublicClient()).getChainId();
if (hardhatChainId !== 97) throw new Error('Hardhat bscTestnet connection is chain ' + hardhatChainId + ', expected 97');

// ---- preflight: deployed bytecode and token wiring
for (const [label, addr] of [['veiledMandateVault', dep.veiledMandateVault], ['cUSDC', dep.cUSDC], ['usdcMock', dep.usdcMock]] as const) {
  const code = await pc.getCode({ address: addr });
  if (!code || code === '0x') throw new Error(label + ' at ' + addr + ' has no bytecode on chain 97');
}
const vaultToken = (await vault.read.token()) as Address;
if (vaultToken.toLowerCase() !== dep.cUSDC.toLowerCase()) {
  throw new Error('Vault token() is ' + vaultToken + ', expected cUSDC ' + dep.cUSDC);
}
console.log('Preflight OK: chain 97, vault bytecode present, vault.token() = ' + vaultToken);

const bal = await pc.getBalance({ address: principal.address });
console.log('Deployer/principal ' + principal.address + ' balance ' + formatEther(bal) + ' tBNB; agent ' + agent.address);
if (bal === 0n) throw new Error('Deployer has 0 tBNB. Fund it from a BSC testnet faucet first.');

setFhevmRuntimeConfig({});
await initFhevmRuntime();
const sep = createPublicClient({ chain: viemSepolia, transport: http(SEPOLIA_RPC) });
const fhe = createFhevmClient({ publicClient: pc as any, chain: bscTestnet, options: { keyVerification: { chain: sepolia, client: sep as any } } });

type OnChainReceipt = { verified: true; status: string; blockNumber: string; gasUsed: string; to: Address | null };
type Step = {
  step: string;
  scenario?: string;
  from: Address;
  to: Address | null;
  txHash: Hex;
  blockNumber: string;
  gasUsed: string;
  status: string;
  bscscan: string;
  /** Verified from the transaction receipt returned by the chain-97 RPC. */
  onChainReceipt: OnChainReceipt;
  /** Off-chain expectation only; NOT verified by this runner. */
  expectedOffChainOutcome?: { verdict: string; verified: false };
  /** Encrypted verdict / transferred amount are not decrypted here, so the confidential outcome is unverified. */
  verifiedConfidentialOutcome?: null;
  receipt?: Record<string, unknown>;
};
const steps: Step[] = [];

async function send(step: string, from: Address, hash: Hex): Promise<void> {
  const r = await pc.waitForTransactionReceipt({ hash });
  steps.push({
    step, from, to: r.to, txHash: hash, blockNumber: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), status: r.status, bscscan: EXPLORER + '/tx/' + hash,
    onChainReceipt: { verified: true, status: r.status, blockNumber: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), to: r.to },
  });
  console.log(step + ': ' + r.status + ' gas=' + r.gasUsed + ' ' + EXPLORER + '/tx/' + hash);
  if (r.status !== 'success') throw new Error(step + ' reverted');
}

async function enc(values: bigint[], user: Address, contract: Address) {
  const e = await fhe.encryptValues({ contractAddress: contract, userAddress: user, values: values.map((value) => ({ type: 'euint64', value })) });
  return { h: e.encryptedValues as unknown as Hex[], p: e.inputProof as Hex };
}

// ---- gas for the agent
const agentBal = await pc.getBalance({ address: agent.address });
if (agentBal < AGENT_GAS_TARGET / 2n) {
  await send('fund agent with tBNB for gas', principal.address,
    await principalWallet.sendTransaction({ to: agent.address, value: AGENT_GAS_TARGET - agentBal }));
}

// ---- confidential funds for the principal
await send('mint 10,000 USDCMock to principal', principal.address,
  await principalWallet.writeContract({ address: dep.usdcMock, abi: erc20Abi, functionName: 'mint', args: [principal.address, u(10_000)] }));
await send('approve cUSDCMock to pull 5,000 USDCMock', principal.address,
  await principalWallet.writeContract({ address: dep.usdcMock, abi: erc20Abi, functionName: 'approve', args: [dep.cUSDC, u(5_000)] }));
await send('wrap 5,000 USDCMock into cUSDCMock', principal.address,
  await principalWallet.writeContract({ address: dep.cUSDC, abi: wrapperAbi, functionName: 'wrap', args: [principal.address, u(5_000)] }));

// ---- mandate (unique .ai4 name per run)
const runTag = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const NAME = 'procurement-' + runTag + '.ai4';
const AGENT_ID = keccak256(toHex(NAME));
const vendorA = privateKeyToAccount(generatePrivateKey()).address; // receive-only payee
const vendorB = privateKeyToAccount(generatePrivateKey()).address;

await send('createMandate ' + NAME, principal.address,
  await vault.write.createMandate([NAME, agent.address, zeroAddress, FAR], { account: principal }));
let e = await enc([u(100), u(250), u(60)], principal.address, vault.address);
await send('setLimits (encrypted cap 100, daily 250, threshold 60)', principal.address,
  await vault.write.setLimits([AGENT_ID, e.h[0], e.h[1], e.h[2], e.p], { account: principal }));
for (const [label, v] of [['Vendor A', vendorA], ['Vendor B', vendorB]] as const) {
  await send('allowlist ' + label, principal.address, await vault.write.setPayeeAllowed([AGENT_ID, v, true], { account: principal }));
}
await send('cUSDCMock.setOperator(vault)', principal.address,
  await principalWallet.writeContract({ address: dep.cUSDC, abi: wrapperAbi, functionName: 'setOperator', args: [vault.address, Number(FAR)] }));
e = await enc([u(1000)], principal.address, vault.address);
await send('fundAgent (encrypted 1,000 cUSDC)', principal.address,
  await vault.write.fundAgent([AGENT_ID, e.h[0], e.p], { account: principal }));

// ---- payments
let nonce = BigInt(Date.now());
async function pay(scenario: string, expected: string, amount: bigint, payee: Address) {
  nonce += 1n;
  const x = await enc([amount], agent.address, vault.address);
  const block = await pc.getBlock();
  const req = {
    agentId: AGENT_ID, agent: agent.address, payee, amountHandle: x.h[0],
    requestId: keccak256(toHex(NAME + '-' + scenario + '-' + nonce)), nonce, expiry: block.timestamp + 3600n,
  };
  const sig = await agent.signTypedData({
    domain: { name: 'AI4 Veiled Mandate', version: '1', chainId: 97, verifyingContract: vault.address },
    types: { PaymentRequest: [
      { name: 'agentId', type: 'bytes32' }, { name: 'agent', type: 'address' }, { name: 'payee', type: 'address' },
      { name: 'amountHandle', type: 'bytes32' }, { name: 'requestId', type: 'bytes32' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint64' }] },
    primaryType: 'PaymentRequest', message: req,
  });
  const hash: Hex = await vault.write.pay([AGENT_ID, payee, x.h[0], x.p, req, sig], { account: agent });
  const r = await pc.waitForTransactionReceipt({ hash });
  const rc = await vault.read.getReceipt([req.requestId]);
  const ev = parseEventLogs({ abi: vault.abi, logs: r.logs, eventName: 'PaymentDecided' })[0] as any;
  const step = scenario + ': agent pays ' + Number(amount) / 1e6 + ' cUSDC';
  steps.push({
    step, scenario, from: agent.address, to: r.to,
    txHash: hash, blockNumber: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), status: r.status, bscscan: EXPLORER + '/tx/' + hash,
    onChainReceipt: { verified: true, status: r.status, blockNumber: r.blockNumber.toString(), gasUsed: r.gasUsed.toString(), to: r.to },
    expectedOffChainOutcome: { verdict: expected, verified: false },
    verifiedConfidentialOutcome: null,
    receipt: { requestId: req.requestId, transferredHandle: rc.transferredHandle, verdictHandle: rc.verdictHandle, requestDigest: rc.requestDigest, eventEmitted: Boolean(ev) },
  });
  console.log(step + ' [expected ' + expected + ']: ' + r.status + ' gas=' + r.gasUsed + ' ' + EXPLORER + '/tx/' + hash);
  if (r.status !== 'success') throw new Error(scenario + ' payment reverted');
}

await pay('ALLOW', 'ALLOW', u(40), vendorA);
await pay('BLOCK', 'BLOCK', u(150), vendorA);
await pay('HOLD-setup-1', 'ALLOW', u(30), vendorB);
await pay('HOLD-setup-2', 'ALLOW', u(30), vendorB);
await pay('HOLD', 'HOLD', u(30), vendorB);

const m = await vault.read.getMandate([AGENT_ID]);
const payments = steps.filter((s) => s.scenario);
const out = {
  network: 'BSC testnet (chain 97), real Zama FHEVM via https://relayer.testnet.zama.org',
  generatedAt: new Date().toISOString(),
  deployer: principal.address,
  agent: agent.address,
  payees: { vendorA, vendorB },
  mandate: { ai4Name: NAME, agentId: AGENT_ID },
  contracts: {
    usdcMock: dep.usdcMock,
    cUSDCMock: dep.cUSDC,
    veiledMandateVault: dep.veiledMandateVault,
    plainMandateVault: dep.plainMandateVault,
  },
  explorer: {
    veiledMandateVault: EXPLORER + '/address/' + dep.veiledMandateVault,
    plainMandateVault: EXPLORER + '/address/' + dep.plainMandateVault,
  },
  deploymentTransactions: dep.deployments ?? null,
  mandateStorageAsPublicObserverSeesIt: {
    perPaymentCapHandle: m.perPaymentCapHandle, dailyCapHandle: m.dailyCapHandle, approvalThresholdHandle: m.approvalThresholdHandle,
    spentTodayHandle: m.spentTodayHandle, balanceHandle: m.balanceHandle,
  },
  scenarioGasUsed: Object.fromEntries(payments.map((p) => [p.scenario!, p.gasUsed])),
  steps,
  evidence: {
    verifiedOnChain: 'Each step.onChainReceipt comes from the transaction receipt on BSC testnet (chain 97): inclusion, status, block and gas used.',
    notVerified: 'expectedOffChainOutcome is the verdict the scenario is designed to produce. ALLOW, HOLD and BLOCK all settle as successful transactions, so status "success" does not prove the verdict. The encrypted verdict and transferred amount were not decrypted by this runner (verifiedConfidentialOutcome = null); authorized decryption by the principal/agent is still required to verify outcomes.',
  },
  notes: [
    'Verdicts are stored encrypted on-chain; "expectedOffChainOutcome" is the outcome the scenario is designed to produce, not a verified result.',
    'The scripted agent is a test key; no language model is involved.',
  ],
};
mkdirSync('reports', { recursive: true });
writeFileSync('reports/bsc-testnet-deployment.json', JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
console.log('Wrote reports/bsc-testnet-deployment.json');
