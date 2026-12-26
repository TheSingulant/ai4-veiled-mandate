import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

import { network } from 'hardhat';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  keccak256,
  parseEventLogs,
  toHex,
  zeroAddress,
} from 'viem';

const UNIT = 1_000_000n; // 6 decimals, like USDC
const u = (n: number) => BigInt(Math.round(n * 1_000_000));
const FAR_FUTURE = 4_102_444_800n; // 2100-01-01
const NAME = 'procurement.ai4';
const AGENT_ID = keccak256(toHex(NAME));

const connection = await network.create();
const { fhevm, viem, networkHelpers } = connection;
const publicClient = await viem.getPublicClient();

type Wallet = Awaited<ReturnType<typeof viem.getWalletClients>>[number];

const VEILED_REQ_TYPES = {
  PaymentRequest: [
    { name: 'agentId', type: 'bytes32' },
    { name: 'agent', type: 'address' },
    { name: 'payee', type: 'address' },
    { name: 'amountHandle', type: 'bytes32' },
    { name: 'requestId', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;

async function deployFixture() {
  const [principal, agent, vendor, vendor2, stranger, auditor] = await viem.getWalletClients();
  const usdc = (await viem.deployContract('MockUSDC')) as any;
  const cusdc = (await viem.deployContract('MockCUSDC', [usdc.address])) as any;
  const vault = (await viem.deployContract('AI4VeiledMandateVault', [cusdc.address])) as any;
  const plain = (await viem.deployContract('PlainMandateVault', [usdc.address])) as any;

  // principal gets 10,000 mock USDC and wraps 5,000 into confidential cUSDC
  await usdc.write.faucet([principal.account.address, 10_000n * UNIT]);
  await usdc.write.approve([cusdc.address, 5_000n * UNIT]);
  await cusdc.write.wrap([principal.account.address, 5_000n * UNIT]);
  // principal lets the vault pull cUSDC (ERC-7984 operator)
  await cusdc.write.setOperator([vault.address, FAR_FUTURE]);
  // plaintext baseline funding
  await usdc.write.approve([plain.address, 5_000n * UNIT]);

  return { principal, agent, vendor, vendor2, stranger, auditor, usdc, cusdc, vault, plain };
}

type Ctx = Awaited<ReturnType<typeof deployFixture>>;

async function encryptFor(ctx: Ctx, values: bigint[], user: Wallet, contract: Address = ctx.vault.address) {
  const enc = await fhevm.client.encryptValues({
    contractAddress: contract,
    userAddress: user.account.address,
    values: values.map((value) => ({ type: 'euint64', value })),
  });
  return { handles: enc.encryptedValues as unknown as Hex[], proof: enc.inputProof as Hex };
}

async function setupMandate(ctx: Ctx, opts: { auditor?: Address; fund?: bigint } = {}) {
  const { principal, agent, vendor, vendor2, vault } = ctx;
  await vault.write.createMandate([NAME, agent.account.address, opts.auditor ?? zeroAddress, FAR_FUTURE]);
  const lim = await encryptFor(ctx, [u(100), u(250), u(60)], principal);
  await vault.write.setLimits([AGENT_ID, lim.handles[0], lim.handles[1], lim.handles[2], lim.proof]);
  await vault.write.setPayeeAllowed([AGENT_ID, vendor.account.address, true]);
  await vault.write.setPayeeAllowed([AGENT_ID, vendor2.account.address, true]);
  const f = await encryptFor(ctx, [opts.fund ?? u(1000)], principal);
  await vault.write.fundAgent([AGENT_ID, f.handles[0], f.proof]);
}

async function latestTs() {
  const b = await publicClient.getBlock();
  return b.timestamp;
}

type Req = {
  agentId: Hex;
  agent: Address;
  payee: Address;
  amountHandle: Hex;
  requestId: Hex;
  nonce: bigint;
  expiry: bigint;
};

let counter = 0;
async function buildRequest(
  ctx: Ctx,
  amount: bigint,
  opts: { payee?: Address; nonce?: bigint; signer?: Wallet; expiry?: bigint; requestId?: Hex; submitter?: Wallet } = {},
) {
  counter += 1;
  const payee = opts.payee ?? ctx.vendor.account.address;
  const submitter = opts.submitter ?? ctx.agent;
  const enc = await encryptFor(ctx, [amount], submitter);
  const req: Req = {
    agentId: AGENT_ID,
    agent: ctx.agent.account.address,
    payee,
    amountHandle: enc.handles[0],
    requestId: opts.requestId ?? keccak256(toHex(`veiled-req-${counter}`)),
    nonce: opts.nonce ?? BigInt(counter),
    expiry: opts.expiry ?? (await latestTs()) + 3600n,
  };
  const signer = opts.signer ?? ctx.agent;
  const sig = await signer.signTypedData({ account: signer.account,
    domain: { name: 'AI4 Veiled Mandate', version: '1', chainId: await publicClient.getChainId(), verifyingContract: ctx.vault.address },
    types: VEILED_REQ_TYPES,
    primaryType: 'PaymentRequest',
    message: req,
  });
  return { req, sig, enc, payee };
}

async function pay(ctx: Ctx, amount: bigint, opts: Parameters<typeof buildRequest>[2] = {}) {
  const built = await buildRequest(ctx, amount, opts);
  const submitter = opts.submitter ?? ctx.agent;
  const hash = await ctx.vault.write.pay(
    [AGENT_ID, built.payee, built.enc.handles[0], built.enc.proof, built.req, built.sig],
    { account: submitter.account },
  );
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return { ...built, hash, receipt };
}

async function outcome(ctx: Ctx, requestId: Hex, who: Wallet = ctx.principal) {
  const r = await ctx.vault.read.getReceipt([requestId]);
  const transferred = await fhevm.helpers.decryptUint64({
    euint64: r.transferredHandle,
    contractAddress: ctx.vault.address,
    userAddress: who.account.address,
  });
  const verdict = await fhevm.helpers.decryptUint8({
    euint8: r.verdictHandle,
    contractAddress: ctx.vault.address,
    userAddress: who.account.address,
  });
  return { transferred: BigInt(transferred), verdict: Number(verdict), r };
}

/// Principal approves requestId, bound to one payee and an encrypted maximum amount.
async function approve(ctx: Ctx, requestId: Hex, payee: Address, maxAmount: bigint) {
  const e = await encryptFor(ctx, [maxAmount], ctx.principal);
  await ctx.vault.write.approveRequest([AGENT_ID, requestId, payee, e.handles[0], e.proof]);
}

/// Five principal-approved 50 payments alternating vendors = 250 = the daily cap.
async function fillDailyCap(ctx: Ctx) {
  const seq = [ctx.vendor, ctx.vendor2, ctx.vendor, ctx.vendor2, ctx.vendor];
  for (const payee of seq) {
    const requestId = keccak256(toHex(`fill-${counter + 1}`));
    await approve(ctx, requestId, payee.account.address, u(50));
    const p = await pay(ctx, u(50), { payee: payee.account.address, requestId });
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, ALLOW);
  }
}

async function mandateState(ctx: Ctx, who: Wallet = ctx.principal) {
  const m = await ctx.vault.read.getMandate([AGENT_ID]);
  const d = (h: Hex) =>
    fhevm.helpers
      .decryptUint64({ euint64: h, contractAddress: ctx.vault.address, userAddress: who.account.address })
      .then(BigInt);
  return {
    perPaymentCap: await d(m.perPaymentCapHandle),
    dailyCap: await d(m.dailyCapHandle),
    approvalThreshold: await d(m.approvalThresholdHandle),
    spentToday: await d(m.spentTodayHandle),
    balance: await d(m.balanceHandle),
    m,
  };
}

async function tokenBalance(ctx: Ctx, who: Address, viewer: Wallet) {
  const h = await ctx.cusdc.read.confidentialBalanceOf([who]);
  if (h === '0x' + '00'.repeat(32)) return 0n;
  return BigInt(
    await fhevm.helpers.decryptUint64({ euint64: h, contractAddress: ctx.cusdc.address, userAddress: viewer.account.address }),
  );
}

const ALLOW = 1;
const HOLD = 2;
const BLOCK = 3;

void describe('AI4VeiledMandateVault: encrypted mandate setup', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx, { auditor: ctx.auditor.account.address });
  });

  void it('binds the .ai4 name to an agentId and stores only ciphertext handles for the limits', async () => {
    assert.equal(await ctx.vault.read.agentIdFor([NAME]), AGENT_ID);
    const m = await ctx.vault.read.getMandate([AGENT_ID]);
    assert.equal(m.principal.toLowerCase(), ctx.principal.account.address.toLowerCase());
    assert.equal(m.agent.toLowerCase(), ctx.agent.account.address.toLowerCase());
    assert.equal(m.ai4Name, NAME);
    for (const h of [m.perPaymentCapHandle, m.dailyCapHandle, m.approvalThresholdHandle, m.balanceHandle]) {
      assert.match(h, /^0x[0-9a-f]{64}$/);
      assert.notEqual(h, '0x' + '00'.repeat(32));
    }
    const s = await mandateState(ctx);
    assert.equal(s.perPaymentCap, u(100));
    assert.equal(s.dailyCap, u(250));
    assert.equal(s.approvalThreshold, u(60));
    assert.equal(s.balance, u(1000));
  });

  void it('lets the optional auditor decrypt the limits, but not a stranger or the agent', async () => {
    const s = await mandateState(ctx, ctx.auditor);
    assert.equal(s.dailyCap, u(250));
    await assert.rejects(mandateState(ctx, ctx.stranger));
    await assert.rejects(mandateState(ctx, ctx.agent));
  });

  void it('emits MandateUpdated with handles, never cleartext limits', async () => {
    const logs = await publicClient.getContractEvents({ address: ctx.vault.address, abi: ctx.vault.abi, eventName: 'MandateUpdated', fromBlock: 0n }) as any[];
    assert.equal(logs.length, 1);
    const data = logs[0].data.toLowerCase();
    for (const clear of [u(100), u(250), u(60)]) {
      assert.ok(!data.includes(clear.toString(16).padStart(64, '0')), 'clear limit leaked in event data');
    }
  });

  void it('rejects names that are not .ai4 and duplicate mandates', async () => {
    await assert.rejects(ctx.vault.write.createMandate(['wallet.eth', ctx.agent.account.address, zeroAddress, FAR_FUTURE]));
    await assert.rejects(ctx.vault.write.createMandate([NAME, ctx.agent.account.address, zeroAddress, FAR_FUTURE]));
  });

  void it('only the principal can change limits, fund, revoke or approve', async () => {
    const lim = await encryptFor(ctx, [u(1), u(1), u(1)], ctx.stranger);
    const asStranger = { account: ctx.stranger.account };
    await assert.rejects(ctx.vault.write.setLimits([AGENT_ID, lim.handles[0], lim.handles[1], lim.handles[2], lim.proof], asStranger));
    await assert.rejects(ctx.vault.write.fundAgent([AGENT_ID, lim.handles[0], lim.proof], asStranger));
    await assert.rejects(ctx.vault.write.revoke([AGENT_ID], asStranger));
    await assert.rejects(
      ctx.vault.write.approveRequest([AGENT_ID, keccak256(toHex('x')), ctx.vendor.account.address, lim.handles[0], lim.proof], asStranger),
    );
    await assert.rejects(ctx.vault.write.setPayeeAllowed([AGENT_ID, ctx.stranger.account.address, true], asStranger));
  });
});

