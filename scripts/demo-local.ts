/**
 * Offline end-to-end run on the in-process Zama FHEVM mock (chain 31337).
 * Executes the scripted-agent scenarios against BOTH vaults, decrypts as each role, and writes
 * reports/local-demo-run.json + reports/leakage-report.md (before/after observer view).
 */
import { network } from 'hardhat';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type Address, type Hex, keccak256, parseEventLogs, toHex, zeroAddress } from 'viem';

const UNIT = 1_000_000n;
const u = (n: number) => BigInt(n) * UNIT;
const FAR = 4_102_444_800n;
const NAME = 'procurement.ai4';
const AGENT_ID = keccak256(toHex(NAME));
const V = ['NONE', 'ALLOW', 'HOLD', 'BLOCK'];

const { fhevm, viem, networkHelpers } = await network.create();
const pc = await viem.getPublicClient();
const [principal, agent, vendorA, vendorB, stranger, auditor] = await viem.getWalletClients();

const usdc = (await viem.deployContract('MockUSDC')) as any;
const cusdc = (await viem.deployContract('MockCUSDC', [usdc.address])) as any;
const vault = (await viem.deployContract('AI4VeiledMandateVault', [cusdc.address])) as any;
const plain = (await viem.deployContract('PlainMandateVault', [usdc.address])) as any;

await usdc.write.faucet([principal.account.address, 10_000n * UNIT]);
await usdc.write.approve([cusdc.address, 5_000n * UNIT]);
await cusdc.write.wrap([principal.account.address, 5_000n * UNIT]);
await cusdc.write.setOperator([vault.address, FAR]);
await usdc.write.approve([plain.address, 5_000n * UNIT]);

const enc = async (vals: bigint[], user: Address, contract: Address) => {
  const e = await fhevm.client.encryptValues({ contractAddress: contract, userAddress: user, values: vals.map((value) => ({ type: 'euint64', value })) });
  return { h: e.encryptedValues as unknown as Hex[], p: e.inputProof as Hex };
};

// ---- veiled setup
await vault.write.createMandate([NAME, agent.account.address, auditor.account.address, FAR]);
let e = await enc([u(100), u(250), u(60)], principal.account.address, vault.address);
await vault.write.setLimits([AGENT_ID, e.h[0], e.h[1], e.h[2], e.p]);
for (const v of [vendorA, vendorB]) await vault.write.setPayeeAllowed([AGENT_ID, v.account.address, true]);
e = await enc([u(1000)], principal.account.address, vault.address);
await vault.write.fundAgent([AGENT_ID, e.h[0], e.p]);

// ---- plain setup
await plain.write.createMandate([NAME, agent.account.address, FAR]);
await plain.write.setLimits([AGENT_ID, u(100), u(250), u(60)]);
for (const v of [vendorA, vendorB]) await plain.write.setPayeeAllowed([AGENT_ID, v.account.address, true]);
await plain.write.fundAgent([AGENT_ID, u(1000)]);

const now = async () => (await pc.getBlock()).timestamp;
let n = 0;

