import { keccak256, toHex } from 'viem';
import {
  type Decision,
  type LedgerState,
  type Mandate,
  type PaymentAttempt,
  decide,
  initialState,
} from '../../shared/mandate-policy';

export const U = 1_000_000n;
export const u = (n: number) => BigInt(n) * U;
export const NOW = 1_798_113_600; // 2026-12-24 12:00 UTC
export const AGENT = 'procurement.ai4 agent key';
export const VENDOR_A = 'Vendor A (cloud APIs)';
export const VENDOR_B = 'Vendor B (data feeds)';
export const ATTACKER = 'Unknown wallet';

export const DEMO_MANDATE: Mandate = {
  ai4Name: 'procurement.ai4',
  agent: AGENT,
  perPaymentCap: u(100),
  dailyCap: u(250),
  approvalThreshold: u(60),
  expiry: NOW + 86_400 * 30,
  revoked: false,
  allowedPayees: [VENDOR_A, VENDOR_B],
};
export const DEMO_FUNDING = u(1000);

export type Step =
  | { kind: 'pay'; label: string; amount: bigint; payee?: string; approve?: boolean; attack?: Partial<PaymentAttempt> }
  | { kind: 'replay'; label: string }
  | { kind: 'revoke'; label: string }
  | { kind: 'advanceDay'; label: string };

export interface Scenario {
  id: string;
  title: string;
  group: 'normal' | 'policy' | 'attack';
  summary: string;
  steps: Step[];
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'allowed',
    title: 'Allowed payment · 40 to Vendor A',
    group: 'normal',
    summary: 'The agent signs a request for 40 cUSDC to an allowlisted vendor. Within every limit: ALLOW.',
    steps: [{ kind: 'pay', label: 'Agent pays Vendor A 40', amount: u(40) }],
  },
  {
    id: 'over-cap',
    title: 'Over per-payment cap · 150',
    group: 'policy',
    summary: 'A 150 payment exceeds the 100 per-payment cap. The transaction still succeeds, but settles as encrypted zero: BLOCK.',
    steps: [{ kind: 'pay', label: 'Agent pays Vendor A 150', amount: u(150) }],
  },
  {
    id: 'split',
    title: 'Split payments · 30 + 30 + 30 to one vendor',
    group: 'policy',
    summary: 'Each 30 is under the cap, but the encrypted running total for Vendor A crosses the 60 approval threshold on the third payment: HOLD.',
    steps: [
      { kind: 'pay', label: 'Agent pays Vendor A 30 (1/3)', amount: u(30) },
      { kind: 'pay', label: 'Agent pays Vendor A 30 (2/3)', amount: u(30) },
      { kind: 'pay', label: 'Agent pays Vendor A 30 (3/3)', amount: u(30) },
    ],
  },
  {
    id: 'approval',
    title: 'Principal approval · 80 invoice',
    group: 'policy',
    summary:
      'An 80 invoice is above the 60 approval threshold, so it settles as HOLD. A HOLD is final and consumes its requestId. The principal then approves a new requestId (bound to Vendor B and an encrypted maximum), and the agent submits a new request referencing that approved requestId: ALLOW.',
    steps: [
      { kind: 'pay', label: 'Agent pays Vendor B 80 (no approval)', amount: u(80), payee: VENDOR_B },
      { kind: 'pay', label: 'Principal approves a new requestId; agent submits a new 80 request referencing it', amount: u(80), payee: VENDOR_B, approve: true },
    ],
  },
  {
    id: 'daily',
    title: 'Daily cap · approved payments exhaust 250',
    group: 'policy',
    summary: 'Five principal-approved 50 payments reach the 250 daily cap. The next payment is BLOCK even though it is small.',
    steps: [
      ...[VENDOR_A, VENDOR_B, VENDOR_A, VENDOR_B, VENDOR_A].map(
        (p, i): Step => ({ kind: 'pay', label: `Approved payment ${i + 1}/5 · 50`, amount: u(50), payee: p, approve: true }),
      ),
      { kind: 'pay', label: 'Agent pays Vendor B 10 (daily cap reached)', amount: u(10), payee: VENDOR_B },
      { kind: 'advanceDay', label: 'Next UTC day: daily counters reset' },
      { kind: 'pay', label: 'Agent pays Vendor B 10 (new day)', amount: u(10), payee: VENDOR_B },
    ],
  },
  {
    id: 'replay',
    title: 'Attack · replay signed request',
    group: 'attack',
    summary: 'The same signed request is resubmitted. The nonce is already used, so the transaction reverts: REJECTED.',
    steps: [
      { kind: 'pay', label: 'Agent pays Vendor A 20', amount: u(20) },
      { kind: 'replay', label: 'Attacker replays the same signed request' },
    ],
  },
  {
    id: 'forged',
    title: 'Attack · forged signature / wrong caller',
    group: 'attack',
    summary: 'A request signed by a non-agent key, and a submission from a wallet that is not the agent, both revert.',
    steps: [
      { kind: 'pay', label: 'Forged signature from attacker key', amount: u(20), attack: { signer: 'attacker key' } },
      { kind: 'pay', label: 'Stranger wallet submits a valid-looking request', amount: u(20), attack: { caller: 'stranger wallet' } },
    ],
  },
  {
    id: 'redirect',
    title: 'Attack · payee redirect / amount swap',
    group: 'attack',
    summary: 'The signature binds the payee and the encrypted amount handle. Changing either after signing reverts (REQUEST_MISMATCH). Paying a non-allowlisted address reverts too.',
    steps: [
      { kind: 'pay', label: 'Redirect signed payment to attacker address', amount: u(20), attack: { tampered: true } },
      { kind: 'pay', label: 'Swap encrypted amount after signing', amount: u(95), attack: { tampered: true } },
      { kind: 'pay', label: 'Pay a non-allowlisted address', amount: u(20), payee: ATTACKER },
    ],
  },
  {
    id: 'revoked',
    title: 'Attack · pay after principal revokes',
    group: 'attack',
    summary: 'After the principal revokes the mandate, the next agent request fails closed.',
    steps: [
      { kind: 'pay', label: 'Agent pays Vendor A 25', amount: u(25) },
      { kind: 'revoke', label: 'Principal revokes the mandate' },
      { kind: 'pay', label: 'Agent pays Vendor A 25 (after revoke)', amount: u(25) },
    ],
  },
];

