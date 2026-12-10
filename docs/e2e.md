# Live end-to-end run

`npm run e2e` runs every attack and defence against Arc testnet and Walrus testnet on a
fresh file, and after each step asserts exactly which checks a buyer's Verify fails.

- File: `E2E-20261210-USJG` on PinnedPay [`0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83`](https://explorer.testnet.arc.io/address/0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83)
- Run: 2026-12-10 19:44 UTC, 311 s in total
- Result: **16 of 16 steps as expected**
- Signed payment final on Arc in 780 ms ([transaction](https://explorer.testnet.arc.io/tx/0xec1c836d08415d0a84f820f49c7a973b44a8374463b32ea39769e286cfa290b6))

| # | Step | Time | Expected failing checks | Observed | Transactions |
|---|---|---|---|---|---|
| 1 | Staff publishes, admin pins | 35.6 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/BTEzEzHsqKTKfwgh7uHND8mXPiJm9PuxyzqkpMrJtaiu) [Arc](https://explorer.testnet.arc.io/tx/0xcb0b67171698d00072b00dfbcdc0f13483e5c33d41a03cfa40710f5e2a61669e) |
| 2 | Stolen staff key writes a forged revision | 30.9 s | fingerprint, payee | as expected | [Sui](https://suiscan.xyz/testnet/tx/ASA4EXVXQcBydgW9iKMZYm64JHN1fUNdDL57vQxWLiBB) |
| 3 | Owner revokes the staff key | 1.9 s | author, fingerprint, payee | as expected | [Sui](https://suiscan.xyz/testnet/tx/DFpHVBV5iTJP9LirpdQftkNWFstVN2HvKkuqLvK1D84L) |
| 4 | Owner restores the instructions | 35.7 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/HfAcksJ5jdSUiXyHaGNhzNsgZZZTKmWU74BCEZHJ72AB) [Arc](https://explorer.testnet.arc.io/tx/0x7d20547dc789f95035c9e9aff806db63adaafb78e08c26f44dbd1fc9743b2eab) |
| 5 | Stolen admin key queues a new payee | 35.2 s | fingerprint, payee, pending | as expected | [Sui](https://suiscan.xyz/testnet/tx/8UE9PDykJZJKmFgBAVnPU55KUCMmRifh4PYGGMntbNMx) [Arc](https://explorer.testnet.arc.io/tx/0x359bdd4f27f101c8857861b289ebaa53219728000490d2c3bb1053f4fed5f9e3) |
| 6 | Guardian vetoes the change and freezes | 10.1 s | fingerprint, frozen, payee | as expected | [Arc](https://explorer.testnet.arc.io/tx/0x696ce20c5a2cea55eaa31ee584906565f1d7c58cd529f0eddd701068a0721613) [Arc](https://explorer.testnet.arc.io/tx/0x31334201d426227a7c3df4c180a42c0f701eb7138bf125ad1a32d656bc52f5cb) |
| 7 | Owner restores while frozen | 35.8 s | frozen | as expected | [Sui](https://suiscan.xyz/testnet/tx/6XZrKQ47f2XErGqg7Ht1EUNMeKGGra2jJy62ynrTiUFS) [Arc](https://explorer.testnet.arc.io/tx/0xcbf85a762058dbe2006c5cf7f51cf310c151c0110586d60b313b11a9401e0ec4) |
| 8 | Admin key cannot lift the freeze | 1.5 s | frozen | as expected |  |
| 9 | Guardian lifts the freeze | 6.0 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0x4f0356bc131d57c56bc7b929680cbb168877b899904ae4e249856a6ffa8178f3) |
| 10 | Stolen admin key proposes a takeover | 5.6 s | control | as expected | [Arc](https://explorer.testnet.arc.io/tx/0x9f210c38502d95d04621c48893bf2a76e373c1f1cffced9718eb91bd263a3815) |
| 11 | Guardian blocks the takeover | 5.9 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0x7dd685caa99dd9e714cd2b731749f5187d1887a49fee64944cf3d91164db0127) |
| 12 | Buyer signs, title company relays 0.01 USDC | 3.1 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xec1c836d08415d0a84f820f49c7a973b44a8374463b32ea39769e286cfa290b6) |
| 13 | A signature for a superseded document is refused | 36.7 s | none | as expected | [Sui](https://suiscan.xyz/testnet/tx/EckNWow6eJW93ZDVjMCn7FzL1rq2jfAqUPkEERPzb3qQ) [Arc](https://explorer.testnet.arc.io/tx/0x1fa636dc2d4890049cbe188cef1be3b05d9056f3cd8ce45c2d913b3db97f9f78) |
| 14 | Watcher issues the receipt on Walrus | 32.5 s | none | as expected | [Arc](https://explorer.testnet.arc.io/tx/0xec1c836d08415d0a84f820f49c7a973b44a8374463b32ea39769e286cfa290b6) |
| 15 | A forged receipt on Walrus is caught | 32.4 s | receipts | as expected | [Sui](https://suiscan.xyz/testnet/tx/5QUeTuYoQa9MFdL6dANAcdGQR9Y1VWvdPtsqoBpD4FCe) |
| 16 | Owner issues a new staff key | 2.4 s | receipts | as expected | [Sui](https://suiscan.xyz/testnet/tx/2mpGb9ex4E1XLw34XbMDRyqjKEAQYSQDLu9V5XxkmvuS) |

Times include the step's own transactions and a full re-verify of both chains. Steps that
write to Walrus take longer because the blob is stored before the revision is published.
