// pinwire-sdk: publish payment instructions to Walrus (Morse) + pin their fingerprint on
// Arc; verify and pay against them. Two chains must agree before money moves.
import type { Signer } from "@mysten/sui/cryptography";
import {
  COLLECTIONS,
  findEntry,
  listEntryNames,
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
  getFiles,
  getJournal,
  getPin,
  payContractInfo,
  payOnArc,
  pinOnArc,
  signPayment,
  submitSignedPayment,
  usdc,
  type ArcCtx,
  type ArcNetwork,
  type ArcWallet,
  type Company,
  type JournalEntry,
  type PayContractInfo,
  type PinState,
} from "./arc.js";
import { canonicalJson, encodeInstructions, type EmailFindings, type Instructions } from "./instructions.js";
import { blockRate, buildReceipt, locatePayment } from "./receipts.js";
import { summarize, type CompanyOverview } from "./overview.js";
import { evaluate, reconcile, short, type Audit, type Check, type IdentityDoc, type ReceiptDoc, type Snapshot } from "./evaluate.js";

export * from "./instructions.js";
export * from "./arc.js";
export * from "./morse.js";
export * from "./abi.js";
export * from "./evaluate.js";
export * from "./receipts.js";
export * from "./funding.js";
export * from "./overview.js";

export interface PinwireConfig {
  sui: SuiNetwork;
  arc: ArcNetwork;
  registry: `0x${string}`;
  suiRpcUrl?: string;
  arcRpcUrl?: string;
  /** Read endpoints tried only when `arcRpcUrl` (or the public default) fails, e.g. a same-origin relay. */
  arcRpcFallbackUrls?: string[];
}

export interface VerifyResult {
  ok: boolean;
  company: Company | null;
  /** The company's identity document from Walrus (its display name and Arc links). */
  identity: IdentityDoc | null;
  /** PinnedPay roles and settings read from Arc */
  contract: PayContractInfo | null;
  instructions: Instructions | null;
  history: RevisionView[];
  current: RevisionView | null;
  pin: PinState | null;
  /** every pin, payee change, freeze and payment for the file, from Arc */
  journal: JournalEntry[];
  /** Walrus revisions and receipts matched against the Arc journal */
  audit: Audit;
  email: EmailFindings | null;
  checks: Check[];
  payable: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; payTo: `0x${string}`; amount: bigint } | null;
  links: { publication?: string; blob?: string; payContract?: string };
  /** milliseconds spent reading each chain, for the UI */
  timings: { arcMs: number; walrusMs: number; totalMs: number };
}

export class Pinwire {
  readonly morse: MorseCtx;
  readonly arc: ArcCtx;

