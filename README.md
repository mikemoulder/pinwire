# Pinwire

**Payment instructions that cannot be swapped.** US home buyers lost $275M in 2025 to emails that swapped the wiring instructions for their closing. Pinwire closes that gap: a company publishes each invoice's payment details to Walrus and pins their fingerprint and payee on Arc. Before anyone pays, a TypeScript SDK checks both chains in the browser in 1 to 4 seconds. USDC only moves if they agree.

[Demo video (1:56)](https://youtu.be/6TOOxOrzxEo) · [Pay an invoice (Brindlemoor demo)](https://brindlemoor.pages.dev/pay/) · [Pinwire Verify](https://pinwire.pages.dev/verify/?company=brindlemoor&file=demo) · [Live on mainnet](https://pinwire.pages.dev/verify/?net=mainnet&company=brindlemoor&file=BT-2026-1183) · [Live attack run, 16 of 16 blocked](docs/e2e.md) · [PinnedPay on Arc testnet](https://explorer.testnet.arc.io/address/0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83)

![A forged "updated wire instructions" email caught on a title company's invoice page](assets/screenshots/pay-fake.png)

Built for the Arc + Walrus Challenge (Canteen) with **Arc** (USDC settlement, Circle Onramp and CCTP) and **Walrus** (through the Morse storage kit).

## The problem

Maria is about to send her down payment to the title company closing her house. Two days before closing she gets an email that looks exactly like theirs: "our bank details changed, please wire to this account instead". She pays, and the money is gone.

That scam cost US home buyers $173.6M in 2024 and $275.1M in 2025, a 59% rise in one year ([FBI IC3, via NAR](https://www.nar.realtor/magazine/real-estate-news/online-real-estate-fraud-climbed-to-275m-in-2025-fbi-says)). The median loss per case is $239,850, usually a family's down payment ([CertifID 2026 State of Wire Fraud](https://www.certifid.com/article/2026-state-of-wire-fraud-report)). Stablecoins make it worse, because a USDC payment is final in under a second and cannot be recalled. The standard advice, "call the title company to confirm", depends on a stressed buyer finding the right phone number. The root cause is that nothing in an email proves which payment instructions are real, so we set out to make the real ones provable.

## What we built

1. **An SDK any company can drop in** (`pinwire-sdk`). The company publishes each invoice's payment instructions to Walrus through Morse, and pins the document's sha256 fingerprint and payee on Arc in its own `PinnedPay` contract.
2. **A normal invoice page for clients who have never touched crypto** ([Brindlemoor /pay](https://brindlemoor.pages.dev/pay/)). Brindlemoor Title & Escrow is a fictional title company we built to prove Pinwire works end to end in a real customer's shoes. The client looks up the invoice by number and last name. The page runs the Pinwire checks before showing a pay button, and again right before paying. Payment is by card or Apple Pay through Circle's checkout, or from a demo account on the local server (see What is real). A pasted email can be checked against the invoice ("This email did not come from us").
3. **Pinwire Verify** ([pinwire.pages.dev/verify](https://pinwire.pages.dev/verify/?company=brindlemoor&file=demo)): the independent checker on Pinwire's own domain, showing every check, for clients who want to see the evidence or pay from their own wallet.
4. **A staff console** that runs the attacks live: a stolen staff key, a stolen admin key, a forged receipt, a payee change, a takeover attempt. Its **All closings** view ([read only](https://brindlemoor.pages.dev/console/#books)) is the company's books: every invoice, payment and receipt, with alerts, read straight from both chains. There is no Pinwire account and no database behind it; a company's account is its own registry entry, contract and publishing keys.

![Pinwire Verify: 13 checks across Arc, Sui and Walrus](assets/screenshots/verify.png)

## Why Arc and Walrus together

Neither chain alone is enough, and the contract makes them depend on each other.

| Attack | Walrus alone | Arc alone | Pinwire |
|---|---|---|---|
| Stolen staff key publishes a new revision | Newest revision looks valid | Not visible | Fingerprint no longer matches the Arc pin; payment refused |
| Stolen admin key changes the payee on Arc | Not visible | Payee changes | Change waits in public for the cooldown; guardian vetoes and freezes |
| Buyer signs for an old document | n/a | Payment goes through | Signature is bound to the fingerprint and dies when the pin moves |
| Forged receipt written to Walrus | Looks like a receipt | n/a | Receipt is checked against the Arc payment it names |

The buyer's EIP-3009 signature includes the fingerprint of the exact bytes they verified on Walrus (`nonce = keccak(chainid, contract, file, docHash, payTo, salt)`). The contract refuses it if the pin has moved since. Walrus content decides whether Arc money moves before it moves, not just afterwards.

## Integrations

| Technology | How we use it | Where |
|---|---|---|
| Walrus via Morse SDK | Every instruction document, identity document and receipt is a Morse revision on Walrus. Verify downloads the exact bytes and hashes them; it never re-encodes | `packages/sdk/src/morse.ts` |
| Sui GraphQL | Finds which PublisherCap published each revision (Morse stores only the sender address), so a revision signed with a revoked staff key fails even after a new key is issued to the same address | `packages/sdk/src/morse.ts` |
| Arc + USDC (EIP-3009) | `PinnedPay`: pin, payee cooldown, guardian veto and freeze, timelocked admin hand-over, signed payments bound to the fingerprint, an on-chain journal per file | `contracts/src/PinnedPay.sol` |
| Circle Onramp Kit | Card and Apple Pay checkout for the invoice amount, as USDC on Arc to the client's own account; the page pays the invoice only once that money has arrived (sandbox purchase not completed yet, see below) | `apps/brindlemoor/server/api.ts`, `apps/brindlemoor/src/pay/Pay.tsx`, `apps/site/server/onramp.ts` |
| Circle Bridge Kit (CCTP) | Funds a buyer from another chain with the forwarder, so they never need Arc gas. Funding always goes to the buyer, never to a payee | `packages/sdk/src/funding.ts`, `scripts/fund.ts` |

**Morse note for the team.** Any PublisherCap holder can append revisions to a publication. Pinwire treats that as an attack, not a bug: the `author` check pins down the exact cap per revision and the Arc fingerprint means an unauthorised revision can never be paid.

The SDK is published on npm as [`pinwire-sdk`](https://www.npmjs.com/package/pinwire-sdk) (`npm install pinwire-sdk`); usage for a company integrating it is in [packages/sdk/README.md](packages/sdk/README.md).

## How it works

```text
Company (SDK)                         Walrus (Morse)              Arc
publishInstructions(file) ──────────► revision n (JSON bytes)
                            sha256 ──────────────────────────────► PinnedPay.pin(file, hash, payee)

Client page (SDK, in the browser)
verify(company, file) ◄── registry, identity link, revisions, cap status (Walrus + Sui)
                      ◄── pin, pending payee, freeze, journal (Arc)
                      = 13 checks, plus 3 for a pasted email and 1 for receipts
pay: client signs EIP-3009 for (file, hash, payee) ──────────────► PinnedPay.payWithAuthorization
receipt ─────────────────────────────► receipt revision on Walrus, checked against the Arc tx
```

`verify()` is `snapshot()` (all network reads, Arc and Walrus in parallel) plus `evaluate()` (pure). That split is what makes the SDK tests possible: each one tampers with a real snapshot and asserts which checks fail.

`overview(company)` is the same idea for a whole company: it lists every invoice the company published on Walrus, reads every pin and journal on Arc in one Multicall3 request, and reconciles them. An invoice on Walrus that Arc never pinned (how a stolen staff key shows up), a queued payee change, a freeze, or a payment without its receipt each become an alert. `summarize()` is pure and tested the same way.

## Evidence

- **Live on Arc mainnet and Walrus mainnet.** The same code, with real USDC and real WAL. Invoice BT-2026-1182 was published to Walrus, its fingerprint was pinned on Arc ([pin](https://explorer.arc.io/tx/0x7779e95a29e9abba176a7dcacd2669d19af8885e135be6e969d843eea99f472e)), and it passed all 13 checks. It was then paid 0.10 USDC by a signed authorization relayed by the title company, which confirmed in 687 ms ([payment](https://explorer.arc.io/tx/0xd4bf441a0158fdb259d23ade269749bcbbebd8e64f6c7eddb1309148804e591b)). The receipt went back to Walrus, so the file now passes 14 of 14. BT-2026-1183 is open on mainnet for anyone to verify: [Verify on mainnet](https://pinwire.pages.dev/verify/?net=mainnet&company=brindlemoor&file=BT-2026-1183). The USDC came from Solana over CCTP with Circle's forwarder in 9.3 s ([burn](https://solscan.io/tx/5aazK19tz61pgAHnKRCJ1YQEVT1BWCSMJD7ktRq6mJk5NyG6S1nLLBg2AXLrT2WQ8k7JgKkaKAB4kjCJZaFEtB9G), [mint on Arc](https://explorer.arc.io/tx/0xc6e034fbc7f8f165e3a4286e27e9cde6c19e1fba0707b7e56b9c94eacba646c9)). Mainnet contracts: registry [`0xda74…a8c1`](https://explorer.arc.io/address/0xda7490a6a37a538509932ec412240f6ec217a8c1), PinnedPay [`0xa68f…1ca0`](https://explorer.arc.io/address/0xa68f32baaf562fd26f2b78f8d7eaa64349ec1ca0), Morse publication [`0x4834…14e7`](https://suiscan.xyz/mainnet/object/0x48345f8ee3eb8ae8f147be90e6bcb78e3afdc484cedeef781e9dfc48ce9414e7), invoice blob `Zn95QWRRLnwS4zDSP_JJL5gcBFe65Hf8hixqgQsQCxM`.
- **Live evaluation:** `npm run eval` runs 94 cases against Arc testnet and Walrus testnet, each with its expected outcome fixed in the script beforehand: verdicts, 34 forged and genuine emails, 21 payment attempts against the live contract (wrong document, wrong payee, forged, expired and replayed signatures), 9 admin calls by the wrong key, and 5 real payments. Latest run: 94 of 94 as expected, `verify()` median 670 ms, payments confirmed in a median 1.0 s. Full table: [docs/evaluation.md](docs/evaluation.md). Building it found and fixed four real faults, listed there.
- **Live attack matrix:** `npm run e2e` runs 16 attacks and defences against Arc testnet and Walrus testnet and records every transaction. Last complete run: 16 of 16 as expected, signed payment final on Arc in 780 ms. Full table: [docs/e2e.md](docs/e2e.md).
- **Cross-chain funding:** a client short of USDC on Arc was topped up from Base Sepolia over CCTP with Circle's forwarder, exactly to the invoice amount, in 11.7 s from their one signature ([burn](https://sepolia.basescan.org/tx/0xfa8a64676d2fba79d9fa8c1e9ad93054339927ae61163fcf0aab94b447510648), [mint on Arc](https://testnet.arcscan.app/tx/0x1cb07b9694ecd2f2a9259821d7129776b8d6949b2b641026c63b788d3d3bbc3c)).
- **Contracts:** 30 unit and fuzz tests plus 6 invariants (Foundry). Removing the pending-payee check makes two invariants fail, so the suite has teeth.
- **Deployed:** registry [`0xc8f3…2cda`](https://explorer.testnet.arc.io/address/0xc8f327b3cc9d007f347f1a46188bd12f272b2cda), PinnedPay [`0x521e…9f83`](https://explorer.testnet.arc.io/address/0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83), Morse publication [`0x50eb…7070`](https://suiscan.xyz/testnet/object/0x50ebc2dc79385a32ad0c68470c7f44b954ffeb303667b6ec3ab36bab331d7070).

## Quick start

```bash
git clone https://github.com/mikemoulder/pinwire && cd pinwire
npm install
npm run test:sdk          # 49 tests over tampered snapshots, no network, no keys
npm run test:contracts    # Foundry unit, fuzz and invariant tests
cd apps/site && npx vite  # Pinwire site and Verify on http://localhost:5190, reads testnet, no keys
```

Running your own company (publishing, the console, the demo payer) needs funded testnet keys: `npm run keygen` writes them to `.env` (see `.env.example`), then `npm run seed` and `npm run deploy`. Card checkout needs a Circle Onramp sandbox key in `CIRCLE_ONRAMP_API_KEY`.

## What is real, what is not

- **Real:** every Walrus write and read, every Arc transaction, the Sui provenance check, the attacks in the console and in `docs/e2e.md`, and receipts written back to Walrus.
- **Demo setup:** Brindlemoor Title & Escrow is a fictional company. Amounts are test USDC (7.00 instead of a real down payment). The payee cooldown is 60 seconds instead of 24 hours. The registry's "verified" flag is set by our own operator key. Eight demo invoices (BT-2026-1187 to 1194) are opened ahead of time, and every page hands a visitor the first one nobody has paid, so one judge paying never leaves the next a settled invoice.
- **Read relay:** pages read Arc straight from the browser. Only when that request fails (an extension or network blocking the public RPC host) do reads go through a relay on the page's own domain, which forwards read methods only and holds no keys (`apps/site/server/rpc-relay.ts`).
- **Local only:** the demo payer account and card checkout run on the local demo server, which holds the keys. The hosted pages verify for real but pay only from the visitor's own wallet.
- **Card checkout not proven end to end:** Circle's sandbox checkout opens on the invoice with USDC on Arc preselected, but its sandbox identity check rejected our test details, so no card purchase has reached Arc. Funding from another chain over CCTP is proven live (see Evidence).
- **Not built yet:** Seal encryption. On mainnet the read path, a signed payment and a receipt are proven; the attack matrix and the evaluation run on testnet, where failing on purpose costs nothing.

## Business model

The SDK stays open, because adoption is what makes a payment email checkable. Pinwire charges for the part a company cannot do for itself: being trusted.

- **Verified-company subscription.** The registry's verified flag is the product. Pinwire checks a title company against state licensing and insurance records, re-checks it yearly, and handles key recovery and disputes.
- **Per-closing fee.** A few dollars a closing for the hosted Verify page, longer Walrus storage, receipts and alerts. The measured cost of a pin is under a cent (see Limitations).
- **Integrations.** Pinwire inside the closing software title companies already use, licensed per seat.
- **Insurer partnerships.** Title insurers and their agents carry the loss when closing funds are wired to a fraudster. A closing paid through a verified pin is a lower risk, so insurers can price that in and refer their agents to Pinwire.

Pinwire never takes a cut of the payment and never holds it: that would put us in the middle, which is exactly what the design avoids.

## Limitations and next

- **Instructions are public.** The payee address is public on Arc anyway, but a real closing package (bank details, names) should be Seal-encrypted for the buyer and the company, with only the fingerprint public.
- **Mainnet cost, measured.** Standing up the whole mainnet deployment (both contracts, the identity document, two invoices, one payment and its receipt) cost 0.126 USDC of Arc gas, 0.112 WAL and 0.047 SUI, under $0.20 in total. A pin is about 0.008 USDC and a signed payment about 0.007. Invoices are stored for 2 Walrus epochs on mainnet; a title company would choose a longer term.
- **Who verifies companies.** Today it is one operator key. A real registry would verify against state licensing records.