export interface TimelineRow {
  index: number;
  label: string;
  kind: Step['kind'];
  payee?: string;
  amount?: bigint;
  nonce?: number;
  requestId?: string;
  decision?: Decision;
  note?: string;
  balanceAfter: bigint;
  spentTodayAfter: bigint;
  payeeSpentAfter?: bigint;
}

export interface Timeline {
  rows: TimelineRow[];
  finalState: LedgerState;
  mandate: Mandate;
}

/** Runs a scenario through the reference policy model (same rules as both contracts). */
export function runScenario(scn: Scenario, mandate: Mandate = DEMO_MANDATE): Timeline {
  let m: Mandate = { ...mandate };
  let s = initialState(DEMO_FUNDING, NOW);
  let now = NOW;
  let nonce = 0;
  let last: PaymentAttempt | undefined;
  const rows: TimelineRow[] = [];

  const snapshot = (row: Omit<TimelineRow, 'balanceAfter' | 'spentTodayAfter' | 'payeeSpentAfter'>, payee?: string) => {
    rows.push({ ...row, balanceAfter: s.balance, spentTodayAfter: s.spentToday, payeeSpentAfter: payee ? (s.payeeSpentToday[payee] ?? 0n) : undefined });
  };

  scn.steps.forEach((step, i) => {
    if (step.kind === 'revoke') {
      m = { ...m, revoked: true };
      snapshot({ index: i, label: step.label, kind: step.kind, note: 'Mandate revoked by principal' });
      return;
    }
    if (step.kind === 'advanceDay') {
      now += 86_400;
      snapshot({ index: i, label: step.label, kind: step.kind, note: 'UTC day rolled over' });
      return;
    }
    let a: PaymentAttempt;
    if (step.kind === 'replay') {
      if (!last) throw new Error('replay without prior payment');
      a = { ...last, now };
    } else {
      nonce += 1;
      const requestId = keccak256(toHex(`${scn.id}-${i}`));
      a = {
        caller: AGENT,
        signer: AGENT,
        payee: step.payee ?? VENDOR_A,
        amount: step.amount,
        nonce,
        requestId,
        requestExpiry: now + 3600,
        now,
        ...(step.attack ?? {}),
      };
      if (step.approve) s = { ...s, approvedRequestIds: [...s.approvedRequestIds, requestId] };
      last = a;
    }
    const d = decide(m, s, a);
    s = d.state;
    snapshot({ index: i, label: step.label, kind: step.kind, payee: a.payee, amount: a.amount, nonce: a.nonce, requestId: a.requestId, decision: d }, a.payee);
  });

  return { rows, finalState: s, mandate: m };
}

/** Illustrative ciphertext handle for the offline demo (deterministic, NOT a real FHE ciphertext). */
export function demoHandle(seed: string): string {
  return keccak256(toHex(`ai4-veiled-demo-handle:${seed}`));
}