void describe('AI4VeiledMandateVault: encrypted enforcement and verdicts', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx);
  });

  void it('ALLOW: pays an allowlisted vendor within the encrypted caps', async () => {
    const p = await pay(ctx, u(40));
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, ALLOW);
    assert.equal(o.transferred, u(40));
    assert.equal(await tokenBalance(ctx, ctx.vendor.account.address, ctx.vendor), u(40));
    const s = await mandateState(ctx);
    assert.equal(s.spentToday, u(40));
    assert.equal(s.balance, u(960));
  });

  void it('BLOCK: over the per-payment cap settles as encrypted zero without reverting', async () => {
    const p = await pay(ctx, u(150));
    assert.equal(p.receipt.status, 'success');
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, BLOCK);
    assert.equal(o.transferred, 0n);
    assert.equal(await tokenBalance(ctx, ctx.vendor.account.address, ctx.vendor), 0n);
    const s = await mandateState(ctx);
    assert.equal(s.spentToday, 0n);
    assert.equal(s.balance, u(1000));
  });

  void it('HOLD: a payment above the encrypted per-payee approval threshold is held (encrypted zero)', async () => {
    const p = await pay(ctx, u(80)); // <= cap 100, but > threshold 60
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, HOLD);
    assert.equal(o.transferred, 0n);
  });

  void it('HOLD: split payments (structuring) to one vendor trip the encrypted cumulative threshold', async () => {
    const a = await pay(ctx, u(30));
    const b = await pay(ctx, u(30));
    const c = await pay(ctx, u(30)); // 30 + 30 + 30 = 90 > 60
    assert.equal((await outcome(ctx, a.req.requestId)).verdict, ALLOW);
    assert.equal((await outcome(ctx, b.req.requestId)).verdict, ALLOW);
    const oc = await outcome(ctx, c.req.requestId);
    assert.equal(oc.verdict, HOLD);
    assert.equal(oc.transferred, 0n);
    assert.equal(await tokenBalance(ctx, ctx.vendor.account.address, ctx.vendor), u(60));
  });

  void it('split detection is per payee: the same amount to a different vendor is allowed', async () => {
    await pay(ctx, u(30));
    await pay(ctx, u(30));
    const other = await pay(ctx, u(30), { payee: ctx.vendor2.account.address });
    assert.equal((await outcome(ctx, other.req.requestId)).verdict, ALLOW);
  });

  void it('principal approval override lets a held-class request through', async () => {
    const requestId = keccak256(toHex('approved-large-invoice'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(80));
    const p = await pay(ctx, u(80), { requestId });
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, ALLOW);
    assert.equal(o.transferred, u(80));
  });

  void it('approval override does not bypass the per-payment cap', async () => {
    const requestId = keccak256(toHex('approved-over-cap'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(150));
    const p = await pay(ctx, u(150), { requestId });
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, BLOCK);
  });

  void it('BLOCK: daily cap exceeded across vendors settles as encrypted zero', async () => {
    await fillDailyCap(ctx);
    const s = await mandateState(ctx);
    assert.equal(s.spentToday, u(250));
    const over = await pay(ctx, u(10), { payee: ctx.vendor2.account.address });
    const o = await outcome(ctx, over.req.requestId);
    assert.equal(o.verdict, BLOCK);
    assert.equal(o.transferred, 0n);
  });

  void it('BLOCK: insufficient vault balance', async () => {
    const ctx2 = ctx;
    // drain via principal withdraw, then attempt a payment
    const w = await encryptFor(ctx2, [u(990)], ctx2.principal);
    await ctx2.vault.write.withdraw([AGENT_ID, ctx2.principal.account.address, w.handles[0], w.proof]);
    assert.equal((await mandateState(ctx2)).balance, u(10));
    const p = await pay(ctx2, u(40));
    const o = await outcome(ctx2, p.req.requestId);
    assert.equal(o.verdict, BLOCK);
    assert.equal(o.transferred, 0n);
  });

  void it('BLOCK: zero-amount request', async () => {
    const p = await pay(ctx, 0n);
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, BLOCK);
  });

  void it('daily window resets on the next UTC day', async () => {
    await fillDailyCap(ctx);
    assert.equal((await mandateState(ctx)).spentToday, u(250));
    await networkHelpers.time.increase(2 * 24 * 60 * 60);
    const p = await pay(ctx, u(50), { payee: ctx.vendor2.account.address });
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, ALLOW);
    assert.equal((await mandateState(ctx)).spentToday, u(50));
  });
});

