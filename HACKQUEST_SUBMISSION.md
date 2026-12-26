# AI4 Veiled Mandate: HackQuest Submission Package

**Brand:** The Singulant · AI⁴
**Hackathon:** BNB Chain Privacy Hackathon
**Track:** Zama, "Confidential Onchain Finance"
**Deadline:** Fri Jan 15, 2027, 3:59 PM PT
**HackQuest page:** https://hackquest.io/en/hackathons/BNB-Privacy-Hackathon
**Demo video (Unlisted):** https://youtu.be/LYkIIo4ZIBg
**Public repo:** https://github.com/TheSingulant/ai4-veiled-mandate
**Live web demo:** https://thesingulant.github.io/ai4-veiled-mandate/
**Package status (Thu Dec 24, 2026):** public repo and GitHub Pages demo are live. **Contracts are live on BSC testnet (chain 97)** as of Dec 26, 2026 (addresses below), but the full multi-role scenario run has not been executed yet; **not** submitted on HackQuest. Each of those steps needs the owner's approval.

---

## 1. Project Name

**AI4 Veiled Mandate**

## 2. One-Line Tagline

Give your AI agent a budget on BNB Chain without publishing the budget.

## 3. Track Selection

**Zama: Confidential Onchain Finance.** The project uses Zama FHEVM on BNB Chain to keep an agent's spending policy and treasury limits encrypted on-chain while the contract still enforces them. Payouts use confidential cUSDC (ERC-7984).

## 4. Problem

Autonomous agents are starting to pay on-chain. On a public chain, the agent's treasury limits and spending policy (per-payment cap, daily cap, approval threshold, daily spend, balance) are visible to everyone. Counterparties and attackers can read exactly how much an agent can be pushed to spend, watch daily treasury activity, and see why a payment failed. A revert reason or a public verdict leaks the policy even when the payment itself is small.

## 5. Solution

AI4 Veiled Mandate lets a principal fund an AI agent vault in confidential cUSDC and set an **encrypted** spending mandate: per-payment cap, daily cap and per-payee approval threshold, stored only as Zama FHE `euint64` ciphertexts.

- The `.ai4` agent signs an EIP-712 payment request whose encrypted amount is bound to the signature through the ciphertext handle.
- `AI4VeiledMandateVault` checks the request **on ciphertexts**: non-zero amount, per-payment cap, daily cap, balance, and the per-payee running total against the approval threshold.
- The verdict is **ALLOW**, **HOLD** (needs principal approval) or **BLOCK**, stored as an encrypted `euint8`.
- Secret-dependent failures do not revert, because a revert would hint at the limit. They settle as an **encrypted zero** via `FHE.select`.
- Public-fact failures (replay, forged signature, wrong caller, tampered request, payee not allowlisted, expired or revoked mandate) revert and are visible. They reveal nothing secret.
- Every settled decision writes an on-chain audit receipt that commits to the agent's signed request, with handles for the amount sent and the verdict. The principal, the agent and an optional auditor can decrypt; the public sees only handles.

## 6. Technical Architecture

| Layer | What it does |
| --- | --- |
| **Contracts (Zama FHEVM, Solidity 0.8.27)** | `contracts/AI4VeiledMandateVault.sol` (555 lines): encrypted mandate (`euint64` per-payment cap, daily cap, approval threshold, spent today, balance; per-payee daily spend), EIP-712 signed requests with nonces and requestIds, `FHE.fromExternal` input proofs, `FHE.select` zero-on-failure settlement, encrypted `euint8` verdict, receipts, principal approve / revoke / restore, optional auditor ACL, ERC-7984 confidential payouts. `contracts/PlainMandateVault.sol` is a demo-only plaintext baseline for the before/after comparison. |
| **Policy engine (TypeScript mirror)** | `shared/mandate-policy.ts` mirrors the contract decision procedure. It drives the guest-mode web console. Its 2,000 randomized attempts are property tests of the TypeScript policy model itself (not contract differential tests); the Solidity contracts are tested separately on the Hardhat + Zama FHEVM mock, and the plaintext baseline is compared with the veiled vault on scripted scenarios. |
| **Web console (React + Vite)** | `web/`: no-login guest mode, labelled **"Offline simulation"**. Scenario picker (allowed, over cap, split payments, principal approval, replay and other attacks), role switcher (public observer / payee / agent / principal) for the before-vs-after view, disclosure matrix, honest limits. Its handles are illustrative placeholders, not real FHE ciphertexts. |
| **Reports** | `npm run demo:local` runs the scripted scenarios on both vaults on the local FHEVM mock and writes `reports/leakage-report.md` and `reports/local-demo-run.json`. |

