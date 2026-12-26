# AI4 Veiled Mandate: demo narration script

**Brand:** The Singulant · AI⁴
**Voice:** OpenAI TTS `tts-1-hd`, voice `onyx` (digital male voiceover), loudness-normalized to -16 LUFS
**Target:** 2:30–2:45, hard cap 3:00 · 1920x1080 H.264 + AAC
**Honesty:** the walkthrough is the local guest-mode web UI ("Offline simulation", TypeScript mirror of the contract rules). Contract behavior is verified locally with the Hardhat + Zama FHEVM mock suite, which simulates FHEVM semantics. BSC testnet deployment is staged, not yet run.

| # | Beat | Visual |
| --- | --- | --- |
| 1 | Title | Title card: AI4 Veiled Mandate · The Singulant · AI⁴ |
| 2 | Problem | Problem card: public caps leak treasury limits |
| 3 | Solution | Solution card: encrypted Rulebook mandate, ALLOW / HOLD / BLOCK |
| 4 | Console intro + encrypted mandate | Web UI top: guest-mode pills, mandate panel, veiled storage as handles |
| 5 | ALLOW | Scenario "Allowed payment · 40 to Vendor A", observer view, then Principal view |
| 6 | BLOCK | Scenario "Over per-payment cap · 150", Principal view |
| 7 | HOLD | Scenario "Split payments · 30 + 30 + 30", Principal view |
| 8 | Approval + attacks | "Principal approval · 80 invoice", then "Attack · replay signed request" |
| 9 | Audit receipts | Receipts card built from `reports/local-demo-run.json` (local FHEVM mock) |
| 10 | Disclosure | Web UI section 3: disclosure matrix |
| 11 | Architecture, tests, gas, status | Architecture card |
| 12 | Close | Closing card |

---

## 1 · Title

AI4 Veiled Mandate, by The Singulant.

## 2 · Problem

Autonomous agents are starting to pay on-chain. But on a public chain, an agent's treasury limits and spending policy are visible to everyone, who can push the agent right up to its limits.

## 3 · Solution

AI4 Veiled Mandate keeps that policy encrypted. With Zama's FHEVM, the principal stores the caps and approval threshold as encrypted euint64 values: confidential onchain finance on BNB Chain. The vault checks each signed request on ciphertexts and returns allow, hold, or block, while the treasury limits stay hidden.

## 4 · Console intro + encrypted mandate

Here is the running web console in guest mode: no wallet, no login, and an offline simulation, as the page says. The mandate for procurement dot ai4 sets a per-payment cap of one hundred, a daily cap of two hundred fifty, and an approval threshold of sixty. On-chain, these limits are stored only as ciphertext handles.

## 5 · ALLOW

First, an allowed payment: forty to Vendor A. The plaintext baseline on the left publishes the amounts and the verdict, allow. A public observer on the right sees only handles, and an encrypted verdict. The principal view decrypts it: allow, sent forty.

## 6 · BLOCK

Next, one hundred fifty, over the per-payment cap. It does not revert, which would hint at the limit. It settles as an encrypted zero, and the principal decrypts: block.

## 7 · HOLD

Now split payments: thirty, plus thirty, plus thirty, to one vendor. The third pushes that vendor's running total over the encrypted approval threshold, so the verdict is hold. A hold is final. To pay the invoice, the principal approves a new request ID, bound to that vendor and an encrypted maximum amount, and the agent submits a new request referencing the approved request ID.

## 8 · Approval + attacks

With approval, a held eighty invoice goes through as allow. And public-fact attacks fail closed: a replayed signed request is rejected, because its nonce was already used.

## 9 · Audit receipts

Every settled decision writes an on-chain audit receipt, committing to the agent's signed request, with handles for the amount sent and the verdict. These receipts are from the local Zama FHEVM mock run. An auditor can tie each decision to the exact signed request, without any amount or limit becoming public.

## 10 · Disclosure

The disclosure matrix shows what stays encrypted, and who can decrypt it. Only the principal and an optional auditor can read the limits and spend.

## 11 · Architecture, tests, gas, status

The stack: Zama FHEVM contracts, a TypeScript policy mirror, and this React console. Sixty-nine of sixty-nine tests pass on the local Zama FHEVM mock. There, veiled payments used about 3.59 million gas for allow, 3.37 million for hold, and 3.31 million for block: a gap that may hint whether a payment went through, but not the amounts or limits. BSC testnet deployment is staged, pending approval. Prior work is disclosed in the repository.

## 12 · Close

AI4 Veiled Mandate. Private budgets for agents that pay. From The Singulant.
