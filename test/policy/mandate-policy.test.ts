import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type LedgerState, type Mandate, type PaymentAttempt, decide, initialState } from '../../shared/mandate-policy.js';

const U = 1_000_000n;
const u = (n: number) => BigInt(n) * U;
const NOW = 1_798_070_400; // 2026-12-24 00:00 UTC
const AGENT = 'agent';
const V1 = 'vendor-1';
const V2 = 'vendor-2';

const mandate = (o: Partial<Mandate> = {}): Mandate => ({
  ai4Name: 'procurement.ai4',
  agent: AGENT,
  perPaymentCap: u(100),
  dailyCap: u(250),
  approvalThreshold: u(60),
  expiry: NOW + 86_400 * 30,
  revoked: false,
  allowedPayees: [V1, V2],
  ...o,
});

let n = 0;
const attempt = (amount: bigint, o: Partial<PaymentAttempt> = {}): PaymentAttempt => {
  n += 1;
  return {
    caller: AGENT,
    signer: AGENT,
    payee: V1,
    amount,
    nonce: n,
    requestId: `r${n}`,
    requestExpiry: NOW + 3600,
    now: NOW,
    ...o,
  };
};

function run(m: Mandate, s: LedgerState, a: PaymentAttempt) {
  const d = decide(m, s, a);
  return { d, s: d.state };
}

void describe('policy model: verdicts', () => {
  it('ALLOW within all encrypted limits', () => {
    const { d } = run(mandate(), initialState(u(1000), NOW), attempt(u(40)));
    assert.equal(d.verdict, 'ALLOW');
    assert.equal(d.transferred, u(40));
    assert.equal(d.state.spentToday, u(40));
    assert.equal(d.state.balance, u(960));
  });

  it('BLOCK over per-payment cap, settles zero', () => {
    const { d } = run(mandate(), initialState(u(1000), NOW), attempt(u(150)));
    assert.equal(d.status, 'SETTLED');
    assert.equal(d.verdict, 'BLOCK');
    assert.equal(d.transferred, 0n);
    assert.equal(d.state.balance, u(1000));
  });

  it('HOLD above per-payee approval threshold', () => {
    const { d } = run(mandate(), initialState(u(1000), NOW), attempt(u(80)));
    assert.equal(d.verdict, 'HOLD');
    assert.equal(d.transferred, 0n);
  });

  it('HOLD on split payments to the same payee; other payee unaffected', () => {
    const m = mandate();
    let s = initialState(u(1000), NOW);
    let r = run(m, s, attempt(u(30)));
    assert.equal(r.d.verdict, 'ALLOW');
    r = run(m, r.s, attempt(u(30)));
    assert.equal(r.d.verdict, 'ALLOW');
    const split = run(m, r.s, attempt(u(30)));
    assert.equal(split.d.verdict, 'HOLD');
    const other = run(m, r.s, attempt(u(30), { payee: V2 }));
    assert.equal(other.d.verdict, 'ALLOW');
    s = r.s;
    assert.equal(s.spentToday, u(60));
  });

  it('principal approval overrides HOLD but not BLOCK', () => {
    const s = initialState(u(1000), NOW);
    s.approvedRequestIds.push('ok-hold', 'ok-block');
    assert.equal(run(mandate(), s, attempt(u(80), { requestId: 'ok-hold' })).d.verdict, 'ALLOW');
    assert.equal(run(mandate(), s, attempt(u(150), { requestId: 'ok-block' })).d.verdict, 'BLOCK');
  });

  it('BLOCK when daily cap would be exceeded', () => {
    const m = mandate({ approvalThreshold: u(1000) });
    let s = initialState(u(1000), NOW);
    for (const p of [V1, V2, V1]) s = run(m, s, attempt(u(80), { payee: p })).s;
    assert.equal(s.spentToday, u(240));
    const r = run(m, s, attempt(u(20), { payee: V2 }));
    assert.equal(r.d.verdict, 'BLOCK');
    assert.match(r.d.privateReason ?? '', /daily cap/);
  });

  it('BLOCK on insufficient balance and on zero amount', () => {
    assert.equal(run(mandate(), initialState(u(10), NOW), attempt(u(40))).d.verdict, 'BLOCK');
    assert.equal(run(mandate(), initialState(u(10), NOW), attempt(0n)).d.verdict, 'BLOCK');
  });

  it('BLOCK takes precedence over HOLD', () => {
    const { d } = run(mandate(), initialState(u(1000), NOW), attempt(u(150)));
    assert.equal(d.verdict, 'BLOCK');
  });

  it('daily window resets at the next UTC day, including per-payee totals', () => {
    const m = mandate();
    let s = initialState(u(1000), NOW);
    s = run(m, s, attempt(u(30))).s;
    s = run(m, s, attempt(u(30))).s;
    assert.equal(run(m, s, attempt(u(30))).d.verdict, 'HOLD');
    const next = run(m, s, attempt(u(30), { now: NOW + 86_400, requestExpiry: NOW + 90_000 }));
    assert.equal(next.d.verdict, 'ALLOW');
    assert.equal(next.s.spentToday, u(30));
  });

  it('exact boundary values are allowed (<=)', () => {
    assert.equal(run(mandate(), initialState(u(1000), NOW), attempt(u(60))).d.verdict, 'ALLOW');
    const s = initialState(u(100), NOW);
    assert.equal(run(mandate({ approvalThreshold: u(100) }), s, attempt(u(100))).d.verdict, 'ALLOW');
  });
});