void describe('AI4VeiledMandateVault: adversarial attacks are blocked', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx);
  });

  void it('replay: resubmitting the same signed request reverts (nonce used)', async () => {
    const p = await pay(ctx, u(20));
    await assert.rejects(
      ctx.vault.write.pay([AGENT_ID, p.payee, p.enc.handles[0], p.enc.proof, p.req, p.sig], { account: ctx.agent.account }),
    );
    assert.equal(await tokenBalance(ctx, ctx.vendor.account.address, ctx.vendor), u(20));
  });

  void it('replay with a fresh requestId but reused nonce reverts', async () => {
    const p = await pay(ctx, u(20), { nonce: 777n });
    await assert.rejects(pay(ctx, u(20), { nonce: 777n, requestId: keccak256(toHex('fresh')) }));
    assert.equal(p.req.nonce, 777n);
  });

  void it('wrong caller: a stranger cannot submit a payment, even with a valid agent signature', async () => {
    const built = await buildRequest(ctx, u(20), { payee: ctx.stranger.account.address });
    await assert.rejects(
      ctx.vault.write.pay([AGENT_ID, built.payee, built.enc.handles[0], built.enc.proof, built.req, built.sig], {
        account: ctx.stranger.account,
      }),
    );
  });

  void it('forged signature: request signed by a non-agent key reverts', async () => {
    await assert.rejects(pay(ctx, u(20), { signer: ctx.stranger }));
  });

  void it('tampered payee: redirecting a signed request to another address reverts', async () => {
    const built = await buildRequest(ctx, u(20));
    const tampered = { ...built.req, payee: ctx.vendor2.account.address };
    await assert.rejects(
      ctx.vault.write.pay([AGENT_ID, ctx.vendor2.account.address, built.enc.handles[0], built.enc.proof, tampered, built.sig], {
        account: ctx.agent.account,
      }),
    );
  });

  void it('amount substitution: swapping the encrypted amount after signing reverts', async () => {
    const built = await buildRequest(ctx, u(20));
    const other = await encryptFor(ctx, [u(95)], ctx.agent);
    await assert.rejects(
      ctx.vault.write.pay([AGENT_ID, built.payee, other.handles[0], other.proof, built.req, built.sig], {
        account: ctx.agent.account,
      }),
    );
  });

  void it('payee not on the allowlist reverts', async () => {
    await assert.rejects(pay(ctx, u(20), { payee: ctx.stranger.account.address }));
  });

  void it('expired request reverts', async () => {
    await assert.rejects(pay(ctx, u(20), { expiry: (await latestTs()) - 10n }));
  });

  void it('revoked mandate fails closed', async () => {
    await ctx.vault.write.revoke([AGENT_ID]);
    await assert.rejects(pay(ctx, u(20)));
    await ctx.vault.write.restore([AGENT_ID]);
    const p = await pay(ctx, u(20));
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, ALLOW);
  });

  void it('expired mandate fails closed', async () => {
    await ctx.vault.write.setExpiry([AGENT_ID, (await latestTs()) - 1n]);
    await assert.rejects(pay(ctx, u(20)));
  });

  void it('requestId reuse across nonces reverts', async () => {
    const rid = keccak256(toHex('dup-id'));
    await pay(ctx, u(10), { requestId: rid });
    await assert.rejects(pay(ctx, u(10), { requestId: rid }));
  });
});

