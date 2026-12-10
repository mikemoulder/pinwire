// evaluate() and reconcile() against a known-good snapshot and one tampered field at a time.
// Run: npm test -w @pinwire/sdk
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import {
  evaluate,
  reconcile,
  canonicalJson,
  sha256Hex,
  paymentNonce,
  signPayment,
  arcContext,
  arcWallet,
  ARC_USDC,
  USDC_EIP712,
  RECEIVE_WITH_AUTHORIZATION_TYPES,
  type Snapshot,
  type JournalEntry,
  type RevisionView,
  type Instructions,
  type ReceiptDoc,
} from "../src/index.js";

const PUB = "0x50ebc2dc79385a32ad0c68470c7f44b954ffeb303667b6ec3ab36bab331d7070";
const PAY = "0xf3d793b210be5d1971fd48487ed680d62c026818" as const;
const ADMIN = "0x04242aACDf9e9E793B69Cd119B711BE02692b18c" as const;
const GUARD = "0x32B08798A093Ff590A2413487D68144Bc493612D" as const;
const ESCROW = "0xDb2B42D181EcB780DAd9847A150f315e67827c53" as const;
const THIEF = "0x8c94000000000000000000000000000000008e43" as const;
const BUYER = "0xb0b0000000000000000000000000000000000b0b" as const;
const STAFF = "0x5afe";
const FILE = "BT-2026-1182";
const NOW = new Date("2026-12-11T12:00:00Z");

function instructions(payTo: `0x${string}`, extra: Partial<Instructions> = {}): Instructions {
  return {
    schema: "pinwire/instructions@1",
    company: "brindlemoor",
    fileNo: FILE,
    amountDue: "7.00",
    currency: "USDC",
    chain: "arc-testnet",
    payContract: PAY,
    payTo,
    validUntil: "2026-12-31",
    issuedAt: "2026-12-10T00:00:00Z",
    ...extra,
  };
}

async function revision(id: number, doc: unknown, head = false, author = STAFF, revoked: boolean | null = false): Promise<RevisionView> {
  const bytes = new TextEncoder().encode(canonicalJson(doc));
  return {
    id,
    author,
    isPublicHead: head,
    blobObjectId: `0xb10b${id}`,
    bytes,
    docHash: await sha256Hex(bytes),
    json: doc,
    publisherCapId: `0xcab${id}`,
    publishedAt: null,
    publishTx: null,
    authorCapRevoked: revoked,
    capSource: "transaction",
  };
}

const line = (index: number, kind: JournalEntry["kind"], r: RevisionView | null, extra: Partial<JournalEntry> = {}): JournalEntry => ({
  index,
  kind,
  at: new Date(NOW.getTime() - (100 - index) * 60_000),
  revision: r?.id ?? 0,
  actor: ADMIN,
  payTo: ((r?.json as Instructions | undefined)?.payTo ?? ESCROW) as `0x${string}`,
  docHash: (r?.docHash ?? `0x${"00".repeat(32)}`) as `0x${string}`,
  amount: 7_000_000n,
  ...extra,
});

/** A clean, pinned, unpaid file: everything a buyer needs to see green. */
async function good(): Promise<Snapshot> {
  const r0 = await revision(0, instructions(ESCROW), true);
  return {
    query: { company: "brindlemoor", fileNo: FILE },
    now: NOW,
    company: { slug: "brindlemoor", admin: ADMIN, payContract: PAY, morsePublication: PUB, morseSlug: "brindlemoor-mxhambbt", verified: true, registeredAt: 1n },
    contract: { admin: ADMIN, guardian: GUARD, pendingAdmin: "0x0000000000000000000000000000000000000000", adminEffectiveAt: 0n, morsePublication: PUB, cooldown: 60n },
    identity: { schema: "pinwire/identity@1", slug: "brindlemoor", name: "Brindlemoor Title & Escrow", arcNetwork: "arc-testnet", registry: "0xc8f327b3cc9d007f347f1a46188bd12f272b2cda", payContract: PAY, arcAdmin: ADMIN, arcGuardian: GUARD },
    closings: [r0],
    pin: {
      active: { docHash: r0.docHash, blobId: "b0", revision: 0n, payTo: ESCROW, amount: 7_000_000n, paid: 0n, pinnedAt: 1796900000n, exists: true, frozen: false, closed: false },
      pending: { docHash: `0x${"00".repeat(32)}`, blobId: "", revision: 0n, payTo: "0x0000000000000000000000000000000000000000", amount: 0n, effectiveAt: 0n, exists: false },
    },
    journal: [line(0, "pinned", r0)],
    receipts: [],
  };
}