  constructor(readonly cfg: PinwireConfig) {
    this.morse = morseContext(cfg.sui, cfg.suiRpcUrl);
    this.arc = arcContext(cfg.arc, cfg.registry, cfg.arcRpcUrl, cfg.arcRpcFallbackUrls);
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

  /** Attest an Arc payment on Walrus. Verify checks every field against the journal line. */
  async publishReceipt(session: PublisherSession, a: { publicationId: string; publisherCapId: string; receipt: ReceiptDoc }) {
    return publishDocument(session, {
      publicationId: a.publicationId,
      publisherCapId: a.publisherCapId,
      collection: COLLECTIONS.receipts,
      name: a.receipt.fileNo,
      bytes: new TextEncoder().encode(canonicalJson(a.receipt)),
    });
  }

  /**
   * One pass of the receipts watcher: for every file in the company's publication, find the
   * Arc payments with no matching receipt on Walrus, locate each one's transaction, and
   * publish a receipt. Idempotent: a payment that already has a matching receipt is skipped.
   */
  async issueReceipts(
    session: PublisherSession,
    a: { company: string; publicationId: string; publisherCapId: string; onReceipt?: (r: ReceiptDoc, ms: number) => void },
  ) {
    const company = await getCompany(this.arc, a.company);
    if (!company) throw new Error(`"${a.company}" is not registered`);
    const files = await listEntryNames(this.morse, company.morsePublication, COLLECTIONS.closings);
    const issued: ReceiptDoc[] = [];
    let rate: Awaited<ReturnType<typeof blockRate>> | undefined;
    for (const fileNo of files) {
      const journal = await getJournal(this.arc, company.payContract, fileNo).catch(() => [] as JournalEntry[]);
      if (!journal.some((e) => e.kind === "paid")) continue;
      const entry = await findEntry(this.morse, company.morsePublication, COLLECTIONS.receipts, fileNo);
      const receipts = entry ? await readHistory(this.morse, company.morsePublication, entry) : [];
      const audit = reconcile([], journal, receipts);
      const taken = new Set(audit.receipts.filter((r) => r.receipt).map((r) => `${r.receipt!.txHash}:${r.receipt!.logIndex}`));
      for (const line of audit.unreceipted) {
        const t0 = performance.now();
        rate ??= await blockRate(this.arc);
        const tx = await locatePayment(this.arc, company.payContract, fileNo, line, { taken, rate });
        if (!tx) continue;
        taken.add(`${tx.txHash}:${tx.logIndex}`);
        const receipt = buildReceipt({ company: a.company, fileNo, chain: this.cfg.arc, payContract: company.payContract }, line, tx);
        await this.publishReceipt(session, { publicationId: a.publicationId, publisherCapId: a.publisherCapId, receipt });
        issued.push(receipt);
        a.onReceipt?.(receipt, Math.round(performance.now() - t0));
      }
    }
    return issued;
  }

  /**
   * The company view: every invoice the company published on Walrus, each reconciled against
   * its pin and journal on Arc (see overview.ts). Read-only and keyless, like verify(): a
   * company's dashboard, an auditor or a lender gets the same picture from public data.
   */
  async overview(slug: string, now = new Date()): Promise<CompanyOverview> {
    const t0 = performance.now();
    const company = await this.follow(slug);
    const pub = company.morsePublication;
    const [files, receiptNames] = await Promise.all([
      listEntryNames(this.morse, pub, COLLECTIONS.closings),
      listEntryNames(this.morse, pub, COLLECTIONS.receipts),
    ]);
    const withReceipts = new Set(receiptNames);
    // Arc: every pin and journal in one Multicall3 request. Walrus: receipt entries a few at a time.
    const [arc, receiptEntries] = await Promise.all([
      getFiles(this.arc, company.payContract, files),
      mapLimit(files, 4, (f) => (withReceipts.has(f) ? findEntry(this.morse, pub, COLLECTIONS.receipts, f) : Promise.resolve(null))),
    ]);
    const inputs = files.map((fileNo, i) => ({ fileNo, onWalrus: true, ...arc[i], receipts: receiptEntries[i]?.revisions.length ?? 0 }));
    return summarize(slug, inputs, now, Math.round(performance.now() - t0));
  }

  /**
   * The first of `fileNos` that is pinned, unpaid and safe to pay (not closed, frozen or
   * mid payee change), or null. Lets a demo or a pay page hand each visitor a fresh invoice
   * from a pool opened ahead of time, instead of one a previous visitor already paid.
   */
  async firstOpen(slug: string, fileNos: string[]): Promise<string | null> {
    if (!fileNos.length) return null;
    const company = await this.follow(slug);
    const pins = await Promise.all(fileNos.map((f) => getPin(this.arc, company.payContract, f).catch(() => null)));
    const i = pins.findIndex((p) => !!p?.active.exists && p.active.paid === 0n && !p.active.closed && !p.active.frozen && !p.pending.exists);
    return i < 0 ? null : fileNos[i];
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

  /**
   * Every network read verify() needs, in parallel where the chains allow it. The Walrus
   * reads (identity, instruction revisions, receipts) and the Arc reads (contract roles,
   * pin, journal) only depend on the registry entry, so they run side by side.
   */
  async snapshot(a: { company: string; fileNo: string; pastedEmail?: string; now?: Date }): Promise<Snapshot & { timings: VerifyResult["timings"] }> {
    const t0 = performance.now();
    const snap: Snapshot = {
      query: { company: a.company, fileNo: a.fileNo, pastedEmail: a.pastedEmail },
      now: a.now ?? new Date(),
      company: null,
      contract: null,
      identity: null,
      closings: [],
      pin: null,
      journal: [],
      receipts: [],
    };
    const company = await getCompany(this.arc, a.company);
    snap.company = company;
    if (!company) return { ...snap, timings: { arcMs: Math.round(performance.now() - t0), walrusMs: 0, totalMs: Math.round(performance.now() - t0) } };

    const pub = company.morsePublication;
    const timed = async <T>(p: Promise<T>): Promise<[T, number]> => {
      const t = performance.now();
      const v = await p;
      return [v, performance.now() - t];
    };
    const history = async (collection: string, name: string) => {
      const e = await findEntry(this.morse, pub, collection, name);
      return e ? readHistory(this.morse, pub, e) : [];
    };
    const [[arc, arcMs], [walrus, walrusMs]] = await Promise.all([
      timed(
        Promise.all([
          payContractInfo(this.arc, company.payContract).catch(() => null),
          getPin(this.arc, company.payContract, a.fileNo).catch(() => null),
          getJournal(this.arc, company.payContract, a.fileNo).catch(() => [] as JournalEntry[]),
        ]),
      ),
      timed(Promise.all([history(COLLECTIONS.identity, "arc"), history(COLLECTIONS.closings, a.fileNo), history(COLLECTIONS.receipts, a.fileNo)])),
    ]);
    [snap.contract, snap.pin, snap.journal] = arc;
    const [identity, closings, receipts] = walrus;
    const idHead = identity.find((v) => v.isPublicHead) ?? identity.at(-1);
    snap.identity = (idHead?.json as IdentityDoc) ?? null;
    snap.closings = closings;
    snap.receipts = receipts;
    return { ...snap, timings: { arcMs: Math.round(arcMs), walrusMs: Math.round(walrusMs), totalMs: Math.round(performance.now() - t0) } };
  }

  /** Read both chains, then run every check. `ok` is true only if nothing failed. */
  async verify(a: { company: string; fileNo: string; pastedEmail?: string; now?: Date }): Promise<VerifyResult> {
    const snap = await this.snapshot(a);
    const e = evaluate(snap);
    return {
      ok: e.ok,
      company: snap.company,
      identity: snap.identity,
      contract: snap.contract,
      instructions: e.instructions,
      history: snap.closings,
      current: e.current,
      pin: snap.pin,
      journal: snap.journal,
      audit: e.audit,
      email: e.email,
      checks: e.checks,
      payable: e.payable,
      links: { payContract: snap.company?.payContract, blob: e.current?.blobObjectId ?? undefined },
      timings: snap.timings,
    };
  }

  /** Pay with an approval (two transactions: approve, then pay). */
  async pay(v: VerifyResult, wallet: ArcWallet, amount?: bigint) {
    if (!v.ok || !v.payable) throw new Error("Refusing to pay: verification did not pass.");
    return payOnArc(this.arc, wallet, { ...v.payable, amount: amount ?? v.payable.amount });
  }

  /**
   * Sign a payment for exactly what verify() saw (file, fingerprint, payee). The signature
   * moves nothing by itself; submitPayment() or any relayer puts it on chain.
   */
  async signPayment(v: VerifyResult, wallet: ArcWallet, amount?: bigint) {
    if (!v.ok || !v.payable) throw new Error("Refusing to sign: verification did not pass.");
    return signPayment(this.arc, wallet, { ...v.payable, amount: amount ?? v.payable.amount });
  }

  async submitPayment(relayer: ArcWallet, signed: Awaited<ReturnType<typeof signPayment>>) {
    return submitSignedPayment(this.arc, relayer, signed);
  }
}

/** Promise.all over `items`, with at most `limit` calls in flight; results keep input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
