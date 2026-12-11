// Live end-to-end test on Arc testnet and Walrus testnet. Opens a throwaway file, runs every
// attack and defence through the SDK, and after each step asserts the exact set of failing
// checks a buyer would see. Writes the results, with timings and transaction links, to
// docs/e2e.md.
//   npm run e2e
// Costs about 8 Walrus publishes (SUI + WAL) and a few cents of USDC gas on Arc.
import { writeFileSync } from "node:fs";
import {
  arcExplorerTx,
  controlOnArc,
  getPin,
  issueStaffCap,
  proposeAdminOnArc,
  revokeStaffCap,
  suiExplorerTx,
  usdc,
  type ReceiptDoc,
  type VerifyResult,
} from "@pinwire/sdk";
import { ARC_NET, ROOT, evm, loadDep, pinwire, saveDep, sui, wallet } from "./env.js";
import { closingInstructions } from "./demo-data.js";

const dep = loadDep();
const p = pinwire();
const fileNo = `E2E-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
const file = { ...dep, fileNo };
const owner = p.publisher(sui.owner);
const staff = p.publisher(sui.staff);
const doc = (payTo: `0x${string}`, note?: string) => closingInstructions(file, ARC_NET, payTo, { amountDue: "0.05", ...(note ? { note } : {}) });

interface Row {
  step: string;
  ms: number;
  expect: string;
  got: string;
  ok: boolean;
  links: string[];
}
const rows: Row[] = [];
let failures = 0;

const failing = (v: VerifyResult) =>
  v.checks
    .filter((c) => c.status === "fail")
    .map((c) => c.id)
    .sort()
    .join(",") || "none";

async function step(name: string, expectFails: string[], act: () => Promise<string[]>, extra?: (v: VerifyResult) => string | null) {
  const t0 = performance.now();
  let links: string[] = [];
  let got: string;
  let ok: boolean;
  try {
    links = await act();
    const v = await p.verify({ company: dep.companySlug!, fileNo });
    got = failing(v);
    const want = [...expectFails].sort().join(",") || "none";
    const problem = extra?.(v) ?? null;
    ok = got === want && !problem;
    if (problem) got += ` (${problem})`;
  } catch (e) {
    got = `threw: ${(e as Error).message.split("\n")[0]}`;
    ok = false;
  }
  const ms = Math.round(performance.now() - t0);
  if (!ok) failures++;
  rows.push({ step: name, ms, expect: [...expectFails].sort().join(", ") || "none", got, ok, links });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(46)} ${String(ms).padStart(6)} ms  fails: ${got}`);
}

const arcLink = (h: string) => `[Arc](${arcExplorerTx(ARC_NET, h)})`;
const suiLink = (d: string) => `[Sui](${suiExplorerTx(p.morse, d)})`;
const publish = async (session: typeof owner, cap: string, payTo: `0x${string}`, note?: string) => {
  const r = await p.publishInstructions(session, wallet(p, "title"), { publicationId: dep.publicationId!, publisherCapId: cap, instructions: doc(payTo, note) });
  return [suiLink(r.morse.digest), arcLink(r.arc.hash)];
};
const guardian = async (action: Parameters<typeof controlOnArc>[3], f?: string) => {
  const r = await controlOnArc(p.arc, wallet(p, "guardian"), dep.payContract!, action, f);
  return arcLink(r.hash);
};

console.log(`e2e on ${fileNo} (PinnedPay ${dep.payContract}, ${ARC_NET})\n`);
// The run revokes a staff key (step 3). It mints its own for the purpose, so the live demo's
// staff key, and every invoice it signed, stays trusted after the run.
const runCap = (await issueStaffCap(owner, dep.publicationId!, dep.ownerCapId!, sui.staff.toSuiAddress())).publisherCapId;
console.log(`run staff key ${runCap}\n`);
const started = new Date();

await step("Staff publishes, admin pins", [], () => publish(staff, runCap, evm.escrow.address));

await step("Stolen staff key writes a forged revision", ["fingerprint", "payee"], async () => {
  const r = await p.publishUnpinned(staff, { publicationId: dep.publicationId!, publisherCapId: runCap, instructions: doc(evm.attacker.address, "UPDATED: new escrow wallet") });
  return [suiLink(r.digest)];
}, (v) => (v.checks.find((c) => c.id === "history")?.status === "warn" ? null : "history should warn about the unpinned revision"));

let newCap = "";
await step("Owner revokes the staff key", ["author", "fingerprint", "payee"], async () => {
  const r = await revokeStaffCap(owner, dep.publicationId!, dep.ownerCapId!, runCap);
  return [suiLink(r.digest)];
});

await step("Owner restores the instructions", [], () => publish(owner, dep.ownerPublisherCapId!, evm.escrow.address));

// The new document is the Walrus head while Arc still enforces the old pin, so the
// fingerprint and payee checks fail along with the queued change.
await step("Stolen admin key queues a new payee", ["fingerprint", "payee", "pending"], () => publish(owner, dep.ownerPublisherCapId!, evm.attacker.address, "Payee change requested."), (v) =>
  v.payable ? "must not be payable" : null,
);