const status = (s: Snapshot) => Object.fromEntries(evaluate(s).checks.map((c) => [c.id, c.status]));
const failing = (s: Snapshot) => evaluate(s).checks.filter((c) => c.status === "fail").map((c) => c.id);

test("a clean file passes every check and is payable", async () => {
  const e = evaluate(await good());
  assert.equal(e.ok, true, JSON.stringify(e.checks.filter((c) => c.status !== "pass")));
  assert.deepEqual(
    e.checks.map((c) => c.id),
    ["company", "verified", "link", "control", "found", "author", "pinned", "fingerprint", "payee", "pending", "frozen", "expiry", "history"],
  );
  assert.equal(e.payable?.amount, 7_000_000n);
  assert.equal(e.payable?.payTo, ESCROW);
});

test("unknown company stops at the first check", async () => {
  const s = await good();
  s.company = null;
  const e = evaluate(s);
  assert.equal(e.ok, false);
  assert.deepEqual(e.checks.map((c) => c.id), ["company"]);
});

test("unverified company fails", async () => {
  const s = await good();
  s.company!.verified = false;
  assert.deepEqual(failing(s), ["verified"]);
});

test("Arc and Walrus naming different contracts breaks the link", async () => {
  const s = await good();
  s.identity!.payContract = "0x1111111111111111111111111111111111111111";
  assert.deepEqual(failing(s), ["link"]);
});

test("a guardian on Walrus that is not the contract's guardian breaks the link", async () => {
  const s = await good();
  s.contract!.guardian = THIEF;
  assert.deepEqual(failing(s), ["link"]);
});

test("a queued admin hand-over is a takeover in progress", async () => {
  const s = await good();
  s.contract!.pendingAdmin = THIEF;
  s.contract!.adminEffectiveAt = 1796990000n;
  assert.deepEqual(failing(s), ["control"]);
});

test("a contract with no guardian warns", async () => {
  const s = await good();
  s.contract!.guardian = "0x0000000000000000000000000000000000000000";
  s.identity!.arcGuardian = undefined;
  assert.equal(status(s).control, "warn");
});

test("stolen staff key: forged revision on Walrus, Arc still pins the real one", async () => {
  const s = await good();
  const forged = await revision(1, instructions(THIEF, { note: "UPDATED: new escrow wallet" }), true);
  s.closings[0].isPublicHead = false;
  s.closings.push(forged);
  const e = evaluate(s);
  assert.deepEqual(failing(s), ["fingerprint", "payee"]);
  assert.equal(e.payable, null, "never payable while the chains disagree");
  const forgedAudit = e.audit.revisions.find((r) => r.id === 1)!;
  assert.equal(forgedAudit.status, "never-pinned");
  assert.equal(status(s).history, "warn");
});

test("revoked author fails even when the hashes match", async () => {
  const s = await good();
  s.closings[0].authorCapRevoked = true;
  assert.deepEqual(failing(s), ["author"]);
});

test("payee change queued on Arc freezes payment", async () => {
  const s = await good();
  const r1 = await revision(1, instructions(THIEF), true);
  s.closings[0].isPublicHead = false;
  s.closings.push(r1);
  s.pin!.pending = { docHash: r1.docHash, blobId: "b1", revision: 1n, payTo: THIEF, amount: 7_000_000n, effectiveAt: 1796990000n, exists: true };
  s.journal.push(line(1, "change-queued", r1));
  const e = evaluate(s);
  assert.ok(failing(s).includes("pending"));
  assert.equal(e.audit.revisions[1].status, "queued");
  assert.equal(e.payable, null);
});

test("cancelled payee change leaves the old pin active and the change on record", async () => {
  const s = await good();
  const r1 = await revision(1, instructions(THIEF), false);
  const r2 = await revision(2, instructions(ESCROW), true);
  s.closings[0].isPublicHead = false;
  s.closings.push(r1, r2);
  s.journal.push(line(1, "change-queued", r1), line(2, "change-cancelled", r1, { actor: GUARD }), line(3, "pinned", r2));
  s.pin!.active = { ...s.pin!.active, docHash: r2.docHash, revision: 2n };
  const e = evaluate(s);
  assert.equal(e.ok, true, JSON.stringify(failing(s)));
  assert.deepEqual(e.audit.revisions.map((r) => r.status), ["superseded", "cancelled", "active"]);
  const cancel = e.audit.timeline.find((t) => t.kind === "change-cancelled")!;
  assert.match(cancel.text, /cancelled by 0x32B0/);
});

