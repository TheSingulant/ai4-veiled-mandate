/**
 * AI4 Veiled Mandate: reference policy model (TypeScript mirror of the on-chain logic).
 *
 * This module reproduces, step for step, the decision procedure implemented in
 * contracts/AI4VeiledMandateVault.sol and contracts/PlainMandateVault.sol so the guest-mode demo can
 * run with no wallet and no network. On-chain behaviour is verified separately by the Hardhat suite.
 * Amounts are integer micro-units (6 decimals, like USDC).
 */

export type Verdict = 'ALLOW' | 'HOLD' | 'BLOCK';

export type PublicRejection =
  | 'NOT_AGENT'
  | 'BAD_SIGNATURE'
  | 'NONCE_USED'
  | 'REQUEST_ID_USED'
  | 'REQUEST_EXPIRED'
  | 'REQUEST_MISMATCH'
  | 'PAYEE_NOT_ALLOWED'
  | 'MANDATE_REVOKED'
  | 'MANDATE_EXPIRED';

export interface Mandate {
  ai4Name: string;
  agent: string;
  perPaymentCap: bigint;
  dailyCap: bigint;
  approvalThreshold: bigint;
  expiry: number; // unix seconds
  revoked: boolean;
  allowedPayees: string[];
}

export interface LedgerState {
  balance: bigint;
  spentToday: bigint;
  dayIndex: number;
  payeeSpentToday: Record<string, bigint>;
  usedNonces: number[];
  usedRequestIds: string[];
  approvedRequestIds: string[];
}

export interface PaymentAttempt {
  caller: string; // tx sender
  signer: string; // recovered EIP-712 signer
  payee: string;
  amount: bigint;
  nonce: number;
  requestId: string;
  requestExpiry: number;
  /** true when the signed request binds a different payee/amount than the submitted call */
  tampered?: boolean;
  now: number;
}

export interface Decision {
  /** public outcome: REJECTED means the transaction reverted for a public-fact reason */
  status: 'SETTLED' | 'REJECTED';
  rejection?: PublicRejection;
  /** secret-dependent verdict; encrypted on-chain in the veiled vault, plaintext in the baseline */
  verdict?: Verdict;
  transferred: bigint;
  /** private reason, visible only to the principal (and auditor) after decryption */
  privateReason?: string;
  state: LedgerState;
}

export const utcDay = (ts: number) => Math.floor(ts / 86_400);

export function initialState(balance: bigint, now: number): LedgerState {
  return {
    balance,
    spentToday: 0n,
    dayIndex: utcDay(now),
    payeeSpentToday: {},
    usedNonces: [],
    usedRequestIds: [],
    approvedRequestIds: [],
  };
}

function clone(s: LedgerState): LedgerState {
  return { ...s, payeeSpentToday: { ...s.payeeSpentToday }, usedNonces: [...s.usedNonces], usedRequestIds: [...s.usedRequestIds], approvedRequestIds: [...s.approvedRequestIds] };
}

/** Public-fact checks, in the same order as the contract. These revert on-chain. */
export function publicCheck(m: Mandate, s: LedgerState, a: PaymentAttempt): PublicRejection | undefined {
  if (a.caller !== m.agent) return 'NOT_AGENT';
  if (m.revoked) return 'MANDATE_REVOKED';
  if (a.now > m.expiry) return 'MANDATE_EXPIRED';
  if (!m.allowedPayees.includes(a.payee)) return 'PAYEE_NOT_ALLOWED';
  if (a.tampered) return 'REQUEST_MISMATCH';
  if (a.now > a.requestExpiry) return 'REQUEST_EXPIRED';
  if (s.usedNonces.includes(a.nonce)) return 'NONCE_USED';
  if (s.usedRequestIds.includes(a.requestId)) return 'REQUEST_ID_USED';
  if (a.signer !== m.agent) return 'BAD_SIGNATURE';
  return undefined;
}

export function decide(m: Mandate, prev: LedgerState, a: PaymentAttempt): Decision {
  const s = clone(prev);
  const rejection = publicCheck(m, s, a);
  if (rejection) return { status: 'REJECTED', rejection, transferred: 0n, state: s };

  s.usedNonces.push(a.nonce);
  s.usedRequestIds.push(a.requestId);

  const today = utcDay(a.now);
  if (s.dayIndex !== today) {
    s.dayIndex = today;
    s.spentToday = 0n;
    s.payeeSpentToday = {};
  }
  const payeePrev = s.payeeSpentToday[a.payee] ?? 0n;
  const payeeNext = payeePrev + a.amount;
  const dayNext = s.spentToday + a.amount;

  const nonZero = a.amount > 0n;
  const okCap = a.amount <= m.perPaymentCap;
  const okDaily = dayNext <= m.dailyCap;
  const okBal = a.amount <= s.balance;
  const hardOk = nonZero && okCap && okDaily && okBal;
  const approved = payeeNext <= m.approvalThreshold || s.approvedRequestIds.includes(a.requestId);

  let verdict: Verdict;
  let transferred = 0n;
  let privateReason: string;
  if (hardOk && approved) {
    verdict = 'ALLOW';
    transferred = a.amount;
    privateReason = 'Within per-payment cap, daily cap, balance and per-payee approval threshold.';
  } else if (hardOk) {
    verdict = 'HOLD';
    privateReason = `Per-payee total today would reach ${fmt(payeeNext)}, above the approval threshold ${fmt(m.approvalThreshold)}. Needs principal approval.`;
  } else {
    verdict = 'BLOCK';
    const why: string[] = [];
    if (!nonZero) why.push('zero amount');
    if (!okCap) why.push(`amount ${fmt(a.amount)} exceeds per-payment cap ${fmt(m.perPaymentCap)}`);
    if (!okDaily) why.push(`daily spend would reach ${fmt(dayNext)}, above daily cap ${fmt(m.dailyCap)}`);
    if (!okBal) why.push(`amount ${fmt(a.amount)} exceeds vault balance ${fmt(s.balance)}`);
    privateReason = why.join('; ');
  }

  s.balance -= transferred;
  s.spentToday += transferred;
  s.payeeSpentToday[a.payee] = payeePrev + transferred;
  return { status: 'SETTLED', verdict, transferred, privateReason, state: s };
}

export function fmt(v: bigint): string {
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${frac ? '.' + frac : ''}`;
}
