// The verdict, as a pure function of what was read from the two chains.
//
// Pinwire.verify() is split in two: snapshot() does every network read (Arc registry, pin,
// journal and contract roles; Walrus identity, instruction revisions and receipts), and
// evaluate() turns that snapshot into checks. evaluate() does no I/O and reads no clock
// except `snap.now`, so every check is unit-tested against tampered snapshots
// (packages/sdk/test/evaluate.test.ts).
import type { Company, JournalEntry, PayContractInfo, PinState } from "./arc.js";
import { usdc } from "./arc.js";
import type { EmailFindings, Instructions } from "./instructions.js";
import { scanEmail } from "./instructions.js";
import type { RevisionView } from "./morse.js";

export interface IdentityDoc {
  schema: "pinwire/identity@1";
  slug: string;
  name: string;
  arcNetwork: "arc-testnet" | "arc-mainnet";
  registry: `0x${string}`;
  payContract: `0x${string}`;
  arcAdmin: `0x${string}`;
  /** PinnedPay v2: the owner's cold key. Optional so v1 identity documents still read. */
  arcGuardian?: `0x${string}`;
}

/** What the receipts watcher writes to Walrus for each Arc payment. */
export interface ReceiptDoc {
  schema: "pinwire/receipt@1";
  company: string;
  fileNo: string;
  chain: "arc-testnet" | "arc-mainnet";
  payContract: `0x${string}`;
  /** index of the Paid line in PinnedPay.journal(fileNo): the on-chain record it attests */
  journalIndex: number;
  payer: `0x${string}`;
  payTo: `0x${string}`;
  /** USDC base units (6 decimals), as a decimal string */
  amount: string;
  docHash: `0x${string}`;
  revision: number;
  txHash: `0x${string}`;
  /** position of the Paid event in that transaction's logs */
  logIndex: number;
  paidAt: string;
}

export type CheckStatus = "pass" | "fail" | "warn";
export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface Snapshot {
  query: { company: string; fileNo: string; pastedEmail?: string };
  now: Date;
  company: Company | null;
  contract: PayContractInfo | null;
  identity: IdentityDoc | null;
  /** every revision of closings/<fileNo> on Walrus, oldest first */
  closings: RevisionView[];
  pin: PinState | null;
  journal: JournalEntry[];
  /** every revision of receipts/<fileNo> on Walrus, oldest first */
  receipts: RevisionView[];
}

// ── reconciling Walrus revisions with the Arc journal ────────────────────────

/** "other-contract": the document names a different PinnedPay (e.g. one the company retired),
 *  so this contract's journal is not where its pin would be. */
export type RevisionStatus = "active" | "superseded" | "queued" | "cancelled" | "never-pinned" | "other-contract";

export interface RevisionAudit {
  id: number;
  docHash: `0x${string}`;
  payTo: `0x${string}` | null;
  author: string;
  publisherCapId: string | null;
  publishedAt: Date | null;
  authorCapRevoked: boolean | null;
  isPublicHead: boolean;
  status: RevisionStatus;
  /** journal lines on Arc that refer to this exact revision and fingerprint */
  arcEntries: number[];
}

export interface ReceiptAudit {
  revision: number;
  receipt: ReceiptDoc | null;
  /** the journal line it attests, when it exists and every field agrees */
  matches: number | null;
  problem: string | null;
}

export interface TimelineItem {
  at: Date | null;
  source: "arc" | "walrus";
  kind: string;
  revision: number | null;
  journalIndex: number | null;
  tone: "ok" | "info" | "alert";
  text: string;
}

export interface Audit {
  revisions: RevisionAudit[];
  /** Arc pins or queued changes whose (revision, fingerprint) is not on Walrus */
  orphanPins: JournalEntry[];
  receipts: ReceiptAudit[];
  /** Paid lines on Arc with no matching receipt on Walrus yet */
  unreceipted: JournalEntry[];
  timeline: TimelineItem[];
}

const lower = (s: string | null | undefined) => (s ?? "").toLowerCase();
const sameAddr = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && lower(a) === lower(b);
export const short = (s: string) => (s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);
const ZERO = "0x0000000000000000000000000000000000000000";

const refers = (e: JournalEntry, r: RevisionView) => e.revision === r.id && lower(e.docHash) === lower(r.docHash);

/**
 * Match every Walrus revision of the file against the Arc journal, and every receipt on
 * Walrus against the Paid line it claims. Pure: the same inputs give the same audit.
 */