test("revisions written for a retired contract are not mistaken for unpinned forgeries", async () => {
  const s = await good();
  const old = await revision(0, instructions(ESCROW, { payContract: "0x1111111111111111111111111111111111111111" }), false);
  const cur = await revision(1, instructions(ESCROW), true);
  s.closings = [old, cur];
  s.journal = [line(0, "pinned", cur)];
  s.pin!.active = { ...s.pin!.active, docHash: cur.docHash, revision: 1n };
  const e = evaluate(s);
  assert.equal(status(s).history, "pass");
  assert.deepEqual(e.audit.revisions.map((r) => r.status), ["other-contract", "active"]);
  assert.deepEqual(e.audit.timeline.map((t) => `${t.source}:${t.revision}`), ["walrus:0", "walrus:1", "arc:1"]);
});

test("frozen file fails", async () => {
  const s = await good();
  s.pin!.active.frozen = true;
  assert.deepEqual(failing(s), ["frozen"]);
});

test("expired instructions fail", async () => {
  const s = await good();
  s.now = new Date("2027-01-02T00:00:00Z");
  assert.deepEqual(failing(s), ["expiry"]);
});

test("Arc pinning a document that is not on Walrus fails the history check", async () => {
  const s = await good();
  s.journal.push(line(1, "pinned", null, { revision: 7, docHash: `0x${"ab".repeat(32)}` }));
  assert.ok(failing(s).includes("history"));
  assert.equal(evaluate(s).audit.orphanPins.length, 1);
});

test("a receipt matching its Arc payment passes; a forged receipt fails", async () => {
  const s = await good();
  const r0 = s.closings[0];
  s.pin!.active.paid = 7_000_000n;
  s.pin!.active.closed = true;
  s.journal.push(line(1, "paid", r0, { actor: BUYER }), line(2, "closed", r0));
  const receipt: ReceiptDoc = {
    schema: "pinwire/receipt@1",
    company: "brindlemoor",
    fileNo: FILE,
    chain: "arc-testnet",
    payContract: PAY,
    journalIndex: 1,
    payer: BUYER,
    payTo: ESCROW,
    amount: "7000000",
    docHash: r0.docHash,
    revision: 0,
    txHash: `0x${"cd".repeat(32)}`,
    logIndex: 0,
    paidAt: NOW.toISOString(),
  };
  s.receipts = [await revision(0, receipt, true, "0xowner")];
  let e = evaluate(s);
  assert.equal(status(s).receipts, "pass");
  assert.equal(e.payable, null, "closed files are never payable");
  assert.match(e.checks.find((c) => c.id === "pinned")!.detail, /closed for good/);

  s.receipts = [await revision(0, { ...receipt, payTo: THIEF }, true, "0xowner")];
  e = evaluate(s);
  assert.equal(status(s).receipts, "fail");
  assert.match(e.audit.receipts[0].problem!, /payee differs/);
});

test("a payment with no receipt yet warns", async () => {
  const s = await good();
  s.journal.push(line(1, "paid", s.closings[0], { actor: BUYER, amount: 1_000_000n }));
  assert.equal(status(s).receipts, "warn");
});

test("forged email: unknown address fails, urgency warns", async () => {
  const s = await good();
  s.query.pastedEmail = `URGENT: our bank audit changed the wallet. Send 7.00 USDC to ${THIEF} today. File ${FILE}.`;
  const st = status(s);
  assert.equal(st["email-address"], "fail");
  assert.equal(st["email-tone"], "warn");
});

test("real email: every address is the pinned payee", async () => {
  const s = await good();
  s.query.pastedEmail = `Please follow file ${FILE} in Pinwire and pay ${ESCROW} through ${PAY}.`;
  assert.equal(status(s)["email-address"], "pass");
  assert.equal(evaluate(s).ok, true);
});

test("bank details in an email fail outright", async () => {
  const s = await good();
  s.query.pastedEmail = "Wire to routing 021000021, account number 123456789.";
  assert.equal(status(s)["email-address"], "fail");
});