await step("Guardian vetoes the change and freezes", ["fingerprint", "frozen", "payee"], async () => [
  await guardian("cancelPending", fileNo),
  await guardian("freeze", fileNo),
]);

await step("Owner restores while frozen", ["frozen"], () => publish(owner, dep.ownerPublisherCapId!, evm.escrow.address));

await step("Admin key cannot lift the freeze", ["frozen"], async () => {
  try {
    await controlOnArc(p.arc, wallet(p, "title"), dep.payContract!, "unfreeze", fileNo);
    throw new Error("admin unfroze the file");
  } catch (e) {
    if (!/NotGuardian/.test((e as Error).message)) throw e;
  }
  return [];
});

await step("Guardian lifts the freeze", [], async () => [await guardian("unfreeze", fileNo)]);

await step("Stolen admin key proposes a takeover", ["control"], async () => {
  const r = await proposeAdminOnArc(p.arc, wallet(p, "title"), dep.payContract!, evm.attacker.address);
  return [arcLink(r.hash)];
});

await step("Guardian blocks the takeover", [], async () => [await guardian("cancelAdminTransfer")]);

let paidHash = "";
let settled = 0;
await step("Buyer signs, title company relays 0.01 USDC", [], async () => {
  const v = await p.verify({ company: dep.companySlug!, fileNo });
  const signed = await p.signPayment(v, wallet(p, "buyer"), usdc.parse("0.01"));
  const r = await p.submitPayment(wallet(p, "title"), signed);
  paidHash = r.hash;
  settled = r.settledMs;
  return [arcLink(r.hash)];
}, (v) => (v.journal.some((e) => e.kind === "paid") ? null : "journal has no payment"));

await step("A signature for a superseded document is refused", [], async () => {
  const v = await p.verify({ company: dep.companySlug!, fileNo });
  const stale = await p.signPayment(v, wallet(p, "buyer"), usdc.parse("0.01"));
  const links = await publish(owner, dep.ownerPublisherCapId!, evm.escrow.address); // same payee, new revision: pin moves
  try {
    await p.submitPayment(wallet(p, "title"), stale);
    throw new Error("a stale signature was accepted");
  } catch (e) {
    if (!/HashMismatch/.test((e as Error).message)) throw e;
  }
  return links;
});

await step("Watcher issues the receipt on Walrus", [], async () => {
  const issued = await p.issueReceipts(owner, { company: dep.companySlug!, publicationId: dep.publicationId!, publisherCapId: dep.ownerPublisherCapId! });
  return issued.map((r) => arcLink(r.txHash));
}, (v) => (v.checks.find((c) => c.id === "receipts")?.status === "pass" ? null : "receipts should pass"));

await step("A forged receipt on Walrus is caught", ["receipts"], async () => {
  const v = await p.verify({ company: dep.companySlug!, fileNo });
  const real = v.audit.receipts[0].receipt!;
  const forged: ReceiptDoc = { ...real, amount: usdc.parse("50").toString() };
  const r = await p.publishReceipt(owner, { publicationId: dep.publicationId!, publisherCapId: dep.ownerPublisherCapId!, receipt: forged });
  return [suiLink(r.digest)];
});

await step("Owner issues a new staff key", ["receipts"], async () => {
  const r = await issueStaffCap(owner, dep.publicationId!, dep.ownerCapId!, sui.staff.toSuiAddress());
  newCap = r.publisherCapId; // the run's replacement key; the demo's own key was never touched
  return [suiLink(r.digest)];
});

const pin = await getPin(p.arc, dep.payContract!, fileNo);
const total = rows.reduce((a, r) => a + r.ms, 0);
console.log(`\n${rows.length - failures}/${rows.length} steps as expected, ${(total / 1000).toFixed(0)} s. Paid ${usdc.format(pin.active.paid)} USDC, final in ${settled} ms.`);

const md = `# Live end-to-end run

\`npm run e2e\` runs every attack and defence against Arc testnet and Walrus testnet on a
fresh file, and after each step asserts exactly which checks a buyer's Verify fails.

- File: \`${fileNo}\` on PinnedPay [\`${dep.payContract}\`](${arcExplorerTx(ARC_NET, dep.payContract!).replace("/tx/", "/address/")})
- Run: ${started.toISOString().replace("T", " ").slice(0, 16)} UTC, ${(total / 1000).toFixed(0)} s in total
- Result: **${rows.length - failures} of ${rows.length} steps as expected**
- Signed payment final on Arc in ${settled} ms ([transaction](${arcExplorerTx(ARC_NET, paidHash)}))

| # | Step | Time | Expected failing checks | Observed | Transactions |
|---|---|---|---|---|---|
${rows.map((r, i) => `| ${i + 1} | ${r.step} | ${(r.ms / 1000).toFixed(1)} s | ${r.expect} | ${r.ok ? "as expected" : `**${r.got}**`} | ${r.links.join(" ")} |`).join("\n")}

Times include the step's own transactions and a full re-verify of both chains. Steps that
write to Walrus take longer because the blob is stored before the revision is published.
`;
writeFileSync(`${ROOT}docs/e2e.md`, md);
console.log("wrote docs/e2e.md");
process.exit(failures ? 1 : 0);
