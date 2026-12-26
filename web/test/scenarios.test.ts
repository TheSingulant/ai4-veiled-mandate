import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import App from '../src/App';
import { SCENARIOS, runScenario } from '../src/scenarios';

const lastDecision = (id: string) => {
  const s = SCENARIOS.find((x) => x.id === id)!;
  const rows = runScenario(s).rows.filter((r) => r.decision);
  return rows[rows.length - 1].decision!;
};

describe('demo scenarios (guest mode)', () => {
  it('allowed payment is ALLOW', () => expect(lastDecision('allowed').verdict).toBe('ALLOW'));
  it('over cap is BLOCK with zero transferred', () => {
    const d = lastDecision('over-cap');
    expect(d.verdict).toBe('BLOCK');
    expect(d.transferred).toBe(0n);
  });
  it('split payments end in HOLD', () => expect(lastDecision('split').verdict).toBe('HOLD'));
  it('approval scenario: HOLD then ALLOW', () => {
    const rows = runScenario(SCENARIOS.find((s) => s.id === 'approval')!).rows;
    expect(rows[0].decision!.verdict).toBe('HOLD');
    expect(rows[1].decision!.verdict).toBe('ALLOW');
  });
  it('daily cap scenario blocks, then allows after the UTC day rolls', () => {
    const rows = runScenario(SCENARIOS.find((s) => s.id === 'daily')!).rows.filter((r) => r.decision);
    expect(rows[5].decision!.verdict).toBe('BLOCK');
    expect(rows[6].decision!.verdict).toBe('ALLOW');
  });
  it('replay is rejected with NONCE_USED', () => expect(lastDecision('replay').rejection).toBe('NONCE_USED'));
  it('redirect scenario rejects tampering and non-allowlisted payee', () => {
    const rows = runScenario(SCENARIOS.find((s) => s.id === 'redirect')!).rows;
    expect(rows.map((r) => r.decision!.rejection)).toEqual(['REQUEST_MISMATCH', 'REQUEST_MISMATCH', 'PAYEE_NOT_ALLOWED']);
  });
  it('forged signature and wrong caller are rejected', () => {
    const rows = runScenario(SCENARIOS.find((s) => s.id === 'forged')!).rows;
    expect(rows.map((r) => r.decision!.rejection)).toEqual(['BAD_SIGNATURE', 'NOT_AGENT']);
  });
  it('revoked mandate fails closed', () => expect(lastDecision('revoked').rejection).toBe('MANDATE_REVOKED'));
});

describe('UI render (guest mode, no wallet)', () => {
  const html = renderToStaticMarkup(createElement(App));
  it('renders brand, guest mode and honest offline label', () => {
    expect(html).toContain('AI4 Veiled Mandate');
    expect(html).toContain('THE SINGULANT');
    expect(html).toContain('Guest mode');
    expect(html).toContain('Offline simulation');
    expect(html).toContain('Honest limits');
  });
  it('renders every preset scenario button and the before/after comparison', () => {
    for (const s of SCENARIOS) expect(html).toContain(s.title.replace(/·/g, '·'));
    expect(html).toContain('BEFORE');
    expect(html).toContain('AFTER');
    expect(html).toContain('Public observer');
  });
  it('uses the public brand names', () => {
    expect(html).toContain('THE SINGULANT');
    expect(html).toContain('AI4 Veiled Mandate');
    expect(html).toContain('The Singulant');
  });
});

// Role-specific rendering: server-render the app with a chosen initial view via props.
function renderAs(role: 'observer' | 'payee' | 'agent' | 'principal', scenarioId: string, payeeView?: string) {
  return renderToStaticMarkup(createElement(App, { initialRole: role, initialScenarioId: scenarioId, initialPayeeView: payeeView }));
}

function veiledColumn(html: string) {
  const start = html.indexOf('AFTER');
  const end = html.indexOf('3 · What stays encrypted');
  return html.slice(start, end);
}

describe('role views do not leak the verdict or other vendors amounts', () => {
  it('public observer never sees "Last decision: <verdict>" next to VERDICT ENCRYPTED', async () => {
    for (const id of ['allowed', 'over-cap', 'split', 'approval']) {
      const col = veiledColumn(renderAs('observer', id));
      expect(col).toContain('VERDICT ENCRYPTED');
      expect(col).toContain('Last decision: verdict encrypted for this view');
      expect(col).not.toMatch(/Last decision: (ALLOW|HOLD|BLOCK)/);
    }
  });
  it('principal and agent, who can decrypt the verdict, still see it', async () => {
    expect(veiledColumn(renderAs('principal', 'over-cap'))).toMatch(/Last decision: BLOCK/);
    expect(veiledColumn(renderAs('agent', 'over-cap'))).toMatch(/Last decision: BLOCK/);
  });
  it('public rejections stay visible to the observer', async () => {
    expect(veiledColumn(renderAs('observer', 'replay'))).toContain('Last decision: REJECTED (NONCE_USED)');
  });
  it('payee view shows only the amounts received by the selected vendor', async () => {
    const a = veiledColumn(renderAs('payee', 'daily', 'Vendor A (cloud APIs)'));
    const b = veiledColumn(renderAs('payee', 'daily', 'Vendor B (data feeds)'));
    // daily scenario: approved 50 payments alternate Vendor A, B, A, B, A, then Vendor B 10 (BLOCK, sent 0), then Vendor B 10
    expect(a).toContain('Vendor A decrypts received: 50');
    expect(a).not.toContain('Vendor B decrypts received');
    expect(a).toContain('paid to Vendor B (data feeds): received amount encrypted for this vendor');
    expect(b).toContain('Vendor B decrypts received: 50');
    expect(b).not.toContain('Vendor A decrypts received');
    expect(b).toContain('paid to Vendor A (cloud APIs): received amount encrypted for this vendor');
    expect(a).not.toMatch(/Last decision: (ALLOW|HOLD|BLOCK)/);
  });
  it('principal view does not claim the receipt stores the requested amount', async () => {
    const col = veiledColumn(renderAs('principal', 'over-cap'));
    expect(col).toContain('principal decrypts receipt: BLOCK · sent 0');
    expect(col).toContain('the on-chain receipt does not store the requested amount');
    expect(col).not.toContain('principal decrypts: BLOCK · requested');
  });
});
