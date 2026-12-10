// @pinwire/sdk: publish payment instructions to Walrus (Morse) + pin their fingerprint on
// Arc; verify and pay against them. Two chains must agree before money moves.
import type { Signer } from "@mysten/sui/cryptography";
import {
  COLLECTIONS,
  findEntry,
  morseContext,
  publishDocument,
  publisherSession,
  readHistory,
  type MorseCtx,
  type PublisherSession,
  type RevisionView,
  type SuiNetwork,
} from "./morse.js";
import {
  arcContext,
  getCompany,
  getPin,
  payContractInfo,
  payOnArc,
  pinOnArc,
  usdc,
  type ArcCtx,
  type ArcNetwork,
  type ArcWallet,
  type Company,
  type PinState,
} from "./arc.js";
import { canonicalJson, encodeInstructions, scanEmail, type EmailFindings, type Instructions } from "./instructions.js";

export * from "./instructions.js";
export * from "./arc.js";
export * from "./morse.js";
export * from "./abi.js";

export interface PinwireConfig {
  sui: SuiNetwork;
  arc: ArcNetwork;
  registry: `0x${string}`;
  suiRpcUrl?: string;
  arcRpcUrl?: string;
}

export interface IdentityDoc {
  schema: "pinwire/identity@1";
  slug: string;
  name: string;
  arcNetwork: ArcNetwork;
  registry: `0x${string}`;
  payContract: `0x${string}`;
  arcAdmin: `0x${string}`;
}

export type CheckStatus = "pass" | "fail" | "warn";
export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface VerifyResult {
  ok: boolean;
  company: Company | null;
  /** The company's identity document from Walrus (its display name and Arc links). */
  identity: IdentityDoc | null;
  instructions: Instructions | null;
  history: RevisionView[];
  current: RevisionView | null;
  pin: PinState | null;
  email: EmailFindings | null;
  checks: Check[];
  payable: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; amount: bigint } | null;
  links: { publication?: string; blob?: string; payContract?: string };
}

export class Pinwire {
  readonly morse: MorseCtx;
  readonly arc: ArcCtx;

  constructor(readonly cfg: PinwireConfig) {
    this.morse = morseContext(cfg.sui, cfg.suiRpcUrl);
    this.arc = arcContext(cfg.arc, cfg.registry, cfg.arcRpcUrl);
  }

  // ── publisher API ──────────────────────────────────────────────────────────

  publisher(signer: Signer): PublisherSession {
    return publisherSession(this.morse, signer);
  }

  /** Write instructions to Walrus via Morse, then pin their fingerprint on Arc. */
  async publishInstructions(
    session: PublisherSession,
    arcAdmin: ArcWallet,
    a: { publicationId: string; publisherCapId: string; instructions: Instructions },
  ) {
    const bytes = encodeInstructions(a.instructions);
    const morse = await publishDocument(session, {
      publicationId: a.publicationId,
      publisherCapId: a.publisherCapId,
      collection: COLLECTIONS.closings,
      name: a.instructions.fileNo,
      bytes,
    });
    const arc = await pinOnArc(this.arc, arcAdmin, {
      payContract: a.instructions.payContract,
      fileNo: a.instructions.fileNo,
      docHash: morse.docHash,
      blobId: morse.blobId,
      revision: morse.revisionId,
      payTo: a.instructions.payTo,
      amount: usdc.parse(a.instructions.amountDue),
    });
    return { morse, arc };
  }

  /** Publish only to Morse (no Arc pin) (what a stolen staff key alone can do). */
  async publishUnpinned(session: PublisherSession, a: { publicationId: string; publisherCapId: string; instructions: Instructions }) {
    return publishDocument(session, {
      publicationId: a.publicationId,
      publisherCapId: a.publisherCapId,
      collection: COLLECTIONS.closings,
      name: a.instructions.fileNo,
      bytes: encodeInstructions(a.instructions),
    });
  }

  async publishIdentity(session: PublisherSession, a: { publicationId: string; publisherCapId: string; identity: IdentityDoc }) {
    return publishDocument(session, {
      publicationId: a.publicationId,
      publisherCapId: a.publisherCapId,
      collection: COLLECTIONS.identity,
      name: "arc",
      bytes: new TextEncoder().encode(canonicalJson(a.identity)),
    });
  }

