# Prior work disclosure

AI4 Veiled Mandate is a new codebase written for the BNB Chain Privacy Hackathon (Zama "Confidential Onchain Finance" track). It is branded under **The Singulant / AI⁴**.

Earlier AI⁴ work that overlaps in *concept* is disclosed here. **No code, modules, receipt formats, test harnesses or documentation were copied from either project.**

| Prior project | What it is | Relation to this entry |
| --- | --- | --- |
| `ai4-mandate-guard` (private; Qatom Trust Layer Lab sprint) | Off-chain Python "Bounded Spend" gate: principal-signed mandates (per-purchase cap, daily cap, approval threshold, split-purchase rule), fail-closed enforcement, hash-chained receipts, offline proof verification. No blockchain contracts, no FHE, no confidentiality layer. | Source of the *mandate vocabulary* (caps, UTC daily window, approval threshold, split-payment rule, revocation, fail-closed). Design reference only. |
| `ai4-agentid-payguard` (private; AI4 Agent ID Bridge, scoped Dec 2026) | Plaintext BNB Chain Solidity contract that verifies an EIP-712 `.ai4` spending mandate (agent, pinned recipients, per-payment and UTC daily caps, expiry, revocation) and releases a bounded ERC-20 payment. Never submitted to a hackathon. | Closest prior AI⁴ work: mandate enforcement on BNB Chain, but with plaintext limits and amounts. Not forked. The demo-only `PlainMandateVault` baseline was written fresh and kept minimal. |

## What is new in AI4 Veiled Mandate

- **Confidentiality of the policy itself.** Per-payment cap, daily cap, approval threshold, daily spend and vault balance are stored on-chain only as Zama FHE ciphertexts (`euint64`).
- **Encrypted amounts.** The agent submits an encrypted payment amount; the agent's EIP-712 signature binds the ciphertext handle, so the amount cannot be swapped after signing.
- **Zero-on-failure settlement.** Secret-dependent failures (over cap, over daily cap, insufficient balance, needs approval) never revert; they settle as an encrypted zero, so revert data does not reveal the limits.
- **Encrypted verdicts.** ALLOW / HOLD / BLOCK is stored and emitted as an encrypted `euint8`, decryptable by the principal, the agent and an optional auditor.
- **Encrypted split-payment detection.** Per-payee cumulative daily totals are tracked as ciphertexts and compared with the encrypted approval threshold (HOLD).
- **Principal approval override** for a specific `requestId`, which cannot bypass hard caps.
- **Payee selective disclosure.** The payee can decrypt only the amount it received, via the ERC-7984 transfer ACL.
- **Before/after leakage comparison** against a plaintext baseline vault.