void describe('AI4VeiledMandateVault: selective disclosure, receipts and leakage', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx, { auditor: ctx.auditor.account.address });
  });

  void it('payee can decrypt its received amount but not the mandate, spend, or verdict', async () => {
    const p = await pay(ctx, u(40));
    const r = await ctx.vault.read.getReceipt([p.req.requestId]);
    const got = await fhevm.helpers.decryptUint64({
      euint64: r.transferredHandle,
      contractAddress: ctx.vault.address,
      userAddress: ctx.vendor.account.address,
    });
    assert.equal(BigInt(got), u(40));
    await assert.rejects(mandateState(ctx, ctx.vendor));
    await assert.rejects(
      fhevm.helpers.decryptUint8({ euint8: r.verdictHandle, contractAddress: ctx.vault.address, userAddress: ctx.vendor.account.address }),
    );
  });

  void it('an unrelated wallet cannot decrypt the transferred amount', async () => {
    const p = await pay(ctx, u(40));
    const r = await ctx.vault.read.getReceipt([p.req.requestId]);
    await assert.rejects(
      fhevm.helpers.decryptUint64({ euint64: r.transferredHandle, contractAddress: ctx.vault.address, userAddress: ctx.stranger.account.address }),
    );
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: r.transferredHandle,
        contractAddress: ctx.vault.address,
        userAddress: ctx.vendor2.account.address,
      }),
    );
  });

  void it('agent learns its own outcome (transferred + verdict) but not caps or remaining budget', async () => {
    const p = await pay(ctx, u(150));
    const o = await outcome(ctx, p.req.requestId, ctx.agent);
    assert.equal(o.verdict, BLOCK);
    await assert.rejects(mandateState(ctx, ctx.agent));
  });

  void it('receipt commits to the agent-signed request digest', async () => {
    const p = await pay(ctx, u(40));
    const r = await ctx.vault.read.getReceipt([p.req.requestId]);
    const digest = await ctx.vault.read.hashPaymentRequest([p.req]);
    assert.equal(r.requestDigest, digest);
    assert.equal(r.payee.toLowerCase(), ctx.vendor.account.address.toLowerCase());
    const ids = await ctx.vault.read.requestIds([AGENT_ID]);
    assert.deepEqual([...ids], [p.req.requestId]);
  });

  void it('PaymentDecided logs carry handles only: no amount, verdict or limit is recoverable from calldata/logs', async () => {
    const p = await pay(ctx, u(40));
    const tx = await publicClient.getTransaction({ hash: p.hash });
    const logs = parseEventLogs({ abi: ctx.vault.abi, logs: p.receipt.logs, eventName: 'PaymentDecided' });
    assert.equal(logs.length, 1);
    // Every public 32-byte word of calldata and logs, split on ABI word boundaries (plus event topics).
    const calldataWords = (tx.input.slice(10).match(/.{64}/g) ?? []).map((w) => w.toLowerCase());
    const logWords = (p.receipt.logs as any[]).flatMap((l: any) => [...(l.data.slice(2).match(/.{64}/g) ?? []), ...l.topics.map((t) => t.slice(2))]).map((w) => w.toLowerCase());
    const words = new Set([...calldataWords, ...logWords]);
    for (const clear of [u(40), u(100), u(250), u(60), 960n * UNIT, 1000n * UNIT]) {
      assert.ok(!words.has(clear.toString(16).padStart(64, '0')), `clear value ${clear} found in public tx data`);
    }
    // nonce is public by design; the request expiry is public too. Neither reveals an amount.
    // encrypted input handle is present instead
    assert.ok(tx.input.toLowerCase().includes(p.enc.handles[0].slice(2).toLowerCase()));
  });

  void it('blocked and allowed payments produce the same event shape (no verdict in the clear)', async () => {
    const ok = await pay(ctx, u(40));
    const bad = await pay(ctx, u(150));
    const pick = (r: typeof ok.receipt) =>
      parseEventLogs({ abi: ctx.vault.abi, logs: r.logs, eventName: 'PaymentDecided' })[0] as any;
    const a = pick(ok.receipt);
    const b = pick(bad.receipt);
    assert.deepEqual(Object.keys(a.args).sort(), Object.keys(b.args).sort());
    assert.equal(a.args.transferredHandle.length, b.args.transferredHandle.length);
    assert.equal(ok.receipt.logs.length >= 1, true);
  });
});