  async publishReceipt(session: PublisherSession, a: { publicationId: string; publisherCapId: string; fileNo: string; receipt: Record<string, unknown> }) {
    return publishDocument(session, {
      publicationId: a.publicationId,
      publisherCapId: a.publisherCapId,
      collection: COLLECTIONS.receipts,
      name: a.fileNo,
      bytes: new TextEncoder().encode(canonicalJson(a.receipt)),
    });
  }

  // ── payer API ──────────────────────────────────────────────────────────────

  /**
   * Resolve a company the buyer was given at contract signing. This is the trust anchor:
   * the slug comes from the buyer's own app, never from an email.
   */
  async follow(slug: string) {
    const company = await getCompany(this.arc, slug);
    if (!company) throw new Error(`"${slug}" is not registered on Pinwire`);
    return company;
  }

  async receipts(company: Company, fileNo: string) {
    const e = await findEntry(this.morse, company.morsePublication, COLLECTIONS.receipts, fileNo);
    if (!e) return [];
    return readHistory(this.morse, company.morsePublication, e);
  }

  /** Run every check. `ok` is true only if nothing failed. */
  async verify(a: { company: string; fileNo: string; pastedEmail?: string; now?: Date }): Promise<VerifyResult> {
    const checks: Check[] = [];
    const add = (id: string, label: string, status: CheckStatus, detail: string) => checks.push({ id, label, status, detail });
    const now = a.now ?? new Date();
    const r: VerifyResult = {
      ok: false,
      company: null,
      identity: null,
      instructions: null,
      history: [],
      current: null,
      pin: null,
      email: a.pastedEmail ? scanEmail(a.pastedEmail) : null,
      checks,
      payable: null,
      links: {},
    };
    const done = () => ((r.ok = !checks.some((c) => c.status === "fail")), r);

    // 1. company, from the on-chain registry
    const company = await getCompany(this.arc, a.company);
    r.company = company;
    if (!company) {
      add("company", "Company is registered", "fail", `"${a.company}" is not in the Pinwire registry on Arc.`);
      return done();
    }
    add("company", "Company is registered", "pass", `${company.morseSlug} → Morse publication ${short(company.morsePublication)}`);
    add(
      "verified",
      "Company identity verified",
      company.verified ? "pass" : "fail",
      company.verified ? "Registry operator verified this company." : "This company has not been verified. Do not send money.",
    );
    r.links.payContract = company.payContract;

    // 2. the two chains point at each other
    const [info, identityEntry] = await Promise.all([
      payContractInfo(this.arc, company.payContract),
      findEntry(this.morse, company.morsePublication, COLLECTIONS.identity, "arc"),
    ]);
    let identity: IdentityDoc | null = null;
    if (identityEntry) {
      const ih = await readHistory(this.morse, company.morsePublication, identityEntry);
      const head = ih.find((v) => v.isPublicHead) ?? ih.at(-1);
      identity = (head?.json as IdentityDoc) ?? null;
    }
    r.identity = identity;
    const linked =
      info.morsePublication === company.morsePublication &&
      info.admin.toLowerCase() === company.admin.toLowerCase() &&
      !!identity &&
      identity.payContract.toLowerCase() === company.payContract.toLowerCase() &&
      identity.arcAdmin.toLowerCase() === company.admin.toLowerCase();
    add(
      "link",
      "Arc and Walrus identities match",
      linked ? "pass" : "fail",
      linked
        ? "Arc contract names this Morse publication, and the publication names this Arc contract."
        : "The Arc registry and the Morse publication do not point at each other.",
    );

    // 3. the instructions on Walrus
    const entry = await findEntry(this.morse, company.morsePublication, COLLECTIONS.closings, a.fileNo);
    if (!entry || entry.publicHead === null) {
      add("found", "Instructions published", "fail", `No published instructions for ${a.fileNo}.`);
      return done();
    }
    r.history = await readHistory(this.morse, company.morsePublication, entry);
    const current = r.history.find((v) => v.isPublicHead)!;
    r.current = current;
    r.instructions = current.json as Instructions;
    r.links.blob = current.blobObjectId ?? undefined;
    add("found", "Instructions published", "pass", `Revision ${current.id} of ${r.history.length}, stored on Walrus.`);

    add(
      "author",
      "Published by an authorised staff key",
      current.authorCapRevoked === false ? "pass" : "fail",
      current.authorCapRevoked === false
        ? `Author ${short(current.author)} holds an active PublisherCap.`
        : current.authorCapRevoked === true
          ? `Author ${short(current.author)}'s PublisherCap has been REVOKED.`
          : `Author ${short(current.author)} holds no PublisherCap for this company.`,
    );

    // 4. the pin on Arc
    const pin = await getPin(this.arc, company.payContract, a.fileNo);
    r.pin = pin;
    if (!pin.active.exists) {
      add("pinned", "Fingerprint pinned on Arc", "fail", "The company has not pinned these instructions on Arc.");
      return done();
    }
    add(
      "pinned",
      "Fingerprint pinned on Arc",
      "pass",
      `PinnedPay ${short(company.payContract)}, file ${a.fileNo}, pinned ${new Date(Number(pin.active.pinnedAt) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    );
    const hashOk = pin.active.docHash.toLowerCase() === current.docHash.toLowerCase();
    const revOk = Number(pin.active.revision) === current.id;
    add(
      "fingerprint",
      "Walrus document matches Arc fingerprint",
      hashOk && revOk ? "pass" : "fail",
      hashOk && revOk
        ? `sha256 ${short(current.docHash)} matches the pin (revision ${current.id}).`
        : `Walrus revision ${current.id} hashes to ${short(current.docHash)}, but Arc pins revision ${pin.active.revision} (${short(pin.active.docHash)}). The two chains disagree.`,
    );

    const instr = r.instructions;
    const payeeOk =
      !!instr &&
      instr.payTo?.toLowerCase() === pin.active.payTo.toLowerCase() &&
      instr.payContract?.toLowerCase() === company.payContract.toLowerCase();
    add(
      "payee",
      "Payee is consistent",
      payeeOk ? "pass" : "fail",
      payeeOk ? `Funds go to ${short(pin.active.payTo)} via ${short(company.payContract)}.` : "Payee in the document differs from the payee enforced on Arc.",
    );

    if (pin.pending.exists) {
      const eff = new Date(Number(pin.pending.effectiveAt) * 1000);
      add(
        "pending",
        "No payee change in progress",
        "fail",
        `A change of payee to ${short(pin.pending.payTo)} was requested and takes effect ${eff.toISOString()}. Payments are frozen until then; call the title company on a number you already have.`,
      );
    } else {
      add("pending", "No payee change in progress", "pass", "Payee unchanged.");
    }

    if (instr?.validUntil) {
      const expired = new Date(instr.validUntil) < now;
      add("expiry", "Instructions are current", expired ? "fail" : "pass", expired ? `Expired ${instr.validUntil}.` : `Valid until ${instr.validUntil}.`);
    }

    // 5. the pasted email, compared (never trusted)
    if (r.email) {
      const allowed = new Set([pin.active.payTo.toLowerCase(), company.payContract.toLowerCase()]);
      const bad = r.email.addresses.filter((x) => !allowed.has(x.toLowerCase()));
      if (r.email.addresses.length === 0) {
        add(
          "email-address",
          "Email matches pinned instructions",
          r.email.bankDetails ? "fail" : "warn",
          r.email.bankDetails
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
      } else {
        add("email-address", "Email matches pinned instructions", "pass", "Every address in the email matches the pinned payee.");
      }
      const otherFiles = r.email.fileNos.filter((f) => f !== a.fileNo);
      if (otherFiles.length) add("email-file", "Email refers to your closing", "warn", `Email mentions ${otherFiles.join(", ")}, not ${a.fileNo}.`);
      if (r.email.urgencyFlags.length)
        add("email-tone", "No pressure tactics", "warn", `Common scam phrasing: "${r.email.urgencyFlags.join('", "')}".`);
    }

    if (instr && hashOk) {
      const remaining = pin.active.amount - pin.active.paid;
      r.payable = { payContract: company.payContract, fileNo: a.fileNo, docHash: current.docHash, amount: remaining };
    }
    return done();
  }

  async pay(v: VerifyResult, wallet: ArcWallet, amount?: bigint) {
    if (!v.ok || !v.payable) throw new Error("Refusing to pay: verification did not pass.");
    return payOnArc(this.arc, wallet, { ...v.payable, amount: amount ?? v.payable.amount });
  }
}

export function short(s: string) {
  return s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}