**Flow:** Principal `createMandate` → `setLimits` (three encrypted limits + input proof) → `setPayeeAllowed` → `fundAgent` (after `cUSDC.setOperator`). Agent signs `PaymentRequest(agentId, agent, payee, amountHandle, requestId, nonce, expiry)`. `pay(...)` runs public-fact checks, evaluates the encrypted limits, transfers the amount or an encrypted zero, and emits the receipt.

**Verdicts**

| Verdict | Meaning | Funds moved |
| --- | --- | --- |
| ALLOW | Within all limits, or approved by the principal | requested amount |
| HOLD | Per-payee cumulative total today exceeds the encrypted approval threshold | encrypted 0 |
| BLOCK | Over per-payment cap, over daily cap, insufficient balance, or zero amount | encrypted 0 |
| REJECTED (revert) | Public-fact failure | none |

## 7. Verification Status (honest)

| Item | Status |
| --- | --- |
| Test suite | **88 / 88 passing**: 51 contract tests on the local Hardhat chain with the Zama FHEVM mock + 20 TypeScript policy-model tests + 17 web tests. Typechecks pass. Vite production build succeeds. Re-run Dec 25, 2026 after review fixes. |
| Web demo | Runs locally in guest mode as an **offline simulation** (TypeScript mirror). It is not connected to a chain. |
| Real FHE execution | Verified **only** on the local Zama FHEVM mock. |
| BSC testnet (chain 97) | **Deployed.** `AI4VeiledMandateVault` [`0x976dd9317D468A595B90518a093B584a886B4d2f`](https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f), deploy tx [`0xeb44015a…`](https://testnet.bscscan.com/tx/0xeb44015acedd38f5fdfe47dc04cd459db29a5f1a5f60b058eb121ad1d05ba9df); `PlainMandateVault` [`0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A`](https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A), deploy tx [`0x96859eca…`](https://testnet.bscscan.com/tx/0x96859ecad38a6498eefe0c6d6c0ae7f096770619bccb665f2dd531b591b0699c). Both receipts status `0x1`. Scenario transactions (ALLOW / BLOCK / HOLD) not yet run; FHE payment gas and latency on chain 97 are unmeasured. |
| Local deploy record | `deployments/31337.json` (local chain only). |

**Gas note (local FHEVM mock):** a veiled `pay` used about **3.59M gas for ALLOW, 3.37M for HOLD and 3.31M for BLOCK**, against about 0.1M to 0.2M for the plaintext baseline. Every outcome, including HOLD and BLOCK, calls the token's `confidentialTransfer` (with an encrypted zero on policy failure), so the gap is not simply a real transfer happening; it comes from data-dependent differences inside the confidential token and FHE operations. An observer who studies gas may infer **whether** a payment went through, but not the amounts or limits. Whether the gap persists on BSC testnet still needs measuring.

## 8. Honest Limits

- Deployed on BSC testnet (chain 97), but no scenario transactions have run there yet; FHE payment gas and latency on chain 97 are unmeasured.
- Gas side channel as described above.
- Payee addresses, agent address, timing, nonces and number of attempts are public. A payee learns the amount it received.
- Public-fact failures revert and are visible; secret-dependent failures settle as encrypted zero.
- A HOLD is final and consumes its nonce and requestId. To pay the invoice afterwards, the agent creates a new request with a fresh nonce and a fresh requestId; the principal approves that new requestId, and the agent then submits the new request referencing the approved `requestId`.
- The `.ai4` name is a lookup anchor only (`agentId = keccak256(name)`). There is no on-chain `.ai4` resolver integration yet.
- The agent is scripted. No language model is involved.
- The web demo is an offline simulation with illustrative handles.

## 9. Prior Work Disclosure

Full text: [`PRIOR_WORK.md`](PRIOR_WORK.md). This is a fresh codebase. Two earlier AI⁴ projects overlap in concept; **no code was copied from either**:

- **`ai4-mandate-guard`** (private, Qatom Trust Layer Lab): off-chain Python bounded-spend gate with principal-signed mandates, caps, daily window, approval threshold, split-purchase rule, fail-closed enforcement and hash-chained receipts. No chain contracts, no FHE, no confidentiality.
- **`ai4-agentid-payguard`** (private, AI4 Agent ID Bridge): a **plaintext** BNB Chain contract that verifies an EIP-712 `.ai4` spending mandate and releases a bounded ERC-20 payment.

New here: encrypted limits and amounts, zero-on-failure settlement, encrypted verdicts, encrypted split-payment detection, principal approval override, payee selective disclosure, and the before/after leakage comparison.

## 10. Demo Video

**YouTube (Unlisted, The Singulant):** https://youtu.be/LYkIIo4ZIBg

**File:** [`demo/ai4-veiled-mandate-demo.mp4`](demo/ai4-veiled-mandate-demo.mp4): 1920x1080, H.264 High + AAC, 25 fps, 2:44.7, loudness -16 LUFS.
**Voice:** OpenAI TTS `tts-1-hd`, voice `onyx` (digital male voiceover).
**Script:** [`demo/script.md`](demo/script.md).

| Time | Beat | Visual |
| --- | --- | --- |
| 0:00 | Title | Title card, The Singulant · AI⁴ |
| 0:03 | Problem: public chains publish an agent's treasury limits and spending policy | Problem card |
| 0:14 | Solution: encrypted mandate on Zama FHEVM, ALLOW / HOLD / BLOCK | Solution card |
| 0:34 | Guest-mode console, encrypted mandate (cap 100, daily 250, threshold 60) stored as handles | Web UI |
| 0:53 | ALLOW: 40 to Vendor A, observer sees handles, principal decrypts ALLOW | Web UI |
| 1:09 | BLOCK: 150 over per-payment cap settles as encrypted zero | Web UI |
| 1:19 | HOLD: split 30 + 30 + 30 crosses the encrypted approval threshold | Web UI |
| 1:32 | Principal approval lets a held 80 invoice through; replayed request rejected | Web UI |
| 1:42 | Verifiable audit receipts from the local FHEVM mock run | Receipts card |
| 2:01 | Disclosure matrix: what stays encrypted and who can decrypt | Web UI |
| 2:10 | Architecture, 69/69 tests, local mock gas, BSC testnet staged, prior work | Architecture card |
| 2:38 | Close: private budgets for agents that pay | Closing card |

The walkthrough shows the local guest-mode simulation. The video says so on screen ("Offline simulation") and in narration, and states that BSC testnet deployment is staged, pending approval.

## 11. Suggested HackQuest Form Text

**Project name:** AI4 Veiled Mandate

**Tagline:** Give your AI agent a budget on BNB Chain without publishing the budget.

**Short description:**
AI4 Veiled Mandate by The Singulant lets a principal give an AI agent a spending budget on BNB Chain without publishing it. The per-payment cap, daily cap and per-payee approval threshold are stored on-chain only as Zama FHEVM `euint64` ciphertexts, and payouts use confidential cUSDC (ERC-7984). The agent signs EIP-712 payment requests with an encrypted amount. The vault checks each request on ciphertexts and returns an encrypted ALLOW, HOLD or BLOCK verdict. Policy failures settle as an encrypted zero instead of reverting, so revert data cannot reveal the limits. Every decision writes an audit receipt that commits to the agent's signed request. 88/88 automated tests pass (51 contract tests on the local Zama FHEVM mock, 20 policy-model tests, 17 web tests). The web console runs in guest mode as an offline simulation. The contracts are live on BSC testnet (chain 97): AI4VeiledMandateVault 0x976dd9317D468A595B90518a093B584a886B4d2f and PlainMandateVault 0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A.

**Track:** Zama: Confidential Onchain Finance

**Built with:** Zama FHEVM (`@fhevm/solidity` 0.14.9), OpenZeppelin Confidential Contracts (ERC-7984), Hardhat 3, TypeScript, React, Vite, BNB Smart Chain (testnet target).

## 12. BSC Testnet Deploy & Submit Runbook (for Dec 26–27, only after approval)

> Do not run the deploy, push, or submit steps without the owner's explicit approval. Deploying spends testnet gas from the deployer wallet.

### 12.1 Pre-flight (offline, no funds)

```bash
cd /workspace/ai4-veiled-mandate
npm install --legacy-peer-deps      # only if node_modules is missing
npm --prefix web install            # only if web/node_modules is missing
npm test                            # expect 51 contract + 20 policy + 17 web = 88 passing, typechecks OK, "✓ built"
npm run demo:local                  # refreshes reports/leakage-report.md
```

### 12.2 Wallet and gas (owner action)

1. Use a dedicated deployer wallet for testnet only. Never paste a mainnet key.
2. Fund it with test BNB from the official BNB Chain testnet faucet: https://www.bnbchain.org/en/testnet-faucet
3. Budget: each veiled `pay` used about 3.3M to 3.6M gas on the local mock, and deployment writes two contracts. Keep at least ~0.1 tBNB so a full scripted scenario run has room. Testnet gas is free faucet funds, but confirm the balance before deploying.
4. Store the key outside the repo and export it as the `DEPLOYER_PRIVATE_KEY` environment variable in the shell for the session only (the Hardhat network config and `scripts/testnet-scenarios.ts` read `DEPLOYER_PRIVATE_KEY` from the environment; the scenario runner also accepts `DEPLOYER_KEY_FILE`, and `AGENT_PRIVATE_KEY` / `AGENT_KEY_FILE` for the scripted agent). The Hardhat keystore is not wired into this configuration. Optional: `BSCSCAN_API_KEY` for verification, `BSC_TESTNET_RPC_URL` to override the default RPC `https://data-seed-prebsc-1-s1.bnbchain.org:8545`.

### 12.3 One-command deploy

**Important:** `scripts/deploy.ts` picks its network from `VEILED_NETWORK`, **not** from `--network`. Without `VEILED_NETWORK=bscTestnet` it deploys to the local simulated chain. The header comment in the script that shows `--network bscTestnet` is misleading.

```bash
VEILED_NETWORK=bscTestnet DEPLOYER_PRIVATE_KEY="$DEPLOYER_PRIVATE_KEY" npx hardhat run scripts/deploy.ts
```

Expected: printed JSON with `"chainId": 97`, written to `deployments/97.json`, containing `veiledMandateVault` and `plainMandateVault`. On chain 97 the script uses Zama's official mocks:
- cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`
- USDCMock `0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc`

Check: if the output says `"chainId": 31337`, the deploy went to the local chain. Re-run with `VEILED_NETWORK=bscTestnet`.

Optional verification (if supported by the installed verify plugin):

```bash
npx hardhat verify --network bscTestnet <veiledMandateVault> 0xbD875FBC6048461f703691793049Da082CeF9e78
npx hardhat verify --network bscTestnet <plainMandateVault> 0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc
```

### 12.4 After deploy

1. Record testnet gas for ALLOW, HOLD and BLOCK from real transactions, and update the gas note honestly (local mock numbers stay labelled as local).
2. Update the "Deployed addresses" table in `README.md` and the status lines in this file and the README.
3. `scripts/testnet-scenarios.ts` is the BSC testnet scenario runner (setup, ALLOW, BLOCK, split-payment HOLD). Run it with `VEILED_NETWORK=bscTestnet npx hardhat run scripts/testnet-scenarios.ts` after `deployments/97.json` exists. It writes `reports/bsc-testnet-deployment.json`, separating verified on-chain transaction receipts from expected off-chain verdicts (encrypted outcomes still need authorized decryption to be verified). `scripts/demo-local.ts` remains the local runner.

### 12.5 Publish and submit (owner approval required)

1. Create the public GitHub repo under The Singulant and push. Confirm no personal legal name appears anywhere (`rg -i` the name across the repo, excluding `node_modules`).
2. Host the web console (static `web/dist` from `npm run build:web`) or link the repo instructions.
3. ~~Upload the demo video~~ Done: Unlisted at https://youtu.be/LYkIIo4ZIBg. Confirm it is still reachable before submitting (Unlisted links work for anyone who has them).
4. On HackQuest, fill the form with section 11, plus repo link, demo link, video link, testnet contract addresses and `PRIOR_WORK.md` disclosure. Submit before **Fri Jan 15, 2027, 3:59 PM PT**.

## 13. Remaining Steps to Ship

| # | Step | Needs approval? |
| --- | --- | --- |
| 1 | Owner reviews the demo video and this package | Review only |
| 2 | Fund testnet deployer from faucet; deploy with `VEILED_NETWORK=bscTestnet` | Yes (deploy / gas) |
| 3 | Measure testnet gas, optionally verify contracts, update README addresses and status | Yes for on-chain actions |
| 4 | Push public repo under The Singulant; host web console | Yes (push) |
| 5 | Upload video to YouTube | Done: Unlisted https://youtu.be/LYkIIo4ZIBg |
| 6 | Submit on HackQuest before Jan 15, 2027, 3:59 PM PT | Yes (submit) |

## 14. HackQuest Field-by-Field Readiness (checked Thu Dec 24, 2026)

Source: live HackQuest page https://hackquest.io/en/hackathons/BNB-Privacy-Hackathon and the BNB Chain announcement. Deadline unchanged: **Jan 15, 2027, 23:59 UTC = Fri Jan 15, 2027, 3:59 PM PT**. Judging ends Jan 22, 2027, 23:59 UTC.

HackQuest requires four links plus a single-choice track. The Zama track additionally asks for a functioning BSC testnet deployment, a live web demo, contract + frontend code with documentation, a video of up to three minutes, and an X thread or article. No pitch deck is requested.

| Field | Required by | Status | What's left |
| --- | --- | --- | --- |
| Project name, tagline, description | HackQuest | Ready (section 11) | Nothing |
| Track: Zama, Confidential Onchain Finance | HackQuest (single choice) | Ready | Select Zama on the form |
| Codebase URL | HackQuest | Ready | https://github.com/TheSingulant/ai4-veiled-mandate (public) |
| App website URL | HackQuest + Zama live web demo | Ready (hosted) | https://thesingulant.github.io/ai4-veiled-mandate/ returns HTTP 200 and renders. It is the guest-mode offline simulation. The contracts are live on BSC testnet (chain 97): [0x976dd9317D468A595B90518a093B584a886B4d2f](https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f) and [0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A](https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A). The full scenario run on testnet is still pending |
| Video pitch URL | HackQuest + Zama (≤ 3:00) | Ready | https://youtu.be/LYkIIo4ZIBg (Unlisted, 2:45, The Singulant) |
| X post / thread URL | HackQuest + Zama | Ready | https://x.com/SingulantChain/status/2136679386912837923 |
| BSC testnet deployment (addresses, tx hashes) | Zama | Deployed; scenarios pending | Live on chain 97. AI4VeiledMandateVault: [0x976dd9317D468A595B90518a093B584a886B4d2f](https://testnet.bscscan.com/address/0x976dd9317D468A595B90518a093B584a886B4d2f), tx [0xeb44015acedd38f5fdfe47dc04cd459db29a5f1a5f60b058eb121ad1d05ba9df](https://testnet.bscscan.com/tx/0xeb44015acedd38f5fdfe47dc04cd459db29a5f1a5f60b058eb121ad1d05ba9df). PlainMandateVault: [0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A](https://testnet.bscscan.com/address/0xa2C975F2347d900edb09b4dfc3C2bF6738C55A1A), tx [0x96859ecad38a6498eefe0c6d6c0ae7f096770619bccb665f2dd531b591b0699c](https://testnet.bscscan.com/tx/0x96859ecad38a6498eefe0c6d6c0ae7f096770619bccb665f2dd531b591b0699c). Deployed from `0xAFf7b9D36C1d174E64FB54E98Ae7315D29A7e882` for 0.000439645 tBNB total at 0.1 gwei; 0.000560355 tBNB remains. `scripts/testnet-scenarios.ts` has not run: it tops the agent up to 0.02 tBNB, so it needs more tBNB (about 0.003 tBNB more for a trimmed run) |
| Prior-work disclosure | Recommended | Ready | `PRIOR_WORK.md` |
| Pitch deck / slides | Not requested | n/a | None needed |
| HackQuest registration | Required to submit | Unverified | Confirm the Singulant HackQuest account is registered |

### X post (published by @SingulantChain: https://x.com/SingulantChain/status/2136679386912837923)

> Introducing AI4 Veiled Mandate by The Singulant · AI⁴.
>
> Give your AI agent a budget on BNB Chain without publishing the budget. Spending caps, daily limits and approval thresholds stay encrypted on-chain with Zama FHE, and payouts use confidential cUSDC.
>
> Policy failures settle as an encrypted zero instead of reverting, and every decision writes an audit receipt.
>
> Demo: https://youtu.be/LYkIIo4ZIBg
> Built for the BNB Chain Privacy Hackathon, Zama Confidential Onchain Finance track.
