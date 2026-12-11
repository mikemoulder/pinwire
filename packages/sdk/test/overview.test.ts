import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, type FileInput } from "../src/overview.js";
import type { JournalEntry, PinState } from "../src/arc.js";

const A = "0x00000000000000000000000000000000000000aa" as const;
const B = "0x00000000000000000000000000000000000000bb" as const;
const H = `0x${"11".repeat(32)}` as const;
const now = new Date("2026-12-12T12:00:00Z");

function pin(o: Partial<PinState["active"]> = {}, pending?: Partial<PinState["pending"]>): PinState {
  return {
    active: { docHash: H, blobId: "b", revision: 1n, payTo: A, amount: 7_000_000n, paid: 0n, pinnedAt: 1_765_000_000n, exists: true, frozen: false, closed: false, ...o },
    pending: { docHash: H, blobId: "", revision: 0n, payTo: B, amount: 0n, effectiveAt: BigInt(now.getTime() / 1000 + 600), exists: false, ...pending },
  };
}
const paid = (amount: bigint, i = 0): JournalEntry => ({ index: i, kind: "paid", at: new Date(now.getTime() - 3600_000 * (i + 1)), revision: 1, actor: B, payTo: A, docHash: H, amount });
const file = (fileNo: string, o: Partial<FileInput> = {}): FileInput => ({ fileNo, onWalrus: true, pin: pin(), journal: [], receipts: 0, ...o });

test("statuses come from the pin, and totals count only real closings", () => {
  const o = summarize("acme", [
    file("BT-1"),
    file("BT-2", { pin: pin({ paid: 3_000_000n }), journal: [paid(3_000_000n)], receipts: 1 }),
    file("BT-3", { pin: pin({ paid: 7_000_000n, closed: true }), journal: [paid(7_000_000n)], receipts: 1 }),
    file("E2E-X", { pin: pin({ paid: 7_000_000n }), journal: [paid(7_000_000n)], receipts: 1 }),
  ], now);
  assert.deepEqual(Object.fromEntries(o.files.map((f) => [f.fileNo, f.status])), { "BT-1": "open", "BT-2": "part-paid", "BT-3": "closed", "E2E-X": "paid" });
  assert.equal(o.totals.files, 3);
  assert.equal(o.totals.open, 2);
  assert.equal(o.totals.paid, 1);
  assert.equal(o.totals.received, 10_000_000n);
  assert.equal(o.totals.due, 11_000_000n);
  assert.equal(o.files.at(-1)!.fileNo, "E2E-X", "test files sort last");
  assert.equal(o.alerts.length, 0);
});

test("a file on Walrus that Arc never pinned is a high alert", () => {
  const o = summarize("acme", [file("BT-9", { pin: pin({ exists: false }) })], now);
  assert.equal(o.files[0].status, "unpinned");
  assert.equal(o.alerts[0].kind, "unpinned");
  assert.equal(o.alerts[0].severity, "high");
});

test("a pending payee change outranks a missing receipt and shows the countdown", () => {
  const o = summarize("acme", [
    file("BT-1", { pin: pin({ paid: 1n }), journal: [paid(1n)], receipts: 0 }),
    file("BT-2", { pin: pin({}, { exists: true }) }),
  ], now);
  assert.deepEqual(o.alerts.map((a) => a.kind), ["change-pending", "unreceipted"]);
  assert.match(o.alerts[0].text, /in 10 min/);
  assert.equal(o.files.find((f) => f.fileNo === "BT-2")!.pendingPayTo, B);
});

test("payments are receipted in order and listed newest first", () => {
  const o = summarize("acme", [file("BT-1", { pin: pin({ paid: 3n }), journal: [paid(1n, 0), paid(2n, 1)], receipts: 1 })], now);
  assert.deepEqual(o.payments.map((p) => [p.amount, p.receipted]), [[1n, true], [2n, false]]);
  assert.equal(o.alerts[0].text, "1 payment on Arc still waiting for a receipt on Walrus.");
});

test("a frozen file is on hold, not open", () => {
  const o = summarize("acme", [file("BT-1", { pin: pin({ frozen: true }) })], now);
  assert.equal(o.files[0].status, "frozen");
  assert.equal(o.totals.open, 0);
  assert.equal(o.alerts[0].kind, "frozen");
});
