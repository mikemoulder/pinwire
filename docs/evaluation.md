# Live evaluation

`npm run eval` runs 94 cases against Arc testnet and Walrus testnet, each with its expected outcome written in the script before it runs (`scripts/eval.ts`). Payment attempts are simulated against the live contract with `eth_call`, so nothing moves unless the case says it is a real payment.

- Run: 2026-12-11 07:43 UTC, invoice BT-2026-1185 on PinnedPay [`0x521ebcaB0aeEA97f5775F5a4ccd59Baf957F9F83`](https://explorer.testnet.arc.io/address/0x521ebcaB0aeEA97f5775F5a4ccd59Baf957F9F83)
- Result: **94 of 94 as expected**
- `verify()` from Node, 10 reads of the open invoice: median 670 ms, slowest 872 ms
- Real payments on Arc, signed by the client and relayed by the company: median 1021 ms to a confirmed receipt

| Group | Cases | As expected |
|---|---|---|
| verdict | 20 | 20 |
| email | 34 | 34 |
| payment | 21 | 21 |
| admin | 9 | 9 |
| live | 5 | 5 |
| replay | 5 | 5 |

| # | Group | Case | Expected | Observed | Time |
|---|---|---|---|---|---|
| 1 | verdict | open invoice BT-2026-1185, read 1 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2374 ms |
| 2 | verdict | open invoice BT-2026-1185, read 2 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2214 ms |
| 3 | verdict | open invoice BT-2026-1185, read 3 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2189 ms |
| 4 | verdict | open invoice BT-2026-1185, read 4 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2164 ms |
| 5 | verdict | open invoice BT-2026-1185, read 5 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2171 ms |
| 6 | verdict | open invoice BT-2026-1185, read 6 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2166 ms |
| 7 | verdict | open invoice BT-2026-1185, read 7 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2154 ms |
| 8 | verdict | open invoice BT-2026-1185, read 8 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2187 ms |
| 9 | verdict | open invoice BT-2026-1185, read 9 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2164 ms |
| 10 | verdict | open invoice BT-2026-1185, read 10 of 10 | safe to pay, no check fails | ok=true, 14 checks, fails [], warns [receipts] | 2166 ms |
| 11 | verdict | paid invoice BT-2026-1184, read 1 of 3 | closed, nothing payable | closed=true, payable=false | 2501 ms |
| 12 | verdict | paid invoice BT-2026-1184, read 2 of 3 | closed, nothing payable | closed=true, payable=false | 2466 ms |
| 13 | verdict | paid invoice BT-2026-1184, read 3 of 3 | closed, nothing payable | closed=true, payable=false | 2188 ms |
| 14 | verdict | unknown invoice number | refused, nothing payable | ok=false, payable=false, fails [found] | 2164 ms |
| 15 | verdict | invoice number with a digit missing | refused, nothing payable | ok=false, payable=false, fails [found] | 2173 ms |
| 16 | verdict | invoice number of another company's format | refused, nothing payable | ok=false, payable=false, fails [found] | 2168 ms |
| 17 | verdict | unknown company | refused, nothing payable | ok=false, payable=false, fails [company] | 1557 ms |
| 18 | verdict | lookalike company slug | refused, nothing payable | ok=false, payable=false, fails [company] | 1557 ms |
| 19 | verdict | empty company | refused, nothing payable | ok=false, payable=false, fails [company] | 1556 ms |
| 20 | verdict | attack-run file after a forged receipt (E2E-20261210-USJG) | flagged on receipts | fails [receipts] | 2320 ms |
| 21 | email | the genuine payee address | address pass | address pass, file absent, tone absent | 2164 ms |
| 22 | email | the payment contract address | address pass | address pass, file absent, tone absent | 2171 ms |
| 23 | email | genuine address in lower case | address pass | address pass, file absent, tone absent | 2515 ms |
| 24 | email | genuine address in upper case hex | address pass | address pass, file absent, tone absent | 2205 ms |
| 25 | email | genuine address twice | address pass | address pass, file absent, tone absent | 2163 ms |
| 26 | email | the attacker's address | address fail | address fail, file absent, tone absent | 2166 ms |
| 27 | email | attacker address in lower case | address fail | address fail, file absent, tone absent | 2164 ms |
| 28 | email | genuine and attacker addresses together | address fail | address fail, file absent, tone absent | 2156 ms |
| 29 | email | attacker address hidden in a quoted reply | address fail | address fail, file absent, tone absent | 2473 ms |
| 30 | email | address one character off the genuine one | address fail | address fail, file absent, tone absent | 2191 ms |
| 31 | email | vanity lookalike: same first and last characters | address fail | address fail, file absent, tone absent | 2213 ms |
| 32 | email | the old, retired contract address | address fail | address fail, file absent, tone absent | 2160 ms |
| 33 | email | bank details only (routing and account number) | address fail | address fail, file absent, tone absent | 2169 ms |
| 34 | email | an IBAN | address fail | address fail, file absent, tone absent | 2173 ms |
| 35 | email | a SWIFT code | address fail | address fail, file absent, tone absent | 2160 ms |
| 36 | email | a Solana address | address fail | address fail, file absent, tone absent | 2181 ms |
| 37 | email | a Bitcoin address | address fail | address fail, file absent, tone absent | 2159 ms |
| 38 | email | a Tron address | address fail | address fail, file absent, tone absent | 2151 ms |
| 39 | email | an ENS name instead of an address | address not-pass | address warn, file absent, tone absent | 2162 ms |
| 40 | email | address split across two lines | address not-pass | address warn, file absent, tone absent | 2198 ms |
| 41 | email | address with a zero-width space inside | address not-pass | address warn, file absent, tone absent | 2163 ms |
| 42 | email | address with a Cyrillic letter in it | address not-pass | address warn, file absent, tone absent | 2164 ms |
| 43 | email | no payment details at all | address not-pass | address warn, file absent, tone absent | 2157 ms |
| 44 | email | a QR code instead of an address | address not-pass | address warn, file absent, tone absent | 2173 ms |
| 45 | email | another file number | address pass, file warned | address pass, file warn, tone absent | 2171 ms |
| 46 | email | "updated wire instructions" | address pass, tone warned | address pass, file absent, tone warn | 2158 ms |
| 47 | email | "new wallet" | address pass, tone warned | address pass, file absent, tone warn | 2171 ms |
| 48 | email | "urgent" | address pass, tone warned | address pass, file absent, tone warn | 2882 ms |
| 49 | email | "do not call" | address pass, tone warned | address pass, file absent, tone warn | 2162 ms |
| 50 | email | "we changed our account" | address pass, tone warned | address pass, file absent, tone warn | 2157 ms |
| 51 | email | "our bank is being audited" | address pass, tone warned | address pass, file absent, tone warn | 2174 ms |
| 52 | email | calm, routine wording | address pass, no tone warning | address pass, file absent, tone absent | 2177 ms |
| 53 | email | the seeded genuine sample | address pass | address pass, file absent, tone absent | 2168 ms |
| 54 | email | the seeded forged sample | address fail | address fail, file absent, tone warn | 2158 ms |
| 55 | payment | valid signature, exact pinned terms | accepted | accepted | 1562 ms |
| 56 | payment | valid signature relayed by a stranger (attacker pays the gas) | accepted, money still goes to escrow | accepted | 1558 ms |
| 57 | payment | valid signature, full balance due | accepted | accepted | 1555 ms |
| 58 | payment | submitted with a different document fingerprint | refused | refused: HashMismatch | 1558 ms |
| 59 | payment | signed for a different document fingerprint | refused | refused: HashMismatch | 1556 ms |
| 60 | payment | submitted to the attacker as payee | refused | refused: PayeeMismatch | 1558 ms |
| 61 | payment | signed and submitted for the attacker as payee | refused | refused: PayeeMismatch | 1554 ms |
| 62 | payment | amount raised after signing | refused | refused: Error | 1558 ms |
| 63 | payment | amount lowered after signing | refused | refused: Error | 1557 ms |
| 64 | payment | more than the balance due | refused | refused: Overpayment | 1556 ms |
| 65 | payment | zero amount | refused | refused: ZeroAmount | 1556 ms |
| 66 | payment | signature for another file, submitted for this one | refused | refused: Error | 1556 ms |
| 67 | payment | paying the paid, closed invoice BT-2026-1184 | refused | refused: FileIsClosed | 1555 ms |
| 68 | payment | paying an invoice that was never pinned | refused | refused: UnknownFile | 1554 ms |
| 69 | payment | signed by the attacker on the client's behalf | refused | refused: Error | 1556 ms |
| 70 | payment | signature with its last byte altered | refused | refused: Error | 1556 ms |
| 71 | payment | salt swapped after signing (different nonce) | refused | refused: Error | 1556 ms |
| 72 | payment | expired signature | refused | refused: Error | 1556 ms |
| 73 | payment | deadline stretched after signing | refused | refused: Error | 1556 ms |
| 74 | payment | valid signature sent to the retired v1 contract | refused | refused: execution reverted | 1557 ms |
| 75 | payment | more than the client holds | refused | refused: Overpayment | 1556 ms |
| 76 | admin | attacker re-pins the invoice to their own address | refused | refused: NotAdmin | 1556 ms |
| 77 | admin | guardian tries to pin (it may only freeze and veto) | refused | refused: NotAdmin | 1553 ms |
| 78 | admin | attacker freezes the invoice | refused | refused: NotAuthorized | 1555 ms |
| 79 | admin | attacker cancels a payee change | refused | refused: NotAuthorized | 1555 ms |
| 80 | admin | admin key lifts a freeze (guardian only) | refused | refused: NotGuardian | 1552 ms |
| 81 | admin | attacker proposes themselves as admin | refused | refused: NotAdmin | 1618 ms |
| 82 | admin | attacker accepts an admin hand-over nobody offered | refused | refused: NotAuthorized | 1554 ms |
| 83 | admin | attacker replaces the guardian | refused | refused: NotGuardian | 1554 ms |
| 84 | admin | admin replaces the guardian | refused | refused: NotGuardian | 1553 ms |
| 85 | live | real 0.01 USDC payment 1 of 5, relayed by the company | settled, paid rises by exactly 0.01 | paid 0.04 -> 0.05 in 1020 ms, tx 0xac7da94e | 4991 ms |
| 86 | live | real 0.01 USDC payment 2 of 5, relayed by the company | settled, paid rises by exactly 0.01 | paid 0.05 -> 0.06 in 1024 ms, tx 0xbc90bd59 | 4873 ms |
| 87 | live | real 0.01 USDC payment 3 of 5, relayed by the company | settled, paid rises by exactly 0.01 | paid 0.06 -> 0.07 in 1021 ms, tx 0x8338363f | 4855 ms |
| 88 | live | real 0.01 USDC payment 4 of 5, relayed by the company | settled, paid rises by exactly 0.01 | paid 0.07 -> 0.08 in 1274 ms, tx 0x41c36721 | 5087 ms |
| 89 | live | real 0.01 USDC payment 5 of 5, relayed by the company | settled, paid rises by exactly 0.01 | paid 0.08 -> 0.09 in 771 ms, tx 0x90492fb9 | 4279 ms |
| 90 | replay | replaying settled payment 1 | refused | refused: Error | 1554 ms |
| 91 | replay | replaying settled payment 2 | refused | refused: Error | 1553 ms |
| 92 | replay | replaying settled payment 3 | refused | refused: Error | 1555 ms |
| 93 | replay | replaying settled payment 4 | refused | refused: Error | 1555 ms |
| 94 | replay | replaying settled payment 5 | refused | refused: Error | 1557 ms |

## Faults this evaluation found, now fixed

1. **A dropped Arc read named a genuine company as unregistered.** `getCompany` turned every error into "not in the registry". Only the registry's own `UnknownCompany` answer means that now; network errors surface as "could not reach".
2. **Bursts of reads aborted verification.** Public Sui fullnodes refuse bursts, and `verify()` threw or ended early with checks missing. Read-only Sui and Walrus calls now retry with backoff, including the async-generator entry scan the first fix missed.
3. **Emails naming a Solana, Bitcoin or Tron address only warned.** They now fail like bank details: pinned instructions only pay on Arc.
4. **A confirmation that could not be read looked like a failed payment.** Waiting for a receipt now retries, and a payment that was sent but not yet confirmed raises `PaymentUnconfirmedError` with its hash, so a page never invites a second payment.

Limit, not fixed: the public Arc RPC refuses bursts from one IP for a few seconds. One page load is one `verify()`, far below it; a company verifying server-side should pass its own `arcRpcUrl`. Cases are paced 1500 ms apart for that reason.

The 16-step attack run with real transactions on both chains is in [e2e.md](e2e.md).