// ------------------------------------------------------------------ plaintext baseline

const PLAIN_REQ_TYPES = {
  PaymentRequest: [
    { name: 'agentId', type: 'bytes32' },
    { name: 'agent', type: 'address' },
    { name: 'payee', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'requestId', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;

let plainCounter = 0;
async function plainPay(ctx: Ctx, amount: bigint, payee?: Address) {
  plainCounter += 1;
  const to = payee ?? ctx.vendor.account.address;
  const req = {
    agentId: AGENT_ID,
    agent: ctx.agent.account.address,
    payee: to,
    amount,
    requestId: keccak256(toHex(`plain-req-${plainCounter}`)),
    nonce: BigInt(plainCounter),
    expiry: (await latestTs()) + 3600n,
  };
  const sig = await ctx.agent.signTypedData({ account: ctx.agent.account,
    domain: {
      name: 'AI4 Plain Mandate (baseline)',
      version: '1',
      chainId: await publicClient.getChainId(),
      verifyingContract: ctx.plain.address,
    },
    types: PLAIN_REQ_TYPES,
    primaryType: 'PaymentRequest',
    message: req,
  });
  const hash = await ctx.plain.write.pay([AGENT_ID, to, amount, req, sig], { account: ctx.agent.account });
  return { req, sig, hash, receipt: await publicClient.waitForTransactionReceipt({ hash }) };
}

async function setupPlain(ctx: Ctx) {
  await ctx.plain.write.createMandate([NAME, ctx.agent.account.address, FAR_FUTURE]);
  await ctx.plain.write.setLimits([AGENT_ID, u(100), u(250), u(60)]);
  await ctx.plain.write.setPayeeAllowed([AGENT_ID, ctx.vendor.account.address, true]);
  await ctx.plain.write.setPayeeAllowed([AGENT_ID, ctx.vendor2.account.address, true]);
  await ctx.plain.write.fundAgent([AGENT_ID, u(1000)]);
}

void describe('AI4VeiledMandateVault: principal approval is bound to payee and encrypted maximum', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx, { auditor: ctx.auditor.account.address });
  });

  void it('HOLD is final: the held requestId is consumed, and a NEW approved requestId settles the invoice', async () => {
    const held = await pay(ctx, u(80));
    assert.equal((await outcome(ctx, held.req.requestId)).verdict, HOLD);
    // approving the consumed requestId cannot replay it
    await approve(ctx, held.req.requestId, ctx.vendor.account.address, u(80));
    await assert.rejects(pay(ctx, u(80), { requestId: held.req.requestId }));
    // the agent submits a new request (fresh nonce + fresh requestId) that the principal approved
    const replacementId = keccak256(toHex('replacement-for-held-invoice'));
    await approve(ctx, replacementId, ctx.vendor.account.address, u(80));
    const retry = await pay(ctx, u(80), { requestId: replacementId });
    const o = await outcome(ctx, retry.req.requestId);
    assert.equal(o.verdict, ALLOW);
    assert.equal(o.transferred, u(80));
  });

  void it('an approval for Vendor A cannot be used to pay Vendor B', async () => {
    const requestId = keccak256(toHex('bound-to-vendor-a'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(80));
    const p = await pay(ctx, u(80), { payee: ctx.vendor2.account.address, requestId });
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, HOLD);
    assert.equal(o.transferred, 0n);
    assert.equal(await tokenBalance(ctx, ctx.vendor2.account.address, ctx.vendor2), 0n);
  });

  void it('an approval cannot be used to pay more than the approved encrypted maximum', async () => {
    const requestId = keccak256(toHex('bound-max-70'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(70));
    const p = await pay(ctx, u(90), { requestId }); // same vendor, above the approved max, above the 60 threshold
    const o = await outcome(ctx, p.req.requestId);
    assert.equal(o.verdict, HOLD);
    assert.equal(o.transferred, 0n);
  });

  void it('an approval applies at exactly the approved maximum, and for a lower amount', async () => {
    const exact = keccak256(toHex('bound-exact'));
    await approve(ctx, exact, ctx.vendor.account.address, u(80));
    const p1 = await pay(ctx, u(80), { requestId: exact });
    assert.equal((await outcome(ctx, p1.req.requestId)).verdict, ALLOW);
    const lower = keccak256(toHex('bound-lower'));
    await approve(ctx, lower, ctx.vendor2.account.address, u(95));
    const p2 = await pay(ctx, u(75), { payee: ctx.vendor2.account.address, requestId: lower });
    assert.equal((await outcome(ctx, p2.req.requestId)).verdict, ALLOW);
  });

  void it('a mismatched approval does not block a payment that is within the threshold anyway', async () => {
    const requestId = keccak256(toHex('bound-mismatch-small'));
    await approve(ctx, requestId, ctx.vendor2.account.address, u(50));
    const p = await pay(ctx, u(40), { requestId }); // Vendor A, 40 <= threshold 60
    assert.equal((await outcome(ctx, p.req.requestId)).verdict, ALLOW);
  });

  void it('the approved maximum stays encrypted: principal and auditor decrypt it, agent, payee and stranger cannot', async () => {
    const requestId = keccak256(toHex('bound-acl'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(80));
    const [payee, maxHandle, granted] = await ctx.vault.read.getApproval([AGENT_ID, requestId]);
    assert.equal(payee.toLowerCase(), ctx.vendor.account.address.toLowerCase());
    assert.equal(granted, true);
    const d = (who: Wallet) =>
      fhevm.helpers.decryptUint64({ euint64: maxHandle, contractAddress: ctx.vault.address, userAddress: who.account.address });
    assert.equal(BigInt(await d(ctx.principal)), u(80));
    assert.equal(BigInt(await d(ctx.auditor)), u(80));
    for (const who of [ctx.agent, ctx.vendor, ctx.vendor2, ctx.stranger]) await assert.rejects(d(who));
    assert.equal(await ctx.vault.read.approvalGranted([AGENT_ID, requestId]), true);
  });

  void it('RequestApproved logs the payee and the max-amount handle, never the cleartext maximum', async () => {
    const requestId = keccak256(toHex('bound-event'));
    await approve(ctx, requestId, ctx.vendor.account.address, u(80));
    const logs = (await publicClient.getContractEvents({
      address: ctx.vault.address, abi: ctx.vault.abi, eventName: 'RequestApproved', fromBlock: 0n,
    })) as any[];
    assert.equal(logs.length, 1);
    assert.equal(logs[0].args.payee.toLowerCase(), ctx.vendor.account.address.toLowerCase());
    assert.ok(!logs[0].data.toLowerCase().includes(u(80).toString(16).padStart(64, '0')), 'clear max leaked');
  });

  void it('only the principal can approve, and the zero payee is rejected', async () => {
    const e = await encryptFor(ctx, [u(80)], ctx.agent);
    await assert.rejects(
      ctx.vault.write.approveRequest([AGENT_ID, keccak256(toHex('agent-approve')), ctx.vendor.account.address, e.handles[0], e.proof], {
        account: ctx.agent.account,
      }),
    );
    const pe = await encryptFor(ctx, [u(80)], ctx.principal);
    await assert.rejects(
      ctx.vault.write.approveRequest([AGENT_ID, keccak256(toHex('zero-payee')), zeroAddress, pe.handles[0], pe.proof]),
    );
  });
});

void describe('AI4VeiledMandateVault: per-field ACL matrix', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx, { auditor: ctx.auditor.account.address });
  });

  const can64 = async (ctx: Ctx, h: Hex, who: Wallet) => {
    try {
      await fhevm.helpers.decryptUint64({ euint64: h, contractAddress: ctx.vault.address, userAddress: who.account.address });
      return true;
    } catch {
      return false;
    }
  };
  const can8 = async (ctx: Ctx, h: Hex, who: Wallet) => {
    try {
      await fhevm.helpers.decryptUint8({ euint8: h, contractAddress: ctx.vault.address, userAddress: who.account.address });
      return true;
    } catch {
      return false;
    }
  };

  for (const [label, amount] of [['ALLOW', 40], ['HOLD', 80], ['BLOCK', 150]] as const) {
    void it(`${label}: every encrypted field grants exactly the documented roles`, async () => {
      const p = await pay(ctx, u(amount));
      const m = await ctx.vault.read.getMandate([AGENT_ID]);
      const r = await ctx.vault.read.getReceipt([p.req.requestId]);
      const payeeSpent = (await ctx.vault.read.payeeSpentTodayHandle([AGENT_ID, ctx.vendor.account.address])) as Hex;
      const roles: [string, Wallet][] = [
        ['principal', ctx.principal],
        ['agent', ctx.agent],
        ['recipient', ctx.vendor],
        ['otherVendor', ctx.vendor2],
        ['auditor', ctx.auditor],
        ['stranger', ctx.stranger],
      ];
      // sanity: handles exist, so a denial is an ACL denial and not an empty handle
      for (const h of [m.perPaymentCapHandle, m.dailyCapHandle, m.approvalThresholdHandle, m.balanceHandle, m.spentTodayHandle, payeeSpent, r.transferredHandle, r.verdictHandle]) {
        assert.notEqual(h, '0x' + '00'.repeat(32));
      }
      const principalAuditor = { principal: true, agent: false, recipient: false, otherVendor: false, auditor: true, stranger: false };
      const fields: [string, Hex, Record<string, boolean>, boolean][] = [
        ['perPaymentCap', m.perPaymentCapHandle, principalAuditor, false],
        ['dailyCap', m.dailyCapHandle, principalAuditor, false],
        ['approvalThreshold', m.approvalThresholdHandle, principalAuditor, false],
        ['balance', m.balanceHandle, principalAuditor, false],
        ['spentToday', m.spentTodayHandle, principalAuditor, false],
        // observed on the local mock: the recipient can also decrypt its OWN per-payee cumulative total
        // (it already learns each amount it received); other vendors, the agent and strangers cannot.
        ['payeeSpentToday', payeeSpent, { ...principalAuditor, recipient: true }, false],
        ['transferred', r.transferredHandle, { principal: true, agent: true, recipient: true, otherVendor: false, auditor: true, stranger: false }, false],
        ['verdict', r.verdictHandle, { principal: true, agent: true, recipient: false, otherVendor: false, auditor: true, stranger: false }, true],
      ];
      const failures: string[] = [];
      for (const [field, h, expected, is8] of fields) {
        for (const [role, who] of roles) {
          const got = is8 ? await can8(ctx, h, who) : await can64(ctx, h, who);
          if (got !== expected[role]) failures.push(`${field}/${role}: expected ${expected[role] ? 'allow' : 'deny'}, got ${got ? 'allow' : 'deny'}`);
        }
      }
      assert.deepEqual(failures, []);
    });
  }
});