export function reconcile(closings: RevisionView[], journal: JournalEntry[], receipts: RevisionView[] = [], payContract?: `0x${string}`): Audit {
  // The pin in force, by replaying the journal (a cancel only drops a queued change).
  let activeIdx = -1;
  for (const e of journal) if (e.kind === "pinned" || e.kind === "change-promoted") activeIdx = e.index;
  const active = activeIdx >= 0 ? journal[activeIdx] : null;

  const revisions: RevisionAudit[] = closings.map((r) => {
    const mine = journal.filter((e) => refers(e, r));
    const pinned = mine.some((e) => e.kind === "pinned" || e.kind === "change-promoted");
    const queued = mine.filter((e) => e.kind === "change-queued");
    const cancelled = mine.some((e) => e.kind === "change-cancelled");
    const json = r.json as Partial<Instructions> | null;
    const elsewhere = !!payContract && !!json?.payContract && !sameAddr(json.payContract, payContract);
    let status: RevisionStatus;
    if (active && refers(active, r)) status = "active";
    else if (elsewhere && !mine.length) status = "other-contract";
    else if (pinned) status = "superseded";
    else if (queued.length && !cancelled) status = "queued";
    else if (queued.length) status = "cancelled";
    else status = "never-pinned";
    return {
      id: r.id,
      docHash: r.docHash,
      payTo: (json?.payTo as `0x${string}`) ?? null,
      author: r.author,
      publisherCapId: r.publisherCapId ?? null,
      publishedAt: r.publishedAt ?? null,
      authorCapRevoked: r.authorCapRevoked,
      isPublicHead: r.isPublicHead,
      status,
      arcEntries: mine.map((e) => e.index),
    };
  });

  const orphanPins = journal.filter(
    (e) => (e.kind === "pinned" || e.kind === "change-queued" || e.kind === "change-promoted") && !closings.some((r) => refers(e, r)),
  );

  const receiptAudits: ReceiptAudit[] = receipts.map((rv) => {
    const doc = rv.json as ReceiptDoc | null;
    if (!doc || doc.schema !== "pinwire/receipt@1") return { revision: rv.id, receipt: null, matches: null, problem: "not a Pinwire receipt" };
    const line = journal[doc.journalIndex];
    let problem: string | null = null;
    if (!line || line.kind !== "paid") problem = `Arc has no payment at journal line ${doc.journalIndex}`;
    else if (!sameAddr(line.actor, doc.payer)) problem = `payer differs from Arc (${short(line.actor)})`;
    else if (!sameAddr(line.payTo, doc.payTo)) problem = `payee differs from Arc (${short(line.payTo)})`;
    else if (line.amount.toString() !== doc.amount) problem = `amount differs from Arc (${usdc.format(line.amount)} USDC)`;
    else if (lower(line.docHash) !== lower(doc.docHash) || line.revision !== doc.revision) problem = "document differs from Arc";
    return { revision: rv.id, receipt: doc, matches: problem ? null : doc.journalIndex, problem };
  });
  const receipted = new Set(receiptAudits.map((r) => r.matches).filter((x): x is number => x !== null));
  const unreceipted = journal.filter((e) => e.kind === "paid" && !receipted.has(e.index));

  // Timeline: Arc lines in order, each Walrus revision placed just before the first Arc
  // line that refers to it, and never-pinned revisions after the line before them.
  const timeline: TimelineItem[] = [];
  const placed = new Set<number>();
  const putRevision = (ra: RevisionAudit) => {
    if (placed.has(ra.id)) return;
    placed.add(ra.id);
    const who = `${short(ra.author)}${ra.authorCapRevoked ? ` (${ra.publisherCapId ? `PublisherCap ${short(ra.publisherCapId)}` : "key"} since revoked)` : ""}`;
    const payee = ra.payTo ? `, payee ${short(ra.payTo)}` : "";
    const other = ra.status === "other-contract";
    timeline.push({
      at: ra.publishedAt,
      source: "walrus",
      kind: "published",
      revision: ra.id,
      journalIndex: null,
      tone: ra.status === "never-pinned" ? "alert" : "info",
      text:
        ra.status === "never-pinned"
          ? `Revision ${ra.id} published by ${who}${payee}. Arc never pinned it, so no payment can follow it.`
          : other
            ? `Revision ${ra.id} published by ${who}${payee}, for an earlier PinnedPay contract the company has retired.`
            : `Revision ${ra.id} published by ${who}${payee}.`,
    });
  };
  const describe = (e: JournalEntry): Pick<TimelineItem, "tone" | "text"> => {
    switch (e.kind) {
      case "pinned":
        return { tone: "ok", text: `Pinned revision ${e.revision} on Arc: ${usdc.format(e.amount)} USDC to ${short(e.payTo)}.` };
      case "change-queued":
        return { tone: "alert", text: `Payee change to ${short(e.payTo)} queued by ${short(e.actor)}. Payments frozen until it clears or is cancelled.` };
      case "change-cancelled":
        return { tone: "ok", text: `Payee change to ${short(e.payTo)} cancelled by ${short(e.actor)}.` };
      case "change-promoted":
        return { tone: "alert", text: `Payee change took effect: payments now go to ${short(e.payTo)}.` };
      case "paid":
        return { tone: "ok", text: `${short(e.actor)} paid ${usdc.format(e.amount)} USDC to ${short(e.payTo)} against revision ${e.revision}.` };
      case "frozen":
        return { tone: "alert", text: `File frozen by ${short(e.actor)}.` };
      case "unfrozen":
        return { tone: "ok", text: `File unfrozen by ${short(e.actor)}.` };
      case "closed":
        return { tone: "ok", text: `Paid in full (${usdc.format(e.amount)} USDC). The file is closed and can never change.` };
    }
  };
  for (const e of journal) {
    for (const ra of revisions) if (!placed.has(ra.id) && ra.arcEntries.includes(e.index)) {
      // earlier revisions Arc never refers to (forgeries, or ones for a retired contract) go first
      for (const earlier of revisions) if (earlier.id < ra.id && earlier.arcEntries.length === 0) putRevision(earlier);
      putRevision(ra);
    }
    timeline.push({ at: e.at, source: "arc", kind: e.kind, revision: e.kind === "frozen" || e.kind === "unfrozen" ? null : e.revision, journalIndex: e.index, ...describe(e) });
  }
  for (const ra of revisions) putRevision(ra);

  // With every Walrus publish time known (from its Sui transaction), order both chains by the
  // clock. Arc block times are whole seconds, so compare at that resolution and let the
  // placement above break ties: a revision is published before the pin that refers to it.
  if (timeline.every((t) => t.at)) {
    const sec = (t: TimelineItem) => Math.floor(t.at!.getTime() / 1000);
    const order = new Map(timeline.map((t, i) => [t, i]));
    timeline.sort((a, b) => sec(a) - sec(b) || order.get(a)! - order.get(b)!);
  }

  return { revisions, orphanPins, receipts: receiptAudits, unreceipted, timeline };
}

