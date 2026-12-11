# pinwire-sdk

Payment instructions that cannot be swapped. A company publishes each invoice's payment instructions to Walrus (through Morse) and pins their sha256 fingerprint and payee on Arc. Before anyone pays, `verify()` checks both chains and returns a verdict a page can show to a client who has never used crypto.

```bash
npm install pinwire-sdk
```

## Check an invoice before paying

```ts
import { Pinwire } from "pinwire-sdk";

const pinwire = new Pinwire({
  sui: "testnet",
  arc: "arc-testnet",
  registry: "0xc8f327b3cc9d007f347f1a46188bd12f272b2cda", // the Pinwire registry on Arc testnet
});

const v = await pinwire.verify({ company: "brindlemoor", fileNo: "BT-2026-1187" });
v.ok;          // true only when every check passes
v.checks;      // [{ id, label, status: "pass" | "fail" | "warn", detail }]
v.payable;     // { amount, payTo, payContract, docHash, ... } when it is safe to pay
v.timings;     // per-chain read times, in ms
```

`verify()` runs in the browser or in Node. It reads the company's registry entry, the two-way link between its Arc contract and its Morse publication, every revision of the invoice on Walrus, which staff key published each one (Sui GraphQL), the pin, any pending payee change and the freeze state on Arc. 13 checks run on every call, 3 more when you pass `pastedEmail`, and 1 more once receipts exist.

Reads go to the public Arc and Sui endpoints and retry with backoff when refused. A server that verifies many invoices should pass its own endpoints: `new Pinwire({ ..., arcRpcUrl, suiRpcUrl })`. `arcRpcFallbackUrls` lists endpoints tried only when the first one fails, such as a read-only relay on your own domain.

## Check an email someone received

```ts
const v = await pinwire.verify({ company: "brindlemoor", fileNo: "BT-2026-1187", pastedEmail: text });
v.checks.filter((c) => c.id.startsWith("email-"));  // address, file number, pressure tactics
```

## Pay only what was verified

```ts
import { arcWallet } from "pinwire-sdk";

const wallet = arcWallet(pinwire.arc, account);  // any viem Account
await pinwire.pay(v, wallet);                     // refuses unless v.ok
// or sign an EIP-3009 authorisation for a relayer, bound to the fingerprint the client saw:
const signed = await pinwire.signPayment(v, wallet);
```

The signature commits to the fingerprint of the exact bytes verified on Walrus. If the pin moves before it is submitted, the contract refuses it.

## Publish instructions (company side)

```ts
const session = pinwire.publisher(suiKeypair);  // a key holding a Morse PublisherCap
await pinwire.publishInstructions(session, arcAdminWallet, { publicationId, publisherCapId, instructions });
```

This stores the instructions on Walrus and pins their fingerprint and payee on Arc in one call. A payee change waits out the contract's cooldown in public, and the company's guardian key can veto it.

## See every invoice (company side)

```ts
const books = await pinwire.overview("brindlemoor");
books.totals    // open and paid files, USDC due and received
books.files     // each invoice: status, paid, due, revision, receipts, pending payee
books.payments  // every payment on Arc, newest first, with its receipt status on Walrus
books.alerts    // published but never pinned, payee change queued, frozen, payment without receipt
```

No keys and no account: it reads the company's invoice list on Walrus and every pin and journal on Arc (one Multicall3 request), then reconciles the two. The same call works for an auditor or a lender.

## More

- Source, contracts and the live attack run: https://github.com/mikemoulder/pinwire
- Docs: https://pinwire.pages.dev/docs/
- Try it: https://brindlemoor.pages.dev/pay/

Runs on Arc testnet and Walrus testnet, and on Arc mainnet and Walrus mainnet (`{ sui: "mainnet", arc: "arc-mainnet" }`). MIT licence.