void describe('policy model: adversarial public-fact rejections', () => {
  const m = mandate();
  const s0 = initialState(u(1000), NOW);

  it('replay of a used nonce is rejected and moves nothing', () => {
    const a = attempt(u(20));
    const first = run(m, s0, a);
    const replay = run(m, first.s, { ...a, requestId: 'other' });
    assert.equal(replay.d.status, 'REJECTED');
    assert.equal(replay.d.rejection, 'NONCE_USED');
    assert.equal(replay.s.balance, u(980));
  });

  it('request id reuse is rejected', () => {
    const first = run(m, s0, attempt(u(20), { requestId: 'dup' }));
    assert.equal(run(m, first.s, attempt(u(20), { requestId: 'dup' })).d.rejection, 'REQUEST_ID_USED');
  });

  it('wrong caller', () => {
    assert.equal(run(m, s0, attempt(u(20), { caller: 'stranger' })).d.rejection, 'NOT_AGENT');
  });

  it('forged signature', () => {
    assert.equal(run(m, s0, attempt(u(20), { signer: 'stranger' })).d.rejection, 'BAD_SIGNATURE');
  });

  it('tampered request (payee redirect or amount substitution)', () => {
    assert.equal(run(m, s0, attempt(u(20), { tampered: true })).d.rejection, 'REQUEST_MISMATCH');
  });

  it('payee not allowlisted', () => {
    assert.equal(run(m, s0, attempt(u(20), { payee: 'attacker' })).d.rejection, 'PAYEE_NOT_ALLOWED');
  });

  it('expired request', () => {
    assert.equal(run(m, s0, attempt(u(20), { requestExpiry: NOW - 1 })).d.rejection, 'REQUEST_EXPIRED');
  });

  it('revoked and expired mandates fail closed', () => {
    assert.equal(run(mandate({ revoked: true }), s0, attempt(u(20))).d.rejection, 'MANDATE_REVOKED');
    assert.equal(run(mandate({ expiry: NOW - 1 }), s0, attempt(u(20))).d.rejection, 'MANDATE_EXPIRED');
  });

  it('rejected attempts do not consume the nonce', () => {
    const bad = run(m, s0, attempt(u(20), { signer: 'stranger', nonce: 4242 }));
    assert.ok(!bad.s.usedNonces.includes(4242));
  });
});

void describe('policy model: randomized differential properties', () => {
  it('never transfers more than the caps and never lets the balance go negative (2000 random attempts)', () => {
    let seed = 12345;
    const rnd = (k: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % k;
    };
    const m = mandate();
    let s = initialState(u(1000), NOW);
    let day = s.dayIndex;
    let spent = 0n;
    for (let i = 0; i < 2000; i++) {
      const now = NOW + rnd(3) * 3600 * (rnd(2) ? 1 : 9);
      const a = attempt(BigInt(rnd(160)) * U, { payee: rnd(2) ? V1 : V2, now, requestExpiry: now + 60 });
      const d = decide(m, s, a);
      s = d.state;
      if (s.dayIndex !== day) {
        day = s.dayIndex;
        spent = 0n;
      }
      if (d.verdict === 'ALLOW') {
        assert.ok(d.transferred <= m.perPaymentCap);
        spent += d.transferred;
      } else {
        assert.equal(d.transferred, 0n);
      }
      assert.equal(s.spentToday, spent);
      assert.ok(s.spentToday <= m.dailyCap);
      assert.ok(s.balance >= 0n);
      for (const v of Object.values(s.payeeSpentToday)) assert.ok(v >= 0n);
    }
  });
});