// ── the checks ───────────────────────────────────────────────────────────────

export interface Evaluation {
  ok: boolean;
  checks: Check[];
  instructions: Instructions | null;
  current: RevisionView | null;
  email: EmailFindings | null;
  audit: Audit;
  payable: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; payTo: `0x${string}`; amount: bigint } | null;
}

const utc = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export function evaluate(s: Snapshot): Evaluation {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string) => checks.push({ id, label, status, detail });
  const fileNo = s.query.fileNo;
  const email = s.query.pastedEmail ? scanEmail(s.query.pastedEmail) : null;
  const audit = reconcile(s.closings, s.journal, s.receipts, s.company?.payContract);
  const out: Evaluation = { ok: false, checks, instructions: null, current: null, email, audit, payable: null };
  const done = () => ((out.ok = checks.length > 0 && !checks.some((c) => c.status === "fail")), out);

  // 1. the company, from the registry on Arc
  const company = s.company;
  if (!company) {
    add("company", "Company is registered", "fail", `"${s.query.company}" is not in the Pinwire registry on Arc.`);
    return done();
  }
  add("company", "Company is registered", "pass", `${company.morseSlug} → Morse publication ${short(company.morsePublication)}`);
  add(
    "verified",
    "Company identity verified",
    company.verified ? "pass" : "fail",
    company.verified ? "Registry operator verified this company." : "This company has not been verified. Do not send money.",
  );

  // 2. the two chains point at each other
  const c = s.contract;
  const id = s.identity;
  const linkProblems: string[] = [];
  if (!c) linkProblems.push("the PinnedPay contract could not be read");
  else {
    if (c.morsePublication !== company.morsePublication) linkProblems.push("the Arc contract names a different Morse publication");
    if (!sameAddr(c.admin, company.admin)) linkProblems.push("the contract's admin is not the registered admin");
  }
  if (!id) linkProblems.push("the company has no identity document on Walrus");
  else {
    if (!sameAddr(id.payContract, company.payContract)) linkProblems.push("Walrus names a different Arc contract");
    if (!sameAddr(id.arcAdmin, company.admin)) linkProblems.push("Walrus names a different Arc admin");
    if (id.arcGuardian && c && !sameAddr(id.arcGuardian, c.guardian)) linkProblems.push("Walrus names a different guardian key");
  }
  add(
    "link",
    "Arc and Walrus identities match",
    linkProblems.length ? "fail" : "pass",
    linkProblems.length
      ? `${linkProblems.join("; ")}.`
      : `Arc contract names this Morse publication, and the publication names this contract${id?.arcGuardian ? ", its admin and its guardian" : " and its admin"}.`,
  );

  // 3. who can move the money
  if (c) {
    const hasGuardian = !!c.guardian && !sameAddr(c.guardian, ZERO) && !sameAddr(c.guardian, c.admin);
    const takeover = !!c.pendingAdmin && !sameAddr(c.pendingAdmin, ZERO);
    add(
      "control",
      "Two keys guard the payee",
      takeover ? "fail" : hasGuardian ? "pass" : "warn",
      takeover
        ? `A hand-over of the contract to ${short(c.pendingAdmin)} is queued, effective ${utc(new Date(Number(c.adminEffectiveAt) * 1000))}. Do not pay; call the title company on a number you already have.`
        : hasGuardian
          ? `Admin ${short(c.admin)} pins; guardian ${short(c.guardian)} can freeze and veto. A new payee waits ${Number(c.cooldown)} s in public.`
          : "This contract has a single admin key and no guardian.",
    );
  }

  // 4. the instructions on Walrus
  const current = s.closings.find((v) => v.isPublicHead) ?? null;
  if (!current) {
    add("found", "Instructions published", "fail", `No published instructions for ${fileNo}.`);
    return done();
  }
  out.current = current;
  const instr = current.json as Instructions | null;
  out.instructions = instr;
  add("found", "Instructions published", "pass", `Revision ${current.id} of ${s.closings.length}, stored on Walrus.`);
  add(
    "author",
    "Published by an authorised staff key",
    current.authorCapRevoked === false ? "pass" : "fail",
    current.authorCapRevoked === null
      ? `Author ${short(current.author)} holds no PublisherCap for this company.`
      : current.capSource === "transaction"
        ? `Revision ${current.id} was published by ${short(current.author)} with PublisherCap ${short(current.publisherCapId!)}${
            current.authorCapRevoked ? ", which has been REVOKED. Whoever holds that key is no longer trusted." : ", still active."
          }`
        : current.authorCapRevoked
          ? `Author ${short(current.author)} has had a PublisherCap revoked, and the cap behind this revision could not be identified.`
          : `Author ${short(current.author)} holds only active PublisherCaps.`,
  );

  // 5. the pin on Arc
  const pin = s.pin;
  if (!pin || !pin.active.exists) {
    add("pinned", "Fingerprint pinned on Arc", "fail", "The company has not pinned these instructions on Arc.");
    return done();
  }
  const owed = pin.active.amount - pin.active.paid;
  add(
    "pinned",
    "Fingerprint pinned on Arc",
    "pass",
    `File ${fileNo}, pinned ${utc(new Date(Number(pin.active.pinnedAt) * 1000))}. ${
      pin.active.closed ? `Paid in full (${usdc.format(pin.active.paid)} USDC); closed for good.` : `${usdc.format(owed)} of ${usdc.format(pin.active.amount)} USDC outstanding.`
    }`,
  );
  const hashOk = lower(pin.active.docHash) === lower(current.docHash);
  const revOk = Number(pin.active.revision) === current.id;
  add(
    "fingerprint",
    "Walrus document matches Arc fingerprint",
    hashOk && revOk ? "pass" : "fail",
    hashOk && revOk
      ? `sha256 ${short(current.docHash)} matches the pin (revision ${current.id}).`
      : `Walrus revision ${current.id} hashes to ${short(current.docHash)}, but Arc pins revision ${pin.active.revision} (${short(pin.active.docHash)}). The two chains disagree.`,
  );
  const payeeOk = !!instr && sameAddr(instr.payTo, pin.active.payTo) && sameAddr(instr.payContract, company.payContract);
  add(
    "payee",
    "Payee is consistent",
    payeeOk ? "pass" : "fail",
    payeeOk ? `Funds go to ${short(pin.active.payTo)} via ${short(company.payContract)}.` : "Payee in the document differs from the payee enforced on Arc.",
  );
  if (pin.pending.exists) {
    add(
      "pending",
      "No payee change in progress",
      "fail",
      `A change of payee to ${short(pin.pending.payTo)} was requested and takes effect ${utc(new Date(Number(pin.pending.effectiveAt) * 1000))}. Payments are frozen until then; call the title company on a number you already have.`,
    );
  } else add("pending", "No payee change in progress", "pass", "Payee unchanged.");
  add(
    "frozen",
    "File is open for payment",
    pin.active.frozen ? "fail" : "pass",
    pin.active.frozen ? "The title company froze this file on Arc. Nothing can be paid until its guardian lifts the freeze." : "Not frozen.",
  );
  if (instr?.validUntil) {
    const expired = new Date(instr.validUntil) < s.now;
    add("expiry", "Instructions are current", expired ? "fail" : "pass", expired ? `Expired ${instr.validUntil}.` : `Valid until ${instr.validUntil}.`);
  }

  // 6. the history: every Walrus revision and every Arc line accounted for
  if (s.journal.length) {
    const neverPinned = audit.revisions.filter((r) => r.status === "never-pinned");
    if (audit.orphanPins.length) {
      add(
        "history",
        "History agrees on both chains",
        "fail",
        `Arc pinned ${audit.orphanPins.map((e) => `revision ${e.revision} (${short(e.docHash)})`).join(", ")}, which is not on Walrus.`,
      );
    } else if (neverPinned.length) {
      add(
        "history",
        "History agrees on both chains",
        "warn",
        `${neverPinned.map((r) => `Revision ${r.id}${r.payTo ? ` (payee ${short(r.payTo)})` : ""} by ${short(r.author)}`).join("; ")} ${
          neverPinned.length > 1 ? "were" : "was"
        } published on Walrus but never pinned on Arc. Arc refused to back ${neverPinned.length > 1 ? "them" : "it"}.`,
      );
    } else {
      add("history", "History agrees on both chains", "pass", `${s.closings.length} revision${s.closings.length > 1 ? "s" : ""} on Walrus, ${s.journal.length} lines on Arc, all accounted for.`);
    }
  }

  // 7. receipts: each one on Walrus must be a payment Arc recorded
  const paidLines = s.journal.filter((e) => e.kind === "paid");
  if (paidLines.length || audit.receipts.length) {
    const bad = audit.receipts.filter((r) => r.problem);
    add(
      "receipts",
      "Receipts match Arc payments",
      bad.length ? "fail" : audit.unreceipted.length ? "warn" : "pass",
      bad.length
        ? `Receipt ${bad.map((r) => `revision ${r.revision}: ${r.problem}`).join("; ")}.`
        : audit.unreceipted.length
          ? `${audit.unreceipted.length} payment${audit.unreceipted.length > 1 ? "s" : ""} on Arc ${audit.unreceipted.length > 1 ? "have" : "has"} no receipt on Walrus yet.`
          : `${audit.receipts.length} receipt${audit.receipts.length > 1 ? "s" : ""} on Walrus, each matching its payment line on Arc.`,
    );
  }

  // 8. the pasted email, compared, never trusted
  if (email) {
    const allowed = new Set([lower(pin.active.payTo), lower(company.payContract)]);
    const bad = email.addresses.filter((x) => !allowed.has(lower(x)));
    const other = email.otherChains ?? [];
    if (other.length) {
      add(
        "email-address",
        "Email matches pinned instructions",
        "fail",
        `This email asks you to pay to a ${[...new Set(other.map((o) => o.chain))].join(" or ")} address (${short(other[0].address)}). The pinned instructions only accept payment through Arc.`,
      );
    } else if (email.addresses.length === 0) {
      add(
        "email-address",
        "Email matches pinned instructions",
        email.bankDetails ? "fail" : "warn",
        email.bankDetails
          ? "This email asks you to pay to bank details. The pinned instructions only accept payment through Arc."
          : "No payment address found in the email.",
      );
    } else if (bad.length) {
      add(
        "email-address",
        "Email matches pinned instructions",
        "fail",
        `${bad.map(short).join(", ")} is NOT in ${company.morseSlug}'s pinned instructions (revision ${current.id}). This is the address a scammer would use.`,
      );
    } else add("email-address", "Email matches pinned instructions", "pass", "Every address in the email matches the pinned payee.");
    const otherFiles = email.fileNos.filter((f) => f !== fileNo);
    if (otherFiles.length) add("email-file", "Email refers to your closing", "warn", `Email mentions ${otherFiles.join(", ")}, not ${fileNo}.`);
    if (email.urgencyFlags.length) add("email-tone", "No pressure tactics", "warn", `Common scam phrasing: "${email.urgencyFlags.join('", "')}".`);
  }

  if (instr && hashOk && revOk && !pin.active.closed && owed > 0n) {
    out.payable = { payContract: company.payContract, fileNo, docHash: current.docHash, payTo: pin.active.payTo, amount: owed };
  }
  return done();
}
