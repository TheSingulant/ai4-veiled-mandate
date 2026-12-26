import { useMemo, useState } from 'react';
import { fmt } from '../../shared/mandate-policy';
import { DEMO_FUNDING, DEMO_MANDATE, SCENARIOS, VENDOR_A, VENDOR_B, type TimelineRow, demoHandle, runScenario } from './scenarios';

type Role = 'observer' | 'payee' | 'agent' | 'principal';
type PayeeView = typeof VENDOR_A | typeof VENDOR_B;

const ROLES: { id: Role; label: string; hint: string }[] = [
  { id: 'observer', label: 'Public observer', hint: 'Anyone reading BNB Chain: sees handles only' },
  { id: 'payee', label: 'Payee (vendor)', hint: 'Can decrypt only the amount it received' },
  { id: 'agent', label: 'Agent', hint: 'Learns its own outcome, not the limits or budget' },
  { id: 'principal', label: 'Principal', hint: 'Can decrypt limits, spend, balance and verdicts' },
];

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

function VerdictBadge({ row }: { row: TimelineRow }) {
  if (row.kind === 'revoke' || row.kind === 'advanceDay') return <span className="badge neutral">STATE</span>;
  const d = row.decision!;
  if (d.status === 'REJECTED') return <span className="badge rejected">REJECTED · {d.rejection}</span>;
  return <span className={`badge ${d.verdict!.toLowerCase()}`}>{d.verdict}</span>;
}

function PlainCell({ row }: { row: TimelineRow }) {
  if (!row.decision) return <span className="muted">{row.note}</span>;
  const d = row.decision;
  if (d.status === 'REJECTED') return <span className="mono">reverted: {d.rejection}</span>;
  return (
    <span className="mono leak">
      requested {fmt(row.amount!)} · sent {fmt(d.transferred)} · spent today {fmt(row.spentTodayAfter)} · balance{' '}
      {fmt(row.balanceAfter)}
    </span>
  );
}

function VeiledCell({ row, role, scenarioId, payeeView }: { row: TimelineRow; role: Role; scenarioId: string; payeeView: PayeeView }) {
  if (!row.decision) return <span className="muted">{row.note}</span>;
  const d = row.decision;
  if (d.status === 'REJECTED') return <span className="mono">reverted: {d.rejection} (public fact)</span>;
  const seed = `${scenarioId}-${row.index}`;
  const handles = (
    <span className="mono handle" title="Illustrative handle in offline demo">
      sent {short(demoHandle(seed + 'sent'))} · verdict {short(demoHandle(seed + 'verdict'))}
    </span>
  );
  if (role === 'observer') return <>{handles} <span className="enc">encrypted</span></>;
  if (role === 'payee') {
    const isRecipient = row.payee === payeeView;
    return (
      <>
        {handles}{' '}
        {isRecipient ? (
          <span className="open">
            {payeeView === VENDOR_A ? 'Vendor A' : 'Vendor B'} decrypts received: {fmt(d.transferred)}
          </span>
        ) : (
          <span className="enc">paid to {row.payee ?? 'another payee'}: received amount encrypted for this vendor</span>
        )}{' '}
        <span className="enc">verdict, limits, budget: encrypted</span>
      </>
    );
  }
  if (role === 'agent')
    return (
      <>
        {handles} <span className="open">agent decrypts outcome: {d.verdict}, sent {fmt(d.transferred)}</span>{' '}
        <span className="enc">limits, budget: encrypted</span>
      </>
    );
  return (
    <>
      <span className="open">
        principal decrypts receipt: {d.verdict} · sent {fmt(d.transferred)} · spent today {fmt(row.spentTodayAfter)} · balance{' '}
        {fmt(row.balanceAfter)}
      </span>
      <div className="muted small">
        Demo input known to this simulation (the on-chain receipt does not store the requested amount): requested {fmt(row.amount!)}
      </div>
      <div className="muted small">Simulation-only explanation derived from known demo inputs; not an on-chain decrypted reason: {d.privateReason}</div>
    </>
  );
}