test("reconcile places a never-pinned revision in the timeline as an alert", async () => {
  const s = await good();
  const forged = await revision(1, instructions(THIEF), false, "0xthief", true);
  const restored = await revision(2, instructions(ESCROW), true, "0xowner");
  const a = reconcile([...s.closings, forged, restored], [...s.journal, line(1, "pinned", restored)]);
  const kinds = a.timeline.map((t) => `${t.source}:${t.kind}:${t.revision}`);
  assert.deepEqual(kinds, ["walrus:published:0", "arc:pinned:0", "walrus:published:1", "walrus:published:2", "arc:pinned:2"]);
  assert.equal(a.timeline[2].tone, "alert");
  assert.match(a.timeline[2].text, /never pinned/);
});

test("with publish times known, the timeline follows the clock across both chains", async () => {
  const s = await good();
  const at = (min: number) => new Date(NOW.getTime() - (100 - min) * 60_000);
  s.closings[0].publishedAt = new Date(at(0).getTime() - 2_000); // published, then pinned at minute 0
  // a forgery published at minute 5, after a freeze at minute 3: placement alone would put it
  // before the next Arc line it does not refer to; the clock puts it where it happened
  const forged = { ...(await revision(1, instructions(THIEF), false, "0xthief", true)), publishedAt: at(5) };
  const journal = [s.journal[0], line(1, "frozen", null, { at: at(3) }), line(2, "unfrozen", null, { at: at(8) })];
  const a = reconcile([...s.closings, forged], journal);
  assert.deepEqual(
    a.timeline.map((t) => `${t.source}:${t.kind}`),
    ["walrus:published", "arc:pinned", "arc:frozen", "walrus:published", "arc:unfrozen"],
  );
});

test("a revision pinned in the same second it was published still reads publish, then pin", async () => {
  const s = await good();
  const t = s.journal[0].at.getTime();
  s.closings[0].publishedAt = new Date(t + 700); // Arc block time is truncated to the second
  const a = reconcile(s.closings, s.journal);
  assert.deepEqual(a.timeline.map((x) => x.source), ["walrus", "arc"]);
});

test("the author check names the exact cap that signed the revision", async () => {
  const s = await good();
  s.closings[0].authorCapRevoked = true;
  const c = evaluate(s).checks.find((x) => x.id === "author")!;
  assert.equal(c.status, "fail");
  assert.match(c.detail, /PublisherCap 0xcab0.*REVOKED/);
});

test("when the cap cannot be identified, a revoked cap on the author's address fails closed", async () => {
  const s = await good();
  Object.assign(s.closings[0], { capSource: "address", publisherCapId: null, authorCapRevoked: true });
  const c = evaluate(s).checks.find((x) => x.id === "author")!;
  assert.equal(c.status, "fail");
  assert.match(c.detail, /could not be identified/);
});

// ── the payment signature ──────────────────────────────────────────────────

test("signPayment signs a USDC ReceiveWithAuthorization bound to file, document and payee", async () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const ctx = arcContext("arc-testnet", "0xc8f327b3cc9d007f347f1a46188bd12f272b2cda");
  const docHash = `0x${"ab".repeat(32)}` as const;
  const signed = await signPayment(ctx, arcWallet(ctx, account), { payContract: PAY, fileNo: FILE, docHash, payTo: ESCROW, amount: 7_000_000n });
  const nonce = paymentNonce(ctx.chain.id, PAY, FILE, docHash, ESCROW, signed.auth.salt);
  const sig = `${signed.auth.r}${signed.auth.s.slice(2)}${signed.auth.v.toString(16)}` as `0x${string}`;
  const message = { from: account.address, to: PAY, value: 7_000_000n, validAfter: 0n, validBefore: signed.auth.validBefore, nonce };
  const domain = { ...USDC_EIP712, chainId: ctx.chain.id, verifyingContract: ARC_USDC };
  const signer = await recoverTypedDataAddress({ domain, types: RECEIVE_WITH_AUTHORIZATION_TYPES, primaryType: "ReceiveWithAuthorization", message, signature: sig });
  assert.equal(signer, account.address);
  // the same signature over a nonce for another payee recovers someone else
  const other = paymentNonce(ctx.chain.id, PAY, FILE, docHash, THIEF, signed.auth.salt);
  const wrong = await recoverTypedDataAddress({ domain, types: RECEIVE_WITH_AUTHORIZATION_TYPES, primaryType: "ReceiveWithAuthorization", message: { ...message, nonce: other }, signature: sig });
  assert.notEqual(wrong, account.address);
});
