# AI4 Veiled Mandate: observer leakage report (local Zama FHEVM mock)

Generated 2026-12-26T05:53:53.513Z on Hardhat in-process chain 31337 with Zama FHEVM mock (offline). Scripted agent; amounts in cUSDC/USDC units (6 decimals).

## Mandate storage as a public observer sees it

| Field | PlainMandateVault (before) | AI4VeiledMandateVault (after) |
| --- | --- | --- |
| Per-payment cap | 100 | `0x9ef4c4d54befb8bbc9b5958d6d2269f6d0aa06bcfc000000000000007a690500` (handle) |
| Daily cap | 250 | `0x867dc8634929a5250ce34b44b0ddd042a895965a26010000000000007a690500` (handle) |
| Approval threshold | 60 | `0x21dacd3802e4cf296b7c207c949e5fd3b9ecb2f0d9020000000000007a690500` (handle) |
| Spent today | 180 | `0x33adb150a7338f99ba20bd963272e848170d1f078fff0000000000007a690500` (handle) |
| Vault balance | 820 | `0xfd06daca26586291bae53c60ba4aef7b6a67584d70ff0000000000007a690500` (handle) |

## Per-payment events

| Scenario | Step | Before: public event data | After: public event data | Principal decrypts | Gas (plain / veiled) |
| --- | --- | --- | --- | --- | --- |
| allowed | Agent pays Vendor A 40 | requested 40, sent 40, verdict ALLOW, spent 40 | sent handle `0xd6c884172a…`, verdict handle `0x4abe631fda…` | ALLOW, sent 40; payee can decrypt: true; stranger can decrypt: false | 198141 / 3710706 |
| over-cap | Agent pays Vendor A 150 | requested 150, sent 0, verdict BLOCK, spent 40 | sent handle `0xe45d7b1a8c…`, verdict handle `0x7bf89aee95…` | BLOCK, sent 0; payee can decrypt: true; stranger can decrypt: false | 103049 / 3421426 |
| split | Agent pays Vendor B 30 (1/3) | requested 30, sent 30, verdict ALLOW, spent 70 | sent handle `0x235eca2364…`, verdict handle `0xb9f5e45572…` | ALLOW, sent 30; payee can decrypt: true; stranger can decrypt: false | 181089 / 3693666 |
| split | Agent pays Vendor B 30 (2/3) | requested 30, sent 30, verdict ALLOW, spent 100 | sent handle `0x8d36922168…`, verdict handle `0xac8e6df8fc…` | ALLOW, sent 30; payee can decrypt: true; stranger can decrypt: false | 126966 / 3620423 |
| split | Agent pays Vendor B 30 (3/3) | requested 30, sent 0, verdict HOLD, spent 100 | sent handle `0xa2340c083f…`, verdict handle `0x4624c66882…` | HOLD, sent 0; payee can decrypt: true; stranger can decrypt: false | 105559 / 3481117 |
| approval | Agent pays Vendor A 80 with principal approval | requested 80, sent 80, verdict ALLOW, spent 180 | sent handle `0x5f376bac79…`, verdict handle `0x7bc094f17c…` | ALLOW, sent 80; payee can decrypt: true; stranger can decrypt: false | 129181 / 3634834 |
| replay | Replay same signed request | REJECTED (NonceUsed) | REJECTED (NonceUsed) | — | — / — |
| forged | Request signed by non-agent key | n/a (covered by tests) | REJECTED (The contract function "pay" reverted.) | — | — / — |
| revoked | Agent pays after principal revokes | REJECTED (The contract function "pay" reverted.) | REJECTED (The contract function "pay" reverted.) | — | — / — |

## Honest notes

- Handles are real FHEVM mock ciphertexts on the local chain, not BSC testnet.
- Payee addresses, agent address, timing, nonces and reverts for public-fact failures are visible in both vaults.
- A payee can decrypt the amount it received. Gas differs between the plaintext and veiled vaults because FHE operations cost more; comparing gas across veiled outcomes is still to be measured.
