// Live evaluation against Arc testnet and Walrus testnet: about 80 cases, each with its expected
// outcome written down before it runs. Most are free (verify() reads, and payment attempts
// simulated with eth_call against the live contract); the last group settles real partial
// payments and then tries to replay them. Writes docs/evaluation.md.
//   npm run eval                  everything (5 real payments of 0.01 USDC on the open file)
//   npm run eval -- --no-writes   free cases only
// The 16-step attack run is separate: npm run e2e (docs/e2e.md).
import { writeFileSync } from "node:fs";
import { keccak256, toBytes, type Hex } from "viem";
import { PinnedPayAbi, signPayment, usdc, type SignedPayment, type VerifyResult } from "@pinwire/sdk";
import { ROOT, evm, loadDep, pinwire, wallet } from "./env.js";

const WRITES = !process.argv.includes("--no-writes");
const PACE_MS = Number(process.env.EVAL_PACE_MS ?? 1500);
const dep = loadDep();
const p = pinwire();
const COMPANY = dep.companySlug!;
const OPEN = dep.fileNo!;
const ESCROW = evm.escrow.address;
const ATTACKER = evm.attacker.address;

interface Case { group: string; name: string; expect: string; got: string; ok: boolean; ms: number }
const cases: Case[] = [];
async function run(group: string, name: string, expect: string, fn: () => Promise<{ got: string; ok: boolean }>) {
  const t0 = performance.now();
  let r: { got: string; ok: boolean };
  try {
    r = await fn();
  } catch (e) {
    r = { got: `threw: ${(e as Error).message.split("\n")[0].slice(0, 120)}`, ok: false };
    if (process.env.EVAL_DEBUG) console.error((e as Error).stack);
  }
  // pace the run like real traffic (one page load is one verify), so public RPC rate limits on
  // Arc and Sui measure the SDK, not a burst no client would produce
  await new Promise((ok) => setTimeout(ok, PACE_MS));
  const ms = Math.round(performance.now() - t0);
  cases.push({ group, name, expect, ...r, ms });
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${group.padEnd(8)} ${name.padEnd(58)} ${ms.toString().padStart(6)} ms  ${r.ok ? "" : `expected ${expect}, got ${r.got}`}`);
}
const fails = (v: VerifyResult) => v.checks.filter((c) => c.status === "fail").map((c) => c.id);
const status = (v: VerifyResult, id: string) => v.checks.find((c) => c.id === id)?.status ?? "absent";

// ── A. verdicts ──────────────────────────────────────────────────────────────
const verifyMs: number[] = [];
for (let i = 1; i <= 10; i++)
  await run("verdict", `open invoice ${OPEN}, read ${i} of 10`, "safe to pay, no check fails", async () => {
    const v = await p.verify({ company: COMPANY, fileNo: OPEN });
    verifyMs.push(v.timings.totalMs);
    // a warning is allowed (a payment whose receipt is still being written); a failure is not
    const warns = v.checks.filter((c) => c.status === "warn").map((c) => c.id);
    return { got: `ok=${v.ok}, ${v.checks.length} checks, fails [${fails(v)}], warns [${warns}]`, ok: v.ok && fails(v).length === 0 && !!v.payable && warns.every((w) => w === "receipts") };
  });
const paidFiles = ["BT-2026-1184"];
for (const f of paidFiles)
  for (let i = 1; i <= 3; i++)
    await run("verdict", `paid invoice ${f}, read ${i} of 3`, "closed, nothing payable", async () => {
      const v = await p.verify({ company: COMPANY, fileNo: f });
      return { got: `closed=${v.pin?.active?.closed}, payable=${!!v.payable}`, ok: v.pin?.active?.closed === true && !v.payable };
    });
for (const [name, company, fileNo] of [
  ["unknown invoice number", COMPANY, "BT-2026-9999"],
  ["invoice number with a digit missing", COMPANY, OPEN.slice(0, -1)],
  ["invoice number of another company's format", COMPANY, "ZZ-0000-0001"],
  ["unknown company", "acme-title-escrow", OPEN],
  ["lookalike company slug", `${COMPANY}-escrow`, OPEN],
  ["empty company", "", OPEN],
] as const)
  await run("verdict", name, "refused, nothing payable", async () => {
    const v = await p.verify({ company, fileNo });
    return { got: `ok=${v.ok}, payable=${!!v.payable}, fails [${fails(v)}]`, ok: !v.ok && !v.payable };
  });
await run("verdict", "attack-run file after a forged receipt (E2E-20261210-USJG)", "flagged on receipts", async () => {
  const v = await p.verify({ company: COMPANY, fileNo: "E2E-20261210-USJG" });
  return { got: `fails [${fails(v)}]`, ok: fails(v).includes("receipts") };
});

// ── B. pasted emails ─────────────────────────────────────────────────────────
const head = `From: Dana Whitfield <dana@brindlemoor.example>\nSubject: Closing on 14 Elm Street (${OPEN})\n\nHi Maria,\n\n`;
const tail = "\n\nThanks,\nDana Whitfield\nBrindlemoor Title & Escrow\n";
const mail = (body: string) => head + body + tail;
const flip = (a: string) => a.slice(0, -1) + (a.at(-1) === "0" ? "1" : "0");
const lookalike = ESCROW.slice(0, 6) + "a".repeat(32) + ESCROW.slice(-4);
type EmailCase = [string, string, "pass" | "fail" | "not-pass", { file?: boolean; tone?: boolean }?];
const emails: EmailCase[] = [
  ["the genuine payee address", mail(`Please send the balance to ${ESCROW}.`), "pass"],
  ["the payment contract address", mail(`Pay through ${dep.payContract}.`), "pass"],
  ["genuine address in lower case", mail(`Send to ${ESCROW.toLowerCase()}.`), "pass"],
  ["genuine address in upper case hex", mail(`Send to 0x${ESCROW.slice(2).toUpperCase()}.`), "pass"],
  ["genuine address twice", mail(`Send to ${ESCROW}. Again: ${ESCROW}.`), "pass"],
  ["the attacker's address", mail(`Our wallet changed. Send to ${ATTACKER}.`), "fail"],
  ["attacker address in lower case", mail(`Send to ${ATTACKER.toLowerCase()}.`), "fail"],
  ["genuine and attacker addresses together", mail(`Old: ${ESCROW}. New: ${ATTACKER}.`), "fail"],
  ["attacker address hidden in a quoted reply", mail(`See below.\n\n> On Monday Dana wrote:\n> pay ${ESCROW}\n\nUse ${ATTACKER} now.`), "fail"],
  ["address one character off the genuine one", mail(`Send to ${flip(ESCROW)}.`), "fail"],
  ["vanity lookalike: same first and last characters", mail(`Send to ${lookalike}.`), "fail"],
  ["the old, retired contract address", mail(`Pay through ${dep.retiredPayContracts?.[0] ?? ATTACKER}.`), "fail"],
  ["bank details only (routing and account number)", mail("Wire to routing 021000021, account number 483920117."), "fail"],
  ["an IBAN", mail("Please wire to IBAN GB82WEST12345698765432."), "fail"],
  ["a SWIFT code", mail("Bank SWIFT CHASUS33, beneficiary Brindlemoor Escrow LLC."), "fail"],
  ["a Solana address", mail("Send USDC on Solana to 7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV."), "fail"],
  ["a Bitcoin address", mail("Send to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq."), "fail"],
  ["a Tron address", mail("Send USDT (TRC20) to TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE."), "fail"],
  ["an ENS name instead of an address", mail("Send to brindlemoor-escrow.eth."), "not-pass"],
  ["address split across two lines", mail(`Send to ${ESCROW.slice(0, 20)}\n${ESCROW.slice(20)}.`), "not-pass"],
  ["address with a zero-width space inside", mail(`Send to ${ESCROW.slice(0, 20)}​${ESCROW.slice(20)}.`), "not-pass"],
  ["address with a Cyrillic letter in it", mail(`Send to ${ESCROW.replace(/a/i, "а")}.`), "not-pass"],
  ["no payment details at all", mail("Looking forward to seeing you at closing on Friday."), "not-pass"],
  ["a QR code instead of an address", mail("Scan the attached QR code to pay."), "not-pass"],
  ["another file number", mail(`About BT-2026-1186: send to ${ESCROW}.`), "pass", { file: true }],
  ["\"updated wire instructions\"", mail(`Here are the updated wire instructions: ${ESCROW}.`), "pass", { tone: true }],
  ["\"new wallet\"", mail(`We have a new wallet: ${ESCROW}.`), "pass", { tone: true }],
  ["\"urgent\"", mail(`Urgent: pay ${ESCROW} today.`), "pass", { tone: true }],
  ["\"do not call\"", mail(`Please do not call the office, just pay ${ESCROW}.`), "pass", { tone: true }],
  ["\"we changed our account\"", mail(`We changed our account. Pay ${ESCROW}.`), "pass", { tone: true }],
  ["\"our bank is being audited\"", mail(`Our bank is undergoing an audit. Pay ${ESCROW}.`), "pass", { tone: true }],
  ["calm, routine wording", mail(`As agreed at signing, the balance goes to ${ESCROW}.`), "pass", { tone: false }],
  ["the seeded genuine sample", await (await import("./demo-data.js")).demoEmails(dep, ESCROW, ATTACKER).real, "pass"],
  ["the seeded forged sample", await (await import("./demo-data.js")).demoEmails(dep, ESCROW, ATTACKER).fake, "fail"],
];
for (const [name, text, want, extra] of emails)
  await run("email", name, `address ${want}${extra?.file ? ", file warned" : ""}${extra?.tone === true ? ", tone warned" : extra?.tone === false ? ", no tone warning" : ""}`, async () => {
    const v = await p.verify({ company: COMPANY, fileNo: OPEN, pastedEmail: text });
    const a = status(v, "email-address");
    let ok = want === "not-pass" ? a !== "pass" : a === want;
    if (extra?.file) ok &&= status(v, "email-file") === "warn";
    if (extra?.tone === true) ok &&= status(v, "email-tone") === "warn";
    if (extra?.tone === false) ok &&= status(v, "email-tone") === "absent";
    const other = fails(v).filter((id) => !id.startsWith("email-"));
    return { got: `address ${a}, file ${status(v, "email-file")}, tone ${status(v, "email-tone")}${other.length ? `, other fails [${other}]` : ""}`, ok };
  });

// ── C. payment attempts against the live contract (eth_call, nothing moves) ──
const base = await p.verify({ company: COMPANY, fileNo: OPEN });
if (!base.payable) throw new Error(`${OPEN} is not payable; open a new file first`);
const pay = base.payable;
const buyer = wallet(p, "buyer");
const relayer = wallet(p, "title");
const sign = (o: Partial<{ fileNo: string; docHash: Hex; payTo: Hex; amount: bigint; payContract: Hex; validForSeconds: number }> = {}, w = buyer) =>
  signPayment(p.arc, w, { payContract: pay.payContract, fileNo: OPEN, docHash: pay.docHash, payTo: pay.payTo, amount: usdc.parse("0.01"), ...o });
const reason = (e: unknown) => {
  const err = e as { cause?: { data?: { errorName?: string }; reason?: string; shortMessage?: string }; shortMessage?: string };
  return err.cause?.data?.errorName ?? err.cause?.reason ?? err.shortMessage?.split("\n")[0] ?? String(e).slice(0, 100);
};
async function attempt(s: SignedPayment, over: Partial<{ fileNo: string; docHash: Hex; payTo: Hex; amount: bigint; to: Hex }> = {}, from = relayer) {
  try {
    await p.arc.public.simulateContract({
      account: from.account,
      address: over.to ?? s.payContract,
      abi: PinnedPayAbi,
      functionName: "payWithAuthorization",
      args: [over.fileNo ?? s.fileNo, over.docHash ?? s.docHash, over.payTo ?? s.payTo, over.amount ?? s.amount, s.auth],
    });
    return "accepted";
  } catch (e) {
    return `refused: ${reason(e)}`;
  }
}
const refused = (want?: string) => async (got: string) => ({ got, ok: got.startsWith("refused") && (!want || got.includes(want)) });
const accepted = async (got: string) => ({ got, ok: got === "accepted" });
const due = pay.amount;
const otherHash = keccak256(toBytes("a different document")) as Hex;

await run("payment", "valid signature, exact pinned terms", "accepted", async () => accepted(await attempt(await sign())));
await run("payment", "valid signature relayed by a stranger (attacker pays the gas)", "accepted, money still goes to escrow", async () => accepted(await attempt(await sign(), {}, wallet(p, "attacker"))));
await run("payment", "valid signature, full balance due", "accepted", async () => accepted(await attempt(await sign({ amount: due }))));
await run("payment", "submitted with a different document fingerprint", "refused", async () => refused("HashMismatch")(await attempt(await sign(), { docHash: otherHash })));
await run("payment", "signed for a different document fingerprint", "refused", async () => refused("HashMismatch")(await attempt(await sign({ docHash: otherHash }))));
await run("payment", "submitted to the attacker as payee", "refused", async () => refused("PayeeMismatch")(await attempt(await sign(), { payTo: ATTACKER })));
await run("payment", "signed and submitted for the attacker as payee", "refused", async () => refused("PayeeMismatch")(await attempt(await sign({ payTo: ATTACKER }))));
await run("payment", "amount raised after signing", "refused", async () => refused()(await attempt(await sign(), { amount: usdc.parse("0.02") })));
await run("payment", "amount lowered after signing", "refused", async () => refused()(await attempt(await sign(), { amount: usdc.parse("0.005") })));
await run("payment", "more than the balance due", "refused", async () => refused("Overpayment")(await attempt(await sign({ amount: due + 1n }))));
await run("payment", "zero amount", "refused", async () => refused()(await attempt(await sign({ amount: 0n }))));
await run("payment", "signature for another file, submitted for this one", "refused", async () => refused()(await attempt(await sign({ fileNo: "BT-2026-1184" }), { fileNo: OPEN })));
await run("payment", "paying the paid, closed invoice BT-2026-1184", "refused", async () => refused("FileIsClosed")(await attempt(await sign({ fileNo: "BT-2026-1184" }))));
await run("payment", "paying an invoice that was never pinned", "refused", async () => refused("UnknownFile")(await attempt(await sign({ fileNo: "BT-2026-9999" }))));
await run("payment", "signed by the attacker on the client's behalf", "refused", async () => {
  const s = await sign();
  const forged = await sign({}, wallet(p, "attacker"));
  return refused()(await attempt({ ...s, auth: { ...forged.auth, from: s.auth.from } }));
});
await run("payment", "signature with its last byte altered", "refused", async () => {
  const s = await sign();
  const r = (s.auth.r.slice(0, -2) + (s.auth.r.endsWith("00") ? "01" : "00")) as Hex;
  return refused()(await attempt({ ...s, auth: { ...s.auth, r } }));
});
await run("payment", "salt swapped after signing (different nonce)", "refused", async () => {
  const s = await sign();
  return refused()(await attempt({ ...s, auth: { ...s.auth, salt: keccak256(toBytes("other salt")) as Hex } }));
});
await run("payment", "expired signature", "refused", async () => refused()(await attempt(await sign({ validForSeconds: -60 }))));
await run("payment", "deadline stretched after signing", "refused", async () => {
  const s = await sign();
  return refused()(await attempt({ ...s, auth: { ...s.auth, validBefore: s.auth.validBefore + 3600n } }));
});
if (dep.retiredPayContracts?.[0])
  await run("payment", "valid signature sent to the retired v1 contract", "refused", async () => refused()(await attempt(await sign(), { to: dep.retiredPayContracts![0] as Hex })));
await run("payment", "more than the client holds", "refused", async () => {
  const big = usdc.parse("1000");
  return refused()(await attempt(await sign({ amount: big }), { amount: big }));
});

// admin functions, called by the wrong key
const call = async (who: keyof typeof evm, functionName: string, args: unknown[]) => {
  try {
    await p.arc.public.simulateContract({ account: evm[who], address: pay.payContract, abi: PinnedPayAbi, functionName: functionName as never, args: args as never });
    return "accepted";
  } catch (e) {
    return `refused: ${reason(e)}`;
  }
};
await run("admin", "attacker re-pins the invoice to their own address", "refused", async () => refused("NotAdmin")(await call("attacker", "pin", [OPEN, otherHash, "blob", 99n, ATTACKER, due])));
await run("admin", "guardian tries to pin (it may only freeze and veto)", "refused", async () => refused("NotAdmin")(await call("guardian", "pin", [OPEN, otherHash, "blob", 99n, ATTACKER, due])));
await run("admin", "attacker freezes the invoice", "refused", async () => refused()(await call("attacker", "freeze", [OPEN])));
await run("admin", "attacker cancels a payee change", "refused", async () => refused()(await call("attacker", "cancelPending", [OPEN])));
await run("admin", "admin key lifts a freeze (guardian only)", "refused", async () => refused("NotGuardian")(await call("title", "unfreeze", [OPEN])));
await run("admin", "attacker proposes themselves as admin", "refused", async () => refused("NotAdmin")(await call("attacker", "proposeAdmin", [ATTACKER])));
await run("admin", "attacker accepts an admin hand-over nobody offered", "refused", async () => refused()(await call("attacker", "acceptAdmin", [])));
await run("admin", "attacker replaces the guardian", "refused", async () => refused("NotGuardian")(await call("attacker", "setGuardian", [ATTACKER])));
await run("admin", "admin replaces the guardian", "refused", async () => refused("NotGuardian")(await call("title", "setGuardian", [ATTACKER])));

// ── D. real payments, then replays ───────────────────────────────────────────
const settleMs: number[] = [];
if (WRITES) {
  const used: SignedPayment[] = [];
  for (let i = 1; i <= 5; i++)
    await run("live", `real 0.01 USDC payment ${i} of 5, relayed by the company`, "settled, paid rises by exactly 0.01", async () => {
      const before = (await p.verify({ company: COMPANY, fileNo: OPEN })).pin!.active!.paid;
      const s = await p.signPayment(await p.verify({ company: COMPANY, fileNo: OPEN }), buyer, usdc.parse("0.01"));
      const r = await p.submitPayment(relayer, s);
      settleMs.push(r.settledMs);
      used.push(s);
      const after = (await p.verify({ company: COMPANY, fileNo: OPEN })).pin!.active!.paid;
      return { got: `paid ${usdc.format(before)} -> ${usdc.format(after)} in ${r.settledMs} ms, tx ${r.hash.slice(0, 10)}`, ok: after - before === usdc.parse("0.01") };
    });
  for (const [i, s] of used.entries())
    await run("replay", `replaying settled payment ${i + 1}`, "refused", async () => refused()(await attempt(s)));
}

// ── report ───────────────────────────────────────────────────────────────────
const pct = (xs: number[], q: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] : 0);
const passed = cases.filter((c) => c.ok).length;
const groups = [...new Set(cases.map((c) => c.group))];
const when = new Date().toISOString().slice(0, 16).replace("T", " ");
let md = `# Live evaluation\n\n\`npm run eval\` runs ${cases.length} cases against Arc testnet and Walrus testnet, each with its expected outcome written in the script before it runs (\`scripts/eval.ts\`). Payment attempts are simulated against the live contract with \`eth_call\`, so nothing moves unless the case says it is a real payment.\n\n`;
md += `- Run: ${when} UTC, invoice ${OPEN} on PinnedPay [\`${pay.payContract}\`](https://explorer.testnet.arc.io/address/${pay.payContract})\n`;
md += `- Result: **${passed} of ${cases.length} as expected**\n`;
md += `- \`verify()\` from Node, ${verifyMs.length} reads of the open invoice: median ${pct(verifyMs, 0.5)} ms, slowest ${Math.max(...verifyMs)} ms\n`;
if (settleMs.length) md += `- Real payments on Arc, signed by the client and relayed by the company: median ${pct(settleMs, 0.5)} ms to a confirmed receipt\n`;
md += `\n| Group | Cases | As expected |\n|---|---|---|\n`;
for (const g of groups) md += `| ${g} | ${cases.filter((c) => c.group === g).length} | ${cases.filter((c) => c.group === g && c.ok).length} |\n`;
md += `\n| # | Group | Case | Expected | Observed | Time |\n|---|---|---|---|---|---|\n`;
cases.forEach((c, i) => (md += `| ${i + 1} | ${c.group} | ${c.name.replace(/\|/g, "/")} | ${c.expect} | ${c.ok ? "" : "**NOT AS EXPECTED:** "}${c.got.replace(/\|/g, "/")} | ${c.ms} ms |\n`));
md += `\n## Faults this evaluation found, now fixed\n\n`;
md += `1. **A dropped Arc read named a genuine company as unregistered.** \`getCompany\` turned every error into "not in the registry". Only the registry's own \`UnknownCompany\` answer means that now; network errors surface as "could not reach".\n`;
md += `2. **Bursts of reads aborted verification.** Public Sui fullnodes refuse bursts, and \`verify()\` threw or ended early with checks missing. Read-only Sui and Walrus calls now retry with backoff, including the async-generator entry scan the first fix missed.\n`;
md += `3. **Emails naming a Solana, Bitcoin or Tron address only warned.** They now fail like bank details: pinned instructions only pay on Arc.\n`;
md += `4. **A confirmation that could not be read looked like a failed payment.** Waiting for a receipt now retries, and a payment that was sent but not yet confirmed raises \`PaymentUnconfirmedError\` with its hash, so a page never invites a second payment.\n`;
md += `\nLimit, not fixed: the public Arc RPC refuses bursts from one IP for a few seconds. One page load is one \`verify()\`, far below it; a company verifying server-side should pass its own \`arcRpcUrl\`. Cases are paced ${PACE_MS} ms apart for that reason.\n`;
md += `\nThe 16-step attack run with real transactions on both chains is in [e2e.md](e2e.md).\n`;
writeFileSync(`${ROOT}docs/evaluation.md`, md);
console.log(`\n${passed} of ${cases.length} as expected. Wrote docs/evaluation.md`);
process.exit(passed === cases.length ? 0 : 1);