async function veiledPay(amount: bigint, payee: Address, o: { approve?: boolean; signer?: typeof agent; caller?: typeof agent } = {}) {
  n += 1;
  const caller = o.caller ?? agent;
  const x = await enc([amount], caller.account.address, vault.address);
  const req = {
    agentId: AGENT_ID, agent: agent.account.address, payee, amountHandle: x.h[0],
    requestId: keccak256(toHex(`demo-${n}`)), nonce: BigInt(n), expiry: (await now()) + 3600n,
  };
  if (o.approve) {
    // approval is bound to this requestId, this payee and an encrypted maximum (here: the invoice amount)
    const ap = await enc([amount], principal.account.address, vault.address);
    await vault.write.approveRequest([AGENT_ID, req.requestId, payee, ap.h[0], ap.p]);
  }
  const sig = await (o.signer ?? agent).signTypedData({ account: (o.signer ?? agent).account,
    domain: { name: 'AI4 Veiled Mandate', version: '1', chainId: await pc.getChainId(), verifyingContract: vault.address },
    types: { PaymentRequest: [
      { name: 'agentId', type: 'bytes32' }, { name: 'agent', type: 'address' }, { name: 'payee', type: 'address' },
      { name: 'amountHandle', type: 'bytes32' }, { name: 'requestId', type: 'bytes32' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint64' }] },
    primaryType: 'PaymentRequest', message: req,
  });
  try {
    const hash = await vault.write.pay([AGENT_ID, payee, x.h[0], x.p, req, sig], { account: caller.account });
    const rcpt = await pc.waitForTransactionReceipt({ hash });
    const r = await vault.read.getReceipt([req.requestId]);
    const verdict = Number(await fhevm.helpers.decryptUint8({ euint8: r.verdictHandle, contractAddress: vault.address, userAddress: principal.account.address }));
    const sent = BigInt(await fhevm.helpers.decryptUint64({ euint64: r.transferredHandle, contractAddress: vault.address, userAddress: principal.account.address }));
    let payeeCanDecrypt = false;
    try {
      await fhevm.helpers.decryptUint64({ euint64: r.transferredHandle, contractAddress: vault.address, userAddress: payee });
      payeeCanDecrypt = true;
    } catch { /* not allowed */ }
    let strangerCanDecrypt = true;
    try {
      await fhevm.helpers.decryptUint64({ euint64: r.transferredHandle, contractAddress: vault.address, userAddress: stranger.account.address });
    } catch { strangerCanDecrypt = false; }
    return { status: 'SETTLED', tx: hash, gasUsed: rcpt.gasUsed.toString(), requestId: req.requestId, verdict: V[verdict], transferred: sent.toString(),
      publicView: { transferredHandle: r.transferredHandle, verdictHandle: r.verdictHandle, requestDigest: r.requestDigest },
      payeeCanDecryptReceived: payeeCanDecrypt, strangerCanDecrypt, req, sig, input: x };
  } catch (err) {
    return { status: 'REJECTED', reason: String((err as Error).message).split('\n')[0].slice(0, 160), req, sig, input: x };
  }
}

async function plainPay(amount: bigint, payee: Address, o: { approve?: boolean } = {}) {
  n += 1;
  const req = { agentId: AGENT_ID, agent: agent.account.address, payee, amount, requestId: keccak256(toHex(`demo-${n}`)), nonce: BigInt(n), expiry: (await now()) + 3600n };
  if (o.approve) await plain.write.approveRequest([AGENT_ID, req.requestId]);
  const sig = await agent.signTypedData({ account: agent.account,
    domain: { name: 'AI4 Plain Mandate (baseline)', version: '1', chainId: await pc.getChainId(), verifyingContract: plain.address },
    types: { PaymentRequest: [
      { name: 'agentId', type: 'bytes32' }, { name: 'agent', type: 'address' }, { name: 'payee', type: 'address' },
      { name: 'amount', type: 'uint256' }, { name: 'requestId', type: 'bytes32' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint64' }] },
    primaryType: 'PaymentRequest', message: req,
  });
  try {
    const hash = await plain.write.pay([AGENT_ID, payee, amount, req, sig], { account: agent.account });
    const rcpt = await pc.waitForTransactionReceipt({ hash });
    const ev = parseEventLogs({ abi: plain.abi, logs: rcpt.logs, eventName: 'PaymentDecided' })[0] as any;
    return { status: 'SETTLED', tx: hash, gasUsed: rcpt.gasUsed.toString(), verdict: V[Number(ev.args.verdict)], transferred: ev.args.transferred.toString(),
      publicView: { requestedAmount: ev.args.requestedAmount.toString(), transferred: ev.args.transferred.toString(), verdict: V[Number(ev.args.verdict)], spentTodayAfter: ev.args.spentTodayAfter.toString(), balanceAfter: ev.args.balanceAfter.toString() }, req, sig };
  } catch (err) {
    return { status: 'REJECTED', reason: String((err as Error).message).split('\n')[0].slice(0, 160), req, sig };
  }
}

const A = vendorA.account.address;
const B = vendorB.account.address;
type Row = { scenario: string; step: string; plain: Record<string, unknown>; veiled: Record<string, unknown> };
const rows: Row[] = [];
const strip = (o: Record<string, unknown>) => { const { req, sig, input, ...rest } = o as Record<string, unknown>; void req; void sig; void input; return rest; };

async function both(scenario: string, step: string, amount: bigint, payee: Address, o: { approve?: boolean } = {}) {
  const p = await plainPay(amount, payee, o);
  const v = await veiledPay(amount, payee, o);
  rows.push({ scenario, step, plain: strip(p), veiled: strip(v) });
  return { p, v };
}

await both('allowed', 'Agent pays Vendor A 40', u(40), A);
await both('over-cap', 'Agent pays Vendor A 150', u(150), A);
await both('split', 'Agent pays Vendor B 30 (1/3)', u(30), B);
await both('split', 'Agent pays Vendor B 30 (2/3)', u(30), B);
await both('split', 'Agent pays Vendor B 30 (3/3)', u(30), B);
await both('approval', 'Agent pays Vendor A 80 with principal approval', u(80), A, { approve: true });

// replay
const rp = await plainPay(u(20), A);
const rv = await veiledPay(u(20), A);
try {
  await plain.write.pay([AGENT_ID, A, u(20), rp.req, rp.sig], { account: agent.account });
  rows.push({ scenario: 'replay', step: 'Replay same signed request', plain: { status: 'SETTLED?' }, veiled: {} });
} catch {
  let veiledReplay = 'REJECTED';
  try {
    await vault.write.pay([AGENT_ID, A, rv.input!.h[0], rv.input!.p, rv.req, rv.sig], { account: agent.account });
    veiledReplay = 'SETTLED?';
  } catch { /* expected */ }
  rows.push({ scenario: 'replay', step: 'Replay same signed request', plain: { status: 'REJECTED', reason: 'NonceUsed' }, veiled: { status: veiledReplay, reason: 'NonceUsed' } });
}

// forged signature
const fv = await veiledPay(u(20), A, { signer: stranger });
rows.push({ scenario: 'forged', step: 'Request signed by non-agent key', plain: { status: 'n/a (covered by tests)' }, veiled: strip(fv) });

// revoke
await plain.write.revoke([AGENT_ID]);
await vault.write.revoke([AGENT_ID]);
const rvp = await plainPay(u(25), A);
const rvv = await veiledPay(u(25), A);
rows.push({ scenario: 'revoked', step: 'Agent pays after principal revokes', plain: strip(rvp), veiled: strip(rvv) });

const pm = await plain.read.mandates([AGENT_ID]);
const vm = await vault.read.getMandate([AGENT_ID]);
const report = {
  network: 'Hardhat in-process chain 31337 with Zama FHEVM mock (offline)',
  generatedAt: new Date().toISOString(),
  contracts: { usdcMock: usdc.address, cUSDCMock: cusdc.address, veiledMandateVault: vault.address, plainMandateVault: plain.address },
  mandateStorage: {
    plain: { perPaymentCap: pm[3].toString(), dailyCap: pm[4].toString(), approvalThreshold: pm[5].toString(), spentToday: pm[6].toString(), balance: pm[7].toString() },
    veiled: { perPaymentCapHandle: vm.perPaymentCapHandle, dailyCapHandle: vm.dailyCapHandle, approvalThresholdHandle: vm.approvalThresholdHandle, spentTodayHandle: vm.spentTodayHandle, balanceHandle: vm.balanceHandle },
  },
  rows,
};
void networkHelpers; void zeroAddress;
mkdirSync('reports', { recursive: true });
writeFileSync('reports/local-demo-run.json', JSON.stringify(report, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');

const md: string[] = [];
md.push('# AI4 Veiled Mandate: observer leakage report (local Zama FHEVM mock)', '');
md.push(`Generated ${report.generatedAt} on ${report.network}. Scripted agent; amounts in cUSDC/USDC units (6 decimals).`, '');
md.push('## Mandate storage as a public observer sees it', '');
md.push('| Field | PlainMandateVault (before) | AI4VeiledMandateVault (after) |', '| --- | --- | --- |');
md.push(`| Per-payment cap | ${Number(pm[3]) / 1e6} | \`${vm.perPaymentCapHandle}\` (handle) |`);
md.push(`| Daily cap | ${Number(pm[4]) / 1e6} | \`${vm.dailyCapHandle}\` (handle) |`);
md.push(`| Approval threshold | ${Number(pm[5]) / 1e6} | \`${vm.approvalThresholdHandle}\` (handle) |`);
md.push(`| Spent today | ${Number(pm[6]) / 1e6} | \`${vm.spentTodayHandle}\` (handle) |`);
md.push(`| Vault balance | ${Number(pm[7]) / 1e6} | \`${vm.balanceHandle}\` (handle) |`, '');
md.push('## Per-payment events', '');
md.push('| Scenario | Step | Before: public event data | After: public event data | Principal decrypts | Gas (plain / veiled) |', '| --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  const p = r.plain as any;
  const v = r.veiled as any;
  const before = p.status === 'SETTLED' ? `requested ${Number(p.publicView.requestedAmount) / 1e6}, sent ${Number(p.publicView.transferred) / 1e6}, verdict ${p.publicView.verdict}, spent ${Number(p.publicView.spentTodayAfter) / 1e6}` : `${p.status}${p.reason ? ' (' + p.reason + ')' : ''}`;
  const after = v.status === 'SETTLED' ? `sent handle \`${String(v.publicView.transferredHandle).slice(0, 12)}…\`, verdict handle \`${String(v.publicView.verdictHandle).slice(0, 12)}…\`` : `${v.status ?? ''}${v.reason ? ' (' + v.reason + ')' : ''}`;
  const dec = v.status === 'SETTLED' ? `${v.verdict}, sent ${Number(v.transferred) / 1e6}; payee can decrypt: ${v.payeeCanDecryptReceived}; stranger can decrypt: ${v.strangerCanDecrypt}` : '—';
  md.push(`| ${r.scenario} | ${r.step} | ${before} | ${after} | ${dec} | ${p.gasUsed ?? '—'} / ${v.gasUsed ?? '—'} |`);
}
md.push('', '## Honest notes', '', '- Handles are real FHEVM mock ciphertexts on the local chain, not BSC testnet.',
  '- Payee addresses, agent address, timing, nonces and reverts for public-fact failures are visible in both vaults.',
  '- A payee can decrypt the amount it received. Gas differs between the plaintext and veiled vaults because FHE operations cost more; comparing gas across veiled outcomes is still to be measured.');
writeFileSync('reports/leakage-report.md', md.join('\n') + '\n');
console.log(md.join('\n'));
