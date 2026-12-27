<p align="center">
  <img src="docs/assets/banner.png" alt="AI4 Veiled Mandate: Confidential Agent Spending Vault on BNB Chain + Zama FHEVM" width="100%">
</p>

# AI4 Veiled Mandate

<p align="center">
  <a href="https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f"><img alt="Live on BSC Testnet (chain 97)" src="https://img.shields.io/badge/Live-BSC%20Testnet%20(chain%2097)-F0B90B?style=for-the-badge&logo=binance&logoColor=white"></a>
  <img alt="88/88 tests passing" src="https://img.shields.io/badge/Tests-88%2F88%20passing-2ea44f?style=for-the-badge&logo=checkmarx&logoColor=white">
  <img alt="Zama FHEVM" src="https://img.shields.io/badge/Zama-FHEVM%20%2B%20ERC--7984-6f42c1?style=for-the-badge">
  <a href="https://thesingulant.github.io/ai4-veiled-mandate/"><img alt="Live demo" src="https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0a66c2?style=for-the-badge&logo=githubpages&logoColor=white"></a>
  <a href="https://youtu.be/LYkIIo4ZIBg"><img alt="Demo video" src="https://img.shields.io/badge/Demo%20Video-YouTube-ff0000?style=for-the-badge&logo=youtube&logoColor=white"></a>
</p>

<p align="center">
  <b><a href="https://thesingulant.github.io/ai4-veiled-mandate/">Live demo</a></b> ·
  <b><a href="https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f">AI4VeiledMandateVault on BscScan</a></b> ·
  <b><a href="https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A">PlainMandateVault on BscScan</a></b> ·
  <b><a href="https://youtu.be/LYkIIo4ZIBg">Demo video (2:45)</a></b>
</p>

**The Singulant · AI⁴**: give your AI agent a budget on BNB Chain without publishing the budget.

Entry for the **BNB Chain Privacy Hackathon**, Zama **"Confidential Onchain Finance"** track (closes Fri Jan 15, 2027, 3:59 PM PT).

A principal funds an AI agent vault in confidential cUSDC (ERC-7984) and sets an **encrypted** Rulebook spending mandate: per-payment cap, daily cap and per-payee approval threshold. The `.ai4` agent signs EIP-712 payment requests with an encrypted amount. The vault checks the request **on ciphertexts** with Zama FHE and settles policy failures as an **encrypted zero** instead of reverting. Every decision emits a receipt that commits to the agent's signed request. The verdict (**ALLOW / HOLD / BLOCK**) is itself encrypted.

> **Demo video (Unlisted, The Singulant on YouTube):** https://youtu.be/LYkIIo4ZIBg (2:45, digital male voiceover)  
> **Live web demo:** https://thesingulant.github.io/ai4-veiled-mandate/  
> **Source:** https://github.com/TheSingulant/ai4-veiled-mandate

> **Status (Dec 24, 2026):** source is public at https://github.com/TheSingulant/ai4-veiled-mandate and the guest-mode web demo is live at https://thesingulant.github.io/ai4-veiled-mandate/. **Contracts are live on BSC testnet (chain 97)** as of Dec 26, 2026: `AI4VeiledMandateVault` at [`0x976dd9317D468A595B90518a093B584a886B4d2f`](https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f) and `PlainMandateVault` at [`0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A`](https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A) (see [Deployed addresses](#deployed-addresses)). Tests run on the local Hardhat chain with the Zama FHEVM mock. The full multi-role `scripts/testnet-scenarios.ts` run (ALLOW / BLOCK / HOLD) has **not** run yet; it still needs more tBNB for gas. The web demo is a no-login guest mode driven by a TypeScript mirror of the contract rules and is labelled "Offline simulation".

## Architecture