export default function App({ initialScenarioId, initialRole, initialPayeeView }: { initialScenarioId?: string; initialRole?: Role; initialPayeeView?: PayeeView } = {}) {
  const [scenarioId, setScenarioId] = useState(initialScenarioId ?? SCENARIOS[0].id);
  const [role, setRole] = useState<Role>(initialRole ?? 'observer');
  const [payeeView, setPayeeView] = useState<PayeeView>(initialPayeeView ?? VENDOR_A);
  const scenario = SCENARIOS.find((s) => s.id === scenarioId)!;
  const timeline = useMemo(() => runScenario(scenario), [scenario]);
  const last = [...timeline.rows].reverse().find((r) => r.decision);

  return (
    <div className="app">
      <header className="top">
        <div>
          <div className="brand">THE SINGULANT · AI⁴</div>
          <h1>AI4 Veiled Mandate</h1>
          <p className="tag">Give your AI agent a budget on BNB Chain without publishing the budget.</p>
        </div>
        <div className="pills">
          <span className="pill">Guest mode · no wallet · no login</span>
          <span className="pill warn">Offline simulation</span>
          <span className="pill">Zama FHE · BSC testnet target</span>
        </div>
      </header>

      <section className="panel">
        <h2>1 · Pick a scenario</h2>
        <div className="scenarios">
          {SCENARIOS.map((s) => (
            <button key={s.id} className={`scn ${s.group} ${s.id === scenarioId ? 'active' : ''}`} onClick={() => setScenarioId(s.id)}>
              {s.title}
            </button>
          ))}
        </div>
        <p className="summary">{scenario.summary}</p>
        <div className="mandate">
          <div><span className="k">Agent identity</span><span className="v">{DEMO_MANDATE.ai4Name}</span></div>
          <div><span className="k">Per-payment cap</span><span className="v">{fmt(DEMO_MANDATE.perPaymentCap)}</span></div>
          <div><span className="k">Daily cap (UTC)</span><span className="v">{fmt(DEMO_MANDATE.dailyCap)}</span></div>
          <div><span className="k">Approval threshold / payee / day</span><span className="v">{fmt(DEMO_MANDATE.approvalThreshold)}</span></div>
          <div><span className="k">Vault funded</span><span className="v">{fmt(DEMO_FUNDING)} cUSDC</span></div>
        </div>
        <p className="muted small">Demo mandate values are shown here so you can follow the logic. On-chain, the veiled vault stores them only as ciphertexts.</p>
      </section>

      <section className="panel">
        <h2>2 · Before vs after: what each party can see</h2>
        <div className="roles">
          <span className="muted">View veiled vault as:</span>
          {ROLES.map((r) => (
            <button key={r.id} title={r.hint} className={`role ${r.id === role ? 'active' : ''}`} onClick={() => setRole(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <div className="compare">
          <div className="col before">
            <h3>BEFORE · PlainMandateVault <span className="muted small">(plaintext baseline)</span></h3>
            <div className="limits leak mono">
              storage: perPaymentCap {fmt(DEMO_MANDATE.perPaymentCap)} · dailyCap {fmt(DEMO_MANDATE.dailyCap)} · approvalThreshold{' '}
              {fmt(DEMO_MANDATE.approvalThreshold)}
            </div>
            {timeline.rows.map((r) => (
              <div className="row" key={r.index}>
                <div className="rowhead"><span>{r.label}</span><VerdictBadge row={r} /></div>
                <PlainCell row={r} />
              </div>
            ))}
          </div>
          <div className="col after">
            <h3>AFTER · AI4VeiledMandateVault <span className="muted small">(Zama FHE)</span></h3>
            <div className="limits mono">
              storage:{' '}
              {role === 'principal' ? (
                <span className="open">
                  perPaymentCap {fmt(timeline.mandate.perPaymentCap)} · dailyCap {fmt(timeline.mandate.dailyCap)} · approvalThreshold{' '}
                  {fmt(timeline.mandate.approvalThreshold)} (decrypted by principal)
                </span>
              ) : (
                <span className="handle">
                  perPaymentCap {short(demoHandle('cap'))} · dailyCap {short(demoHandle('daily'))} · approvalThreshold{' '}
                  {short(demoHandle('thr'))} <span className="enc">encrypted</span>
                </span>
              )}
            </div>
            {timeline.rows.map((r) => (
              <div className="row" key={r.index}>
                <div className="rowhead">
                  <span>{r.label}</span>
                  {r.decision && r.decision.status === 'SETTLED' && role !== 'principal' && role !== 'agent' ? (
                    <span className="badge encrypted">VERDICT ENCRYPTED</span>
                  ) : (
                    <VerdictBadge row={r} />
                  )}
                </div>
                <VeiledCell row={r} role={role} scenarioId={scenario.id} payeeView={payeeView} />
              </div>
            ))}
          </div>
        </div>
        {role === 'payee' && (
          <div className="roles">
            <span className="muted">Payee view as:</span>
            {([VENDOR_A, VENDOR_B] as PayeeView[]).map((v) => (
              <button key={v} className={`role ${v === payeeView ? 'active' : ''}`} onClick={() => setPayeeView(v)}>
                {v}
              </button>
            ))}
            <span className="muted small">A vendor decrypts only the amounts it received; other vendors' amounts stay encrypted.</span>
          </div>
        )}
        {last?.decision && (
          <p className="muted small">
            {last.decision.status === 'REJECTED' ? (
              <>
                Last decision: REJECTED ({last.decision.rejection}), a public revert visible to everyone.{' '}
              </>
            ) : role === 'principal' || role === 'agent' ? (
              <>Last decision: {last.decision.verdict}. </>
            ) : (
              <>Last decision: verdict encrypted for this view. </>
            )}
            Both vaults apply the same rules; only visibility differs.
          </p>
        )}
      </section>

      <section className="panel">
        <h2>3 · What stays encrypted, and who can decrypt it</h2>
        <table className="matrix">
          <thead>
            <tr><th>Data</th><th>Public observer</th><th>Payee</th><th>Agent</th><th>Principal</th><th>Auditor (optional)</th></tr>
          </thead>
          <tbody>
            <tr><td>Per-payment cap, daily cap, approval threshold</td><td>encrypted</td><td>encrypted</td><td>encrypted</td><td className="ok">decrypt</td><td className="ok">decrypt</td></tr>
            <tr><td>Payment amount</td><td>encrypted</td><td className="ok">decrypts own received amount</td><td>knows (it chose it)</td><td className="ok">decrypt</td><td className="ok">decrypt</td></tr>
            <tr><td>Daily spend / vault balance</td><td>encrypted</td><td>encrypted</td><td>encrypted</td><td className="ok">decrypt</td><td className="ok">decrypt</td></tr>
            <tr><td>Verdict ALLOW / HOLD / BLOCK</td><td>encrypted</td><td>encrypted</td><td className="ok">decrypt</td><td className="ok">decrypt</td><td className="ok">decrypt</td></tr>
            <tr><td>Agent, payee, timing, nonce, request digest</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td></tr>
            <tr><td>Allowlist, expiry, revocation, reverts</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td><td className="pub">public</td></tr>
          </tbody>
        </table>
      </section>

      <section className="panel limits-panel">
        <h2>Honest limits</h2>
        <ul>
          <li>This page is an <b>offline simulation</b> driven by a TypeScript mirror of the contract rules. Handles shown here are illustrative placeholders, not real FHE ciphertexts. Contract behavior is verified locally with the Hardhat + Zama FHEVM mock test suite, which simulates FHEVM semantics; that does not prove live encrypted execution on BSC testnet, which is the next step.</li>
          <li>The agent runner is <b>scripted</b>. No language model decides payments.</li>
          <li>Payee addresses, agent address, timing, nonces and the number of attempts are public. A payee learns the amount it received.</li>
          <li>Public-fact failures (replay, bad signature, revoked, not allowlisted) revert, which is visible. Secret-dependent failures never revert; they settle as encrypted zero.</li>
          <li>A HOLD is final and consumes its nonce and requestId. To pay the invoice afterwards, the agent creates a new request with a fresh nonce and a fresh requestId; the principal approves that new requestId (bound to the payee and an encrypted maximum amount), and the agent then submits the new request referencing the approved requestId.</li>
          <li>Gas patterns across outcomes have not yet been measured on BSC testnet.</li>
          <li>The .ai4 name is a lookup anchor only. Spending authority comes from the principal-set mandate.</li>
        </ul>
      </section>

      <footer>AI⁴ · The Singulant · BNB Chain Privacy Hackathon · Zama “Confidential Onchain Finance” track</footer>
    </div>
  );
}