void describe('AI4VeiledMandateVault: auditor rotation is prospective and ACL grants are not revoked', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx); // no auditor at creation
  });

  void it('emits AuditorUpdated and grants the new auditor current mandate handles, but not earlier receipts', async () => {
    const early = await pay(ctx, u(40));
    const hash = await ctx.vault.write.setAuditor([AGENT_ID, ctx.auditor.account.address]);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    // the ACL host contract can echo identically named events; count only logs emitted by the vault
    const vaultLogs = rc.logs.filter((l) => l.address.toLowerCase() === ctx.vault.address.toLowerCase());
    const ev = parseEventLogs({ abi: ctx.vault.abi, logs: vaultLogs, eventName: 'AuditorUpdated' }) as any[];
    assert.equal(ev.length, 1);
    assert.equal(ev[0].args.previousAuditor, zeroAddress);
    assert.equal(ev[0].args.newAuditor.toLowerCase(), ctx.auditor.account.address.toLowerCase());
    const s = await mandateState(ctx, ctx.auditor);
    assert.equal(s.dailyCap, u(250));
    await assert.rejects(outcome(ctx, early.req.requestId, ctx.auditor));
    const later = await pay(ctx, u(30)); // same vendor: 40 + 30 crosses the 60 threshold, so HOLD
    const lo = await outcome(ctx, later.req.requestId, ctx.auditor);
    assert.equal(lo.verdict, HOLD);
    assert.equal(lo.transferred, 0n);
  });

  void it('removing the auditor stops grants on new handles, but handles granted earlier stay decryptable', async () => {
    await ctx.vault.write.setAuditor([AGENT_ID, ctx.auditor.account.address]);
    const during = await pay(ctx, u(40));
    assert.equal((await outcome(ctx, during.req.requestId, ctx.auditor)).verdict, ALLOW);
    const before = await ctx.vault.read.getMandate([AGENT_ID]);
    const hash = await ctx.vault.write.setAuditor([AGENT_ID, zeroAddress]);
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    const ev = parseEventLogs({ abi: ctx.vault.abi, logs: rc.logs, eventName: 'AuditorUpdated' }) as any[];
    assert.equal(ev[0].args.previousAuditor.toLowerCase(), ctx.auditor.account.address.toLowerCase());
    assert.equal(ev[0].args.newAuditor, zeroAddress);
    const after = await pay(ctx, u(30));
    await assert.rejects(outcome(ctx, after.req.requestId, ctx.auditor));
    // documented limitation: FHE ACL grants are not revoked
    const old = await outcome(ctx, during.req.requestId, ctx.auditor);
    assert.equal(old.verdict, ALLOW);
    const oldBal = await fhevm.helpers.decryptUint64({
      euint64: before.balanceHandle, contractAddress: ctx.vault.address, userAddress: ctx.auditor.account.address,
    });
    assert.equal(BigInt(oldBal), u(960));
    const now = await ctx.vault.read.getMandate([AGENT_ID]);
    await assert.rejects(
      fhevm.helpers.decryptUint64({ euint64: now.balanceHandle, contractAddress: ctx.vault.address, userAddress: ctx.auditor.account.address }),
    );
  });

  void it('only the principal can change the auditor', async () => {
    await assert.rejects(ctx.vault.write.setAuditor([AGENT_ID, ctx.stranger.account.address], { account: ctx.stranger.account }));
  });
});