```mermaid
flowchart LR
  P0["Principal<br/>creates mandate, sets encrypted limits,<br/>funds vault, approves held requests"]
  A[".ai4 Agent (scripted)<br/>signs EIP-712 PaymentRequest<br/>with encrypted amount handle"]
  G{"Public-fact checks<br/>caller, allowlist, expiry,<br/>nonce, signature"}
  V["AI4VeiledMandateVault<br/>Zama FHEVM on BNB Chain<br/>encrypted caps, spend, approvals"]
  T["cUSDC (ERC-7984)<br/>confidential transfer<br/>encrypted 0 on policy failure"]
  R["Receipt<br/>encrypted verdict ALLOW / HOLD / BLOCK<br/>commits to signed request"]

  P0 -- "encrypted Rulebook mandate" --> V
  A -- "signed payment request" --> G
  G -- "pass" --> V
  G -- "fail: revert (REJECTED)" --> X["Public revert"]
  V -- "FHE checks on ciphertexts" --> T
  V --> R

  R --> VP["Principal view<br/>limits, spend, balance, verdict"]
  R --> VA["Agent view<br/>own outcome and sent amount"]
  R --> VY["Payee view<br/>own received amount only"]
  R --> VU["Auditor view (optional)<br/>scoped ACL"]
  R --> VO["Public observer view<br/>ciphertext handles only"]

  classDef enc fill:#1e1a33,stroke:#a78bfa,color:#e8f1fa;
  classDef pub fill:#0f1722,stroke:#22d3ee,color:#e8f1fa;
  class V,T,R enc;
  class A,G,P0 pub;
```

