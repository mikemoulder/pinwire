# Live end-to-end run

`npm run e2e` runs every attack and defence against Arc testnet and Walrus testnet on a
fresh file, and after each step asserts exactly which checks a buyer's Verify fails.

- File: `E2E-20261211-7Y0A` on PinnedPay [`0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83`](https://explorer.testnet.arc.io/address/0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83)
- Run: 2026-12-11 08:31 UTC, 411 s in total
- Result: **16 of 16 steps as expected**
- Signed payment final on Arc in 776 ms ([transaction](https://explorer.testnet.arc.io/tx/0xf045595964ef4647b32631d87c8f0e101ff07ed0446a3ca94ac010e6619f5d37))

| # | Step | Time | Expected failing checks | Observed | Transactions |
|---|---|---|---|---|---|
| 1 | Staff publishes, admin pins | 38.1 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/9QLW9zRwxzn6N9NZK5ETJJ7L9tte6hwarmt15M2PVQGT) [Arc](https://explorer.testnet.arc.io/tx/0x77beefa164bde888c33119f2bda3f02ff906354d5ce7c26b4ff9af282113a153) |
| 2 | Stolen staff key writes a forged revision | 31.7 s | fingerprint, payee | as expected | [Sui](https://suiscan.xyz/testnet/tx/GGbfqWTgScpgg4wvdKTgdY8RYrftUo7uR2da8fwHLCm) |
| 3 | Owner revokes the staff key | 2.1 s | author, fingerprint, payee | as expected | [Sui](https://suiscan.xyz/testnet/tx/CHMYNps5YX4kuGiqWUF38qyzeEeE7nwwwnH89bLkrgZf) |
| 4 | Owner restores the instructions | 36.7 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/Fs9UZDoEc6WACxpkp6cAEtu6sR5JHdi8xg33s9x48mLz) [Arc](https://explorer.testnet.arc.io/tx/0xe2d2630f73021c2527ada0abf478f433057b03e0702cbc4057d159a09dbd62ec) |
| 5 | Stolen admin key queues a new payee | 37.3 s | fingerprint, payee, pending | as expected | [Sui](https://suiscan.xyz/testnet/tx/9CvFwLGkjex7US3PgNaMhNsnEZ1NNizYn3Yrza8a6Hxm) [Arc](https://explorer.testnet.arc.io/tx/0x39fb06a05209539f67d6c98344486b38fa4351becd883412e951103dc60cf739) |
| 6 | Guardian vetoes the change and freezes | 9.7 s | fingerprint, frozen, payee | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xe3978d96bf36411d4751d89473ae219ac00ddafbacba814d23a226a1937244da) [Arc](https://explorer.testnet.arc.io/tx/0x880906d9607d0ecfca3ab80a3fc9ddc4a5ee596fb14185d0f0111bfd3f1a909d) |
| 7 | Owner restores while frozen | 35.9 s | frozen | as expected | [Sui](https://suiscan.xyz/testnet/tx/4qQFWmUcScBYygpjNYRAiCV4cM1abuoU3Yxu4FBiXsYA) [Arc](https://explorer.testnet.arc.io/tx/0xb3c3f41f43ad1c471ec52f1563e46ddbe638a8baeceb998ea5808c85927c4d31) |
| 8 | Admin key cannot lift the freeze | 0.7 s | frozen | as expected |  |
| 9 | Guardian lifts the freeze | 5.2 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xa5d2b784e91e5fdcf0abed19fd2848b5ec9b3d5ce7ab19927cab2f58ab075494) |
| 10 | Stolen admin key proposes a takeover | 5.2 s | control | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xeef1db0852966d6d45b8e7682f12cf33c027b3fba7945b9528b18c9336c2bfcd) |
| 11 | Guardian blocks the takeover | 5.7 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0x9fbbf165daf0fef50f53e8df97e3084152a440ba7eb9fb1cebccfcdc1c3bb025) |
| 12 | Buyer signs, title company relays 0.01 USDC | 2.5 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xf045595964ef4647b32631d87c8f0e101ff07ed0446a3ca94ac010e6619f5d37) |
| 13 | A signature for a superseded document is refused | 36.9 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/JEHqgdhCSbX5gJF7KcN39xKbc3kKFJrcSvU9psS81TzA) [Arc](https://explorer.testnet.arc.io/tx/0x487bb735be03278539e444c0b078a5db11f6de62519a0ec6d4c7e55a985cb8c9) |
| 14 | Watcher issues the receipt on Walrus | 130.1 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xf045595964ef4647b32631d87c8f0e101ff07ed0446a3ca94ac010e6619f5d37) [Arc](https://explorer.testnet.arc.io/tx/0x8338363f9533a6d934d183e872d29f1062a877bb2d60e5f239567e5017cf45a5) [Arc](https://explorer.testnet.arc.io/tx/0x41c3672132b78b5406faa3d2b96ede31444776afab4fb9094dfa4b20ed3948cd) [Arc](https://explorer.testnet.arc.io/tx/0x90492fb92a3c7905346b357c2cde19b21647d7bced04bd074ba3f7cf5d86ca75) |
| 15 | A forged receipt on Walrus is caught | 32.1 s | receipts | as expected | [Sui](https://suiscan.xyz/testnet/tx/EENku9vdd1ychdKEm3T17t3y54FuoPz5SxC4ewmKqcR1) |
| 16 | Owner issues a new staff key | 1.7 s | receipts | as expected | [Sui](https://suiscan.xyz/testnet/tx/Hdc42jLSrFdo9UMNcfRKAY8gM7jKsfHKQZYmXxcqVeAZ) |

Times include the step's own transactions and a full re-verify of both chains. Steps that
write to Walrus take longer because the blob is stored before the revision is published.