void describe('PlainMandateVault baseline: same verdicts, but everything is public', async function () {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await networkHelpers.loadFixture(deployFixture);
    await setupPlain(ctx);
  });

  void it('matches the veiled vault verdicts for allow / split-hold / over-cap block', async () => {
    const verdictOf = (r: { logs: readonly unknown[] }) =>
      Number((parseEventLogs({ abi: ctx.plain.abi, logs: r.logs as never, eventName: 'PaymentDecided' })[0] as any).args.verdict);
    assert.equal(verdictOf((await plainPay(ctx, u(30))).receipt), ALLOW);
    assert.equal(verdictOf((await plainPay(ctx, u(30))).receipt), ALLOW);
    assert.equal(verdictOf((await plainPay(ctx, u(30))).receipt), HOLD);
    assert.equal(verdictOf((await plainPay(ctx, u(150))).receipt), BLOCK);
    assert.equal(await ctx.usdc.read.balanceOf([ctx.vendor.account.address]), u(60));
  });

  void it('replay and revocation are rejected the same way', async () => {
    const p = await plainPay(ctx, u(10));
    await assert.rejects(ctx.plain.write.pay([AGENT_ID, ctx.vendor.account.address, u(10), p.req, p.sig], { account: ctx.agent.account }));
    await ctx.plain.write.revoke([AGENT_ID]);
    await assert.rejects(plainPay(ctx, u(10)));
  });

  void it('LEAK: limits, requested amount, transferred amount, verdict and spend are readable by anyone', async () => {
    const p = await plainPay(ctx, u(40));
    const m = await ctx.plain.read.mandates([AGENT_ID]);
    assert.equal(m[3], u(100)); // perPaymentCap
    assert.equal(m[4], u(250)); // dailyCap
    const ev = parseEventLogs({ abi: ctx.plain.abi, logs: p.receipt.logs, eventName: 'PaymentDecided' })[0] as any;
    assert.equal(ev.args.requestedAmount, u(40));
    assert.equal(ev.args.transferred, u(40));
    const tx = await publicClient.getTransaction({ hash: p.hash });
    assert.ok(tx.input.toLowerCase().includes(u(40).toString(16).padStart(64, '0')), 'plaintext amount visible in calldata');
    const upd = await publicClient.getContractEvents({ address: ctx.plain.address, abi: ctx.plain.abi, eventName: 'MandateUpdated', fromBlock: 0n }) as any[];
    assert.equal(upd[0].args.dailyCap, u(250));
  });
});

void describe('Plain vs veiled: observer leakage comparison', async function () {
  void it('the veiled vault storage exposes handles where the baseline exposes limits', async () => {
    const ctx = await networkHelpers.loadFixture(deployFixture);
    await setupMandate(ctx);
    await setupPlain(ctx);
    const pm = await ctx.plain.read.mandates([AGENT_ID]);
    const vm = await ctx.vault.read.getMandate([AGENT_ID]);
    assert.equal(pm[3], u(100));
    assert.notEqual(BigInt(vm.perPaymentCapHandle), u(100));
    void encodeAbiParameters;
  });
});