Role-scoped views are enforced by the Zama FHE access-control list (ACL): each stored handle is granted only to the roles in the [disclosure matrix](#disclosure-matrix). Nothing is made publicly decryptable.

## Visual walkthrough

Screenshots of the live guest-mode web demo ([GitHub Pages](https://thesingulant.github.io/ai4-veiled-mandate/)). It is an offline simulation driven by a TypeScript mirror of the contract rules; the handles shown are illustrative placeholders, not FHE ciphertexts.

| Principal view | Public observer view | Payee view (scoped disclosure) |
| --- | --- | --- |
| ![Principal view: active mandate and principal approval scenario](docs/assets/screen-principal.png) | ![Public observer view: encrypted handles and VERDICT ENCRYPTED](docs/assets/screen-observer-privacy.png) | ![Payee view: a vendor decrypts only the amounts it received](docs/assets/screen-auditor.png) |
| **Principal.** The active `procurement.ai4` mandate (per-payment cap 100, daily cap 250, approval threshold 60, 1,000 cUSDC funded) and the principal-approval scenario: an 80 invoice settles as HOLD, then a new approved request settles as ALLOW. The principal decrypts limits and receipts. | **Public observer.** The plaintext baseline leaks every amount and running total, while the veiled vault shows only ciphertext handles and **VERDICT ENCRYPTED** for every payment, including the HOLD. | **Payee (Vendor A).** The vendor decrypts only the 50 it received on its own payments; payments to Vendor B show "received amount encrypted for this vendor". Limits, verdicts and budget stay encrypted. The demo has no separate auditor toggle; the auditor's access is shown in the disclosure matrix. |

## Why confidentiality matters

A public spending cap tells every counterparty and attacker exactly how much an agent can be pushed to spend. A public daily spend reveals treasury activity. FHE hides both while the chain still enforces them.

## How it works

1. Principal calls `createMandate("procurement.ai4", agent, auditor, expiry)`, then `setLimits` with three encrypted limits in one input proof, then `setPayeeAllowed`, then `fundAgent` (principal first calls `cUSDC.setOperator(vault, until)`).
2. The scripted agent signs `PaymentRequest(agentId, agent, payee, amountHandle, requestId, nonce, expiry)`. `amountHandle` is the encrypted-input handle, which binds the signature to that ciphertext.
3. `pay(...)` runs public-fact checks that may revert: caller is the agent, mandate not revoked or expired, payee allowlisted, request matches the call, request not expired, nonce and requestId unused, signature valid.
4. It then evaluates on ciphertexts: `amount > 0`, `amount <= perPaymentCap`, `spentToday + amount <= dailyCap`, `amount <= balance`, and `payeeSpentToday + amount <= approvalThreshold` unless the principal approved this `requestId` for this payee and the encrypted amount is within the approved encrypted maximum (`approveRequest(agentId, requestId, payee, encMaxAmount, inputProof)`).
5. `FHE.select` turns a failed check into a transfer of 0. The verdict is `ALLOW` if something moved, `BLOCK` if a hard limit failed, otherwise `HOLD` (needs principal approval).
6. Access control: stored handles are readable by the contract, the principal and an optional auditor. The transferred amount is readable by the principal, the payee, the agent and the auditor. The verdict is readable by the principal, the agent and the auditor. Nothing is made publicly decryptable.

### Verdicts

| Verdict | Meaning | Funds moved |
| --- | --- | --- |
| ALLOW | Within all limits (or approved) | requested amount |
| HOLD | Per-payee cumulative total today exceeds the encrypted approval threshold | encrypted 0 |
| BLOCK | Over per-payment cap, over daily cap, insufficient balance, or zero amount | encrypted 0 |
| REJECTED (revert) | Public-fact failure: replay, forged signature, wrong caller, tampered request, payee not allowlisted, expired or revoked mandate | none |

### Disclosure matrix

| Data | Public observer | Payee | Agent | Principal | Auditor (optional) |
| --- | --- | --- | --- | --- | --- |
| Per-payment cap, daily cap, approval threshold | encrypted | encrypted | encrypted | decrypt | decrypt |
| Payment amount | encrypted | decrypts own received amount | knows (it chose it) | decrypt | decrypt |
| Daily spend / vault balance | encrypted | encrypted | encrypted | decrypt | decrypt |
| Verdict | encrypted | encrypted | decrypt | decrypt | decrypt |
| Agent, payee, timing, nonce, request digest | public | public | public | public | public |
| Allowlist, expiry, revocation, reverts | public | public | public | public | public |

## Repository layout

```
contracts/
  AI4VeiledMandateVault.sol   confidential mandate vault (Zama FHEVM, ERC-7984 payouts)
  PlainMandateVault.sol       demo-only plaintext baseline ("before")
  mocks/MockUSDC.sol          local 6-decimal ERC-20 stand-in for BSC testnet USDCMock
  mocks/MockCUSDC.sol         local ERC-7984 wrapper stand-in for BSC testnet cUSDCMock
shared/mandate-policy.ts      TypeScript mirror of the contract decision procedure
test/VeiledMandate.test.ts    Hardhat + Zama FHEVM mock contract tests
test/policy/                  policy-model tests (node:test via tsx)
scripts/deploy.ts             local deploy (testnet deploy needs VEILED_NETWORK=bscTestnet + key)
scripts/testnet-scenarios.ts  BSC testnet ALLOW / BLOCK / HOLD run -> reports/bsc-testnet-deployment.json
.env.example                  placeholder names for deploy settings (no secrets)
scripts/demo-local.ts         offline end-to-end run + leakage report
reports/                      generated local run + leakage report
web/                          React + Vite guest-mode demo (offline simulation)
docs/assets/                  README banner and web demo screenshots
PRIOR_WORK.md                 prior-work disclosure
LICENSE                       MIT
```

## Quick start (offline)

```bash
npm install --legacy-peer-deps
npm --prefix web install # web demo dependencies (needed by the web tests and web build inside npm test)
npm run compile
npm test                 # contracts (FHEVM mock) + policy model + web tests + typechecks + web build
npm run demo:local       # scripted scenarios on both vaults -> reports/leakage-report.md

npm --prefix web run dev # guest-mode demo at http://localhost:5173
```

`--legacy-peer-deps` is needed because `@openzeppelin/confidential-contracts@0.5.3` declares `@fhevm/solidity@0.11.1`, while this project uses `@fhevm/solidity@0.14.9` for BSC testnet (chain 97) support through `ZamaMultiChainConfig`. The contracts compile and all tests pass with this combination.

## Test results (local, Dec 24, 2026)

**88 / 88 passing**: 51 contract tests + 20 policy-model tests (both run by `hardhat test`, which reports 71 passing) + 17 web tests. Updated Dec 25, 2026 after the review fixes (approval binding, per-field ACL matrix, auditor rotation, role-view rendering). Typechecks pass and the Vite production build succeeds. `npm test` runs everything.

## Leakage report

`reports/leakage-report.md` is generated by `npm run demo:local`. It shows the plaintext baseline's limits and amounts next to the veiled vault's ciphertext handles, plus which roles could decrypt each result.

## Honest limits

- The vaults are deployed on BSC testnet (chain 97), but no mandate or payment transaction has been sent there yet. FHE gas and latency on chain 97 are unmeasured. On the local mock, a veiled `pay` used about 3.4M to 3.7M gas, against about 0.1M to 0.2M for the plaintext baseline.
- **Gas side channel:** on the local mock, settled outcomes used different amounts of gas (ALLOW about 3.71M, HOLD about 3.48M, BLOCK about 3.42M in `reports/leakage-report.md`). Every outcome, including HOLD and BLOCK, calls the token's `confidentialTransfer` (with an encrypted zero when the policy fails), so the gap is not simply "a transfer happened"; it comes from data-dependent differences inside the confidential token and FHE operations. An observer who studies gas may be able to infer whether a payment went through. Amounts and limits are not revealed by this. A controlled live FHEVM gas comparison on BSC testnet is still to be measured.
- Payee addresses, agent address, timing, nonces and number of attempts are public. A payee learns the amount it received.
- Public-fact failures revert and are visible. Secret-dependent failures settle as encrypted zero.
- A HOLD is final and consumes its nonce and requestId. To pay the invoice afterwards, the agent creates a new request with a fresh nonce and a fresh requestId; the principal approves that new requestId, and the agent then submits the new request referencing the approved `requestId`.
- The `.ai4` name is a lookup anchor only (`agentId = keccak256(name)`); spending authority comes from the principal-set mandate. There is no on-chain `.ai4` resolver integration yet.
- The agent is scripted. No language model is involved.
- The web demo is an offline simulation. Its handles are illustrative placeholders, not FHE ciphertexts.

## Threat model and auditor rotation

- **Hidden:** the per-payment cap, daily cap, approval threshold, daily spend, vault balance, per-payee daily totals, requested and transferred amounts, the approved maximum amount, and the verdict are stored only as FHE ciphertexts. Policy failures settle as an encrypted zero, so no revert reason reveals a limit.
- **Public:** the principal, agent and payee addresses, the `.ai4` name, timing, nonces, requestIds, request digests, the allowlist, expiry, revocation, public-fact reverts, the approved payee of an approval, and gas used.
- **Who decrypts what:** the principal and the current auditor can decrypt the mandate values. The principal, the agent and the auditor can decrypt the verdict. The transferred amount is decryptable by the principal, the agent, the auditor and the receiving payee. On the local mock, the receiving payee can also decrypt its own per-payee daily total, which it can already derive from the amounts it received. The per-field ACL matrix is tested for ALLOW, HOLD and BLOCK in `test/VeiledMandate.test.ts`.
- **Approvals:** a principal approval is bound to one requestId, one payee and an encrypted maximum amount. It does not apply to a different payee or to an amount above the maximum, and it never bypasses the hard limits.
- **Auditor rotation is prospective.** `setAuditor` emits `AuditorUpdated`. A newly assigned auditor gets the five current mandate handles and access to receipts, per-payee totals and approvals created after the assignment; earlier receipts are not shared automatically. Removing or replacing an auditor stops grants on future handles, but **FHE ACL permissions cannot be revoked**: a former auditor keeps the ability to decrypt every handle it was granted while assigned. Values written later use new handles that the former auditor cannot decrypt, but anything already disclosed stays disclosed.
- **Out of scope:** traffic analysis (timing, number of attempts), gas-pattern inference, and compromise of the principal's or agent's keys.

## Prior work

This is a fresh codebase. Two earlier AI⁴ projects overlap in concept and are disclosed here; **no code was copied from either**:

- **`ai4-mandate-guard`** (private, Qatom Trust Layer Lab): an off-chain Python bounded-spend gate with principal-signed mandates, caps, daily window, approval threshold, split-purchase rule, fail-closed enforcement and hash-chained receipts. No chain contracts, no FHE, no confidentiality.
- **`ai4-agentid-payguard`** (private, AI4 Agent ID Bridge): a **plaintext** BNB Chain contract that verifies an EIP-712 `.ai4` spending mandate and releases a bounded ERC-20 payment.

What is new here: encrypted limits and amounts, zero-on-failure settlement, encrypted verdicts, encrypted split-payment detection, principal approval override, payee selective disclosure, and the before/after leakage comparison. Details are in [PRIOR_WORK.md](PRIOR_WORK.md).

## BSC testnet deploy (contracts deployed Dec 26, 2026)

The deploy script takes its network from `VEILED_NETWORK`, not from `--network`:

```bash
cp .env.example .env        # optional; fill DEPLOYER_PRIVATE_KEY with a TESTNET-ONLY key, never commit it
VEILED_NETWORK=bscTestnet DEPLOYER_PRIVATE_KEY="$DEPLOYER_PRIVATE_KEY" npx hardhat run scripts/deploy.ts
```

Then run the testnet scenario runner, which mints USDCMock, wraps it into cUSDCMock, creates an encrypted mandate and sends real ALLOW, BLOCK and HOLD payments. It connects the vault to the Hardhat `bscTestnet` network (chain 97) and runs preflight checks (chain id, deployed bytecode, `vault.token()` equals the cUSDC address). It reads keys from `DEPLOYER_PRIVATE_KEY` or `DEPLOYER_KEY_FILE` (principal/deployer) and `AGENT_PRIVATE_KEY` or `AGENT_KEY_FILE` (agent; a fresh ephemeral key is generated if neither is set), never prints them, and writes `reports/bsc-testnet-deployment.json` with addresses, tx hashes, gas used and BscScan testnet links. The report separates verified on-chain transaction receipts from expected off-chain verdicts, which it does not decrypt or verify:

```bash
VEILED_NETWORK=bscTestnet npx hardhat run scripts/testnet-scenarios.ts
```

It writes `deployments/97.json` with both vault addresses, the deployer, and each deployment's transaction hash, block and gas used, plus BscScan testnet links. Check that the output shows `"chainId": 97`.

## Deployed addresses

| Network | Contract | Address |
| --- | --- | --- |
| BSC testnet (97) | AI4VeiledMandateVault | [`0x976dd9317D468A595B90518a093B584a886B4d2f`](https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f) |
| BSC testnet (97) | PlainMandateVault | [`0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A`](https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A) |
| BSC testnet (97) | cUSDCMock (Zama) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| BSC testnet (97) | USDCMock (Zama) | `0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc` |

Deployed Dec 26, 2026 from testnet-only deployer `0xAFf7b9D36C1d174E64FB54E98Ae7315D29A7e882` at the live gas price of 0.1 gwei:

| Contract | Deploy tx | Block | Gas used | Cost |
| --- | --- | --- | --- | --- |
| AI4VeiledMandateVault | [`0xeb44015acedd38f5fdfe47dc04cd459db29a5f1a5f60b058eb121ad1d05ba9df`](https://testnet.bscscan.com/tx/0xeb44015acedd38f5fdfe47dc04cd459db29a5f1a5f60b058eb121ad1d05ba9df) | 150752725 | 2,956,075 | 0.0002956075 tBNB |
| PlainMandateVault | [`0x96859ecad38a6498eefe0c6d6c0ae7f096770619bccb665f2dd531b591b0699c`](https://testnet.bscscan.com/tx/0x96859ecad38a6498eefe0c6d6c0ae7f096770619bccb665f2dd531b591b0699c) | 150752734 | 1,440,375 | 0.0001440375 tBNB |

Both receipts have status `0x1`, and `eth_getCode` returns bytecode for both addresses (12,965 and 6,339 bytes). `token()` returns the Zama cUSDCMock on the veiled vault and the USDCMock on the plain vault. Total deploy cost was 0.000439645 tBNB, leaving 0.000560355 tBNB on the deployer. The deploy record is `deployments/97.json` (gitignored, local only).

The full multi-role `scripts/testnet-scenarios.ts` run has **not** been executed on chain 97. As written, it first tops the scripted agent up to 0.02 tBNB for gas, which is more than the 0.000560355 tBNB left. Even with a smaller agent top-up, the setup steps plus five veiled payments (about 3.4M to 3.7M gas each on the local mock) would need more than the remaining balance. Roughly 0.003 tBNB more would cover a trimmed run; the unmodified runner needs the deployer to hold about 0.02 tBNB plus setup gas.

## License

MIT © 2026 The Singulant. See [LICENSE](LICENSE).
