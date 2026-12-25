# AI4 Veiled Mandate: observer leakage report (local Zama FHEVM mock)

Generated 2026-12-24T20:21:07.252Z on Hardhat in-process chain 31337 with Zama FHEVM mock (offline). Scripted agent; amounts in cUSDC/USDC units (6 decimals).

## Mandate storage as a public observer sees it

| Field | PlainMandateVault (before) | AI4VeiledMandateVault (after) |
| --- | --- | --- |
| Per-payment cap | 100 | `0xf3db09053066f5b9db48d4b9579e4ac8a98fc43975000000000000007a690500` (handle) |
| Daily cap | 250 | `0xb7c32e29dcf9abf2c9de6e0733a197dc3f81756333010000000000007a690500` (handle) |
| Approval threshold | 60 | `0x0f5c5ec7031ed47c663d47f5f935a4203edc4fb0d9020000000000007a690500` (handle) |
| Spent today | 180 | `0x5c343bf32d26c96f21c2491f7f109e06e7f56fbad8ff0000000000007a690500` (handle) |
| Vault balance | 820 | `0x4179cc5f747ea5b226cd458d02ee0ebe9eedfb40b3ff0000000000007a690500` (handle) |

## Per-payment events

| Scenario | Step | Before: public event data | After: public event data | Principal decrypts | Gas (plain / veiled) |
| --- | --- | --- | --- | --- | --- |
| allowed | Agent pays Vendor A 40 | requested 40, sent 40, verdict ALLOW, spent 40 | sent handle `0xe706ddb47f…`, verdict handle `0x2b6d67e1b4…` | ALLOW, sent 40; payee can decrypt: true; stranger can decrypt: false | 198129 / 3599314 |
| over-cap | Agent pays Vendor A 150 | requested 150, sent 0, verdict BLOCK, spent 40 | sent handle `0x046e5f5b99…`, verdict handle `0x1e1a1025d7…` | BLOCK, sent 0; payee can decrypt: true; stranger can decrypt: false | 103085 / 3309963 |
| split | Agent pays Vendor B 30 (1/3) | requested 30, sent 30, verdict ALLOW, spent 70 | sent handle `0x59d9293b22…`, verdict handle `0x8061015543…` | ALLOW, sent 30; payee can decrypt: true; stranger can decrypt: false | 181077 / 3582238 |
| split | Agent pays Vendor B 30 (2/3) | requested 30, sent 30, verdict ALLOW, spent 100 | sent handle `0xd48fec396f…`, verdict handle `0xdd8159deb3…` | ALLOW, sent 30; payee can decrypt: true; stranger can decrypt: false | 126978 / 3508984 |
| split | Agent pays Vendor B 30 (3/3) | requested 30, sent 0, verdict HOLD, spent 100 | sent handle `0xe9c9dc789a…`, verdict handle `0xe566759599…` | HOLD, sent 0; payee can decrypt: true; stranger can decrypt: false | 105559 / 3369726 |
| approval | Agent pays Vendor A 80 with principal approval | requested 80, sent 80, verdict ALLOW, spent 180 | sent handle `0x9d7784abcb…`, verdict handle `0x3ab9113cc2…` | ALLOW, sent 80; payee can decrypt: true; stranger can decrypt: false | 129181 / 3489070 |
| replay | Replay same signed request | REJECTED (NonceUsed) | REJECTED (NonceUsed) | — | — / — |
| forged | Request signed by non-agent key | n/a (covered by tests) | REJECTED (The contract function "pay" reverted.) | — | — / — |
| revoked | Agent pays after principal revokes | REJECTED (The contract function "pay" reverted.) | REJECTED (The contract function "pay" reverted.) | — | — / — |

## Honest notes

- Handles are real FHEVM mock ciphertexts on the local chain, not BSC testnet.
- Payee addresses, agent address, timing, nonces and reverts for public-fact failures are visible in both vaults.
- A payee can decrypt the amount it received. Gas differs between the plaintext and veiled vaults because FHE operations cost more; comparing gas across veiled outcomes is still to be measured.
