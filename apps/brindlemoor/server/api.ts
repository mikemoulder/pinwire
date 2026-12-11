// Local-only API for the Title Console and the demo buyer wallet. Runs inside the Vite dev
// server (see vite.config.ts) so private keys stay in .env on this machine and never reach
// the browser bundle. The public build ships the buyer page only, with an injected wallet.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  Pinwire,
  revokeStaffCap,
  issueStaffCap,
  usdcBalance,
  usdc,
  getPin,
  arcExplorerTx,
  controlOnArc,
  proposeAdminOnArc,
  planFunding,
  quoteFunding,
  bridgeRequest,
  bridgeSteps,
  type Instructions,
  type ReceiptDoc,
} from "pinwire-sdk";
import { sui, evm, SUI_NET, ARC_NET, loadDep, saveDep, wallet, json } from "../../../scripts/env.js";
import { closingInstructions, demoEmails, nextFileNo } from "../../../scripts/demo-data.js";

const d = () => loadDep();
let pw: Pinwire | null = null;
const p = () => (pw ??= new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d().registry! }));

// Receipts: after each payment the office machine attests it on Walrus. One pass at a time;
// the console polls receiptLog to show the Arc -> Walrus hop as it lands.
let receiptsRunning: Promise<void> | null = null;
const receiptLog: { at: string; fileNo: string; journalIndex: number; amount: string; txHash: string; ms: number }[] = [];
function issueReceipts() {
  if (receiptsRunning) return receiptsRunning;
  const dep = d();
  receiptsRunning = p()
    .issueReceipts(p().publisher(sui.owner), {
      company: dep.companySlug!,
      publicationId: dep.publicationId!,
      publisherCapId: dep.ownerPublisherCapId!,
      onReceipt: (r: ReceiptDoc, ms: number) =>
        receiptLog.unshift({ at: new Date().toISOString(), fileNo: r.fileNo, journalIndex: r.journalIndex, amount: usdc.format(BigInt(r.amount)), txHash: r.txHash, ms }),
    })
    .then(() => undefined)
    .catch((e) => console.error("[receipts]", e))
    .finally(() => (receiptsRunning = null));
  return receiptsRunning;
}
const guardianTx = async (action: Parameters<typeof controlOnArc>[3], fileNo?: string) => {
  const r = await controlOnArc(p().arc, wallet(p(), "guardian"), d().payContract!, action, fileNo);
  return { arcTx: r.hash, arcTxUrl: arcExplorerTx(ARC_NET, r.hash) };
};

const instructions = (payTo: `0x${string}`, overrides: Partial<Instructions> = {}) => closingInstructions(d(), ARC_NET, payTo, overrides);

const routes: Record<string, (body: any) => Promise<unknown>> = {
  // public, non-secret config for the UI
  "GET /api/config": async () => {
    const dep = d();
    return {
      suiNetwork: SUI_NET,
      arcNetwork: ARC_NET,
      registry: dep.registry,
      company: dep.companySlug,
      fileNo: dep.fileNo,
      demoFiles: dep.demoFiles,
      payContract: dep.payContract,
      publicationId: dep.publicationId,
      roles: {
        escrow: evm.escrow.address,
        attacker: evm.attacker.address,
        buyer: evm.buyer.address,
        titleAdmin: evm.title.address,
        guardian: evm.guardian.address,
        staffSui: sui.staff.toSuiAddress(),
        ownerSui: sui.owner.toSuiAddress(),
      },
      consoleEnabled: true,
    };
  },

  // the legitimate closing officer publishes (or corrects) instructions and the company pins them
  "POST /api/console/publish": async (b) => {
    const dep = d();
    const signer = b.as === "owner" ? sui.owner : sui.staff;
    const cap = b.as === "owner" ? dep.ownerPublisherCapId! : dep.staffPublisherCapId!;
    const r = await p().publishInstructions(p().publisher(signer), wallet(p(), "title"), {
      publicationId: dep.publicationId!,
      publisherCapId: cap,
      instructions: instructions(evm.escrow.address, b.amount ? { amountDue: b.amount } : {}),
    });
    return { morse: r.morse, arcTx: r.arc.hash, arcTxUrl: arcExplorerTx(ARC_NET, r.arc.hash) };
  },

  // ATTACK 1: a stolen staff key publishes a revision pointing at the attacker. It cannot pin on Arc.
  "POST /api/console/attack-staff-key": async () => {
    const dep = d();
    const r = await p().publishUnpinned(p().publisher(sui.staff), {
      publicationId: dep.publicationId!,
      publisherCapId: dep.staffPublisherCapId!,
      instructions: instructions(evm.attacker.address, { note: "UPDATED: new escrow wallet after bank audit." }),
    });
    return { morse: r };
  },

  // DEFENCE: the owner revokes the staff PublisherCap on Sui
  "POST /api/console/revoke-staff": async () => {
    const dep = d();
    const r = await revokeStaffCap(p().publisher(sui.owner), dep.publicationId!, dep.ownerCapId!, dep.staffPublisherCapId!);
    return r;
  },

  // RECOVERY: the owner republishes the correct instructions and re-pins (same payee → immediate)
  "POST /api/console/restore": async () => {
    const dep = d();
    const r = await p().publishInstructions(p().publisher(sui.owner), wallet(p(), "title"), {
      publicationId: dep.publicationId!,
      publisherCapId: dep.ownerPublisherCapId!,
      instructions: instructions(evm.escrow.address),
    });
    return { morse: r.morse, arcTx: r.arc.hash };
  },

  // ATTACK 2 (or a real change): the company's own Arc key queues a different payee → cooldown
  "POST /api/console/change-payee": async (b) => {
    const dep = d();
    const payTo = (b.payTo ?? evm.attacker.address) as `0x${string}`;
    const r = await p().publishInstructions(p().publisher(sui.owner), wallet(p(), "title"), {
      publicationId: dep.publicationId!,
      publisherCapId: dep.ownerPublisherCapId!,
      instructions: instructions(payTo, { note: "Payee change requested." }),
    });
    return { morse: r.morse, arcTx: r.arc.hash };
  },

  // CANCEL a queued payee change. Re-pinning the payee Arc already enforces takes effect at
  // once and clears the pending change in the same transaction, and it republishes that
  // document on Walrus, so both chains agree again (a bare cancelPending would leave the
  // rejected document as the Walrus head and the buyer stuck on red).
  "POST /api/console/cancel-pending": async () => {
    const dep = d();
    const { active, pending } = await getPin(p().arc, dep.payContract!, dep.fileNo!);
    if (!pending.exists) return { nothingPending: true };
    const r = await p().publishInstructions(p().publisher(sui.owner), wallet(p(), "title"), {
      publicationId: dep.publicationId!,
      publisherCapId: dep.ownerPublisherCapId!,
      instructions: instructions(active.payTo),
    });
    return { morse: r.morse, arcTx: r.arc.hash, keptPayee: active.payTo };
  },

  // GUARDIAN: the owner's cold key vetoes a queued payee change on Arc and freezes the file.
  // It cannot pin or redirect anything, so even a stolen admin key cannot override it.
  "POST /api/console/guardian-veto": async () => {
    const dep = d();
    const { pending } = await getPin(p().arc, dep.payContract!, dep.fileNo!);
    const out: Record<string, unknown> = {};
    if (pending.exists) out.cancel = await guardianTx("cancelPending", dep.fileNo!);
    out.freeze = await guardianTx("freeze", dep.fileNo!);
    return out;
  },
  "POST /api/console/freeze": async () => guardianTx("freeze", d().fileNo!),
  "POST /api/console/unfreeze": async () => guardianTx("unfreeze", d().fileNo!),

  // ATTACK 3: the stolen Arc admin key tries to hand the whole contract to the thief. The
  // hand-over waits out the cooldown in public, and every buyer's Verify goes red meanwhile.
  "POST /api/console/takeover": async () => {
    const r = await proposeAdminOnArc(p().arc, wallet(p(), "title"), d().payContract!, evm.attacker.address);
    return { arcTx: r.hash, arcTxUrl: arcExplorerTx(ARC_NET, r.hash), to: evm.attacker.address };
  },
  "POST /api/console/block-takeover": async () => guardianTx("cancelAdminTransfer"),

  "POST /api/console/receipts": async () => {
    await issueReceipts();
    return { receipts: receiptLog.slice(0, 10) };
  },
  "GET /api/console/receipts": async () => ({ running: !!receiptsRunning, receipts: receiptLog.slice(0, 10) }),

  // RESET: open the company's next closing (new file number), published by staff and pinned
  // on Arc. A paid file can never be paid again (the contract refuses overpayment), so the
  // demo moves to a fresh file instead of rewriting history.
  "POST /api/console/open-closing": async () => {
    const dep = d();
    const next = { ...dep, fileNo: nextFileNo(dep.fileNo) };
    const r = await p().publishInstructions(p().publisher(sui.staff), wallet(p(), "title"), {
      publicationId: dep.publicationId!,
      publisherCapId: dep.staffPublisherCapId!,
      instructions: closingInstructions(next, ARC_NET, evm.escrow.address),
    });
    saveDep(next);
    return { fileNo: next.fileNo, morse: r.morse, arcTx: r.arc.hash, arcTxUrl: arcExplorerTx(ARC_NET, r.arc.hash) };
  },

  // Issue a fresh staff cap after a revocation (so the demo can be re-run)
  "POST /api/console/new-staff-cap": async () => {
    const dep = d();
    const r = await issueStaffCap(p().publisher(sui.owner), dep.publicationId!, dep.ownerCapId!, sui.staff.toSuiAddress());
    saveDep({ ...dep, staffPublisherCapId: r.publisherCapId });
    return r;
  },

  // Local demo buyer wallet: verify server-side again, then the buyer signs one EIP-3009
  // authorization for exactly the file, document and payee it verified, and the title company
  // relays it (the buyer sends no transaction). A receipt is issued on Walrus right after.
  "POST /api/demo/pay": async (b) => {
    const dep = d();
    const fileNo = b.fileNo ?? dep.fileNo!;
    const v = await p().verify({ company: dep.companySlug!, fileNo, pastedEmail: b.pastedEmail });
    if (!v.ok) return { refused: true, checks: v.checks.filter((c) => c.status === "fail") };
    const amount = b.amount ? usdc.parse(b.amount) : undefined;
    const t0 = performance.now();
    const signed = await p().signPayment(v, wallet(p(), "buyer"), amount);
    const signedMs = Math.round(performance.now() - t0);
    const r = await p().submitPayment(wallet(p(), "title"), signed);
    void issueReceipts();
    return {
      hash: r.hash,
      settledMs: r.settledMs,
      signedMs,
      method: "signed",
      relayer: evm.title.address,
      block: r.receipt.blockNumber,
      url: arcExplorerTx(ARC_NET, r.hash),
    };
  },

  // The two emails for the current closing (the real one and the forged one)
  // templates: the page fills {{FILE}} with the invoice it shows (see fillEmail)
  "GET /api/demo/emails": async () => demoEmails({ ...d(), fileNo: "{{FILE}}" }, evm.escrow.address, evm.attacker.address),

  // Funding the demo buyer wallet on Arc from USDC it holds on other chains (CCTP + Circle's
  // forwarder). The same SDK plan Verify runs in the browser for a connected wallet; here the
  // buyer key signs on the dev server.
  "GET /api/demo/fund-plan": async () => {
    const q = await demoQuote(d().fileNo!);
    return { ...q, routes: q.routes.map((r) => ({ ...r, source: r.source.chain })) };
  },
  "POST /api/demo/fund": async (b) => {
    const q = await demoQuote(b.fileNo ?? d().fileNo!);
    const route = b.from ? q.routes.find((r) => r.source.chain === b.from) : q.routes[0];
    if (!route?.usable) return { refused: true, reason: route?.reason ?? "no usable source chain" };
    const { kit, adapter } = await demoBridge();
    const t0 = performance.now();
    const r = await kit.bridge(bridgeRequest(ARC_NET, q.need, route, adapter) as never);
    return { state: r.state, ms: Math.round(performance.now() - t0), from: route.source.label, burn: usdc.format(route.burn), target: usdc.format(q.need.due), steps: bridgeSteps(r as never) };
  },

  // CARD: a Circle Onramp sandbox session that buys exactly the invoice's balance as USDC on Arc,
  // delivered to the client's own account (the demo buyer). The key stays in .env on this
  // machine. The page pays the invoice only after the USDC has arrived (it watches the balance),
  // so the card step can never be faked by money already in the account.
  "POST /api/pay/card-session": async (b) => {
    const key = process.env.CIRCLE_ONRAMP_API_KEY;
    if (!key) return { off: true };
    const dep = d();
    const fileNo = b.fileNo ?? dep.fileNo!;
    const v = await p().verify({ company: dep.companySlug!, fileNo });
    if (!v.ok || !v.payable) return { refused: true };
    const prod = process.env.ONRAMP_ENV === "production";
    const net = prod
      ? { baseUrl: "https://api.circle.com", widgetBaseUrl: "https://onramp.arc.io" }
      : { baseUrl: "https://api-test.circle.com", widgetBaseUrl: "https://onramp-sandbox.arc.io" };
    const { createOnrampServerKit } = await import("@circle-fin/onramp-kit/server");
    const kit = createOnrampServerKit({ apiKey: key, ...net, referrerDomain: process.env.ONRAMP_REFERRER ?? "brindlemoor.pages.dev" });
    const session = await kit.createSession({
      appUserId: `client-${fileNo}`,
      destinationAddress: evm.buyer.address,
      destinationChain: "Arc",
      amount: usdc.format(v.payable.amount),
      currency: "USD",
      assets: { pairs: [{ token: "USDC", chain: "arc" }] },
    } as never);
    const before = await usdcBalance(p().arc, evm.buyer.address);
    return { session, widgetBaseUrl: net.widgetBaseUrl, sandbox: !prod, due: usdc.format(v.payable.amount), before: usdc.format(before) };
  },

  "GET /api/demo/balances": async () => {
    const out: Record<string, string> = {};
    for (const k of ["buyer", "escrow", "attacker"] as const) out[k] = usdc.format(await usdcBalance(p().arc, evm[k].address));
    return out;
  },
};

async function demoBridge() {
  const [{ BridgeKit }, { createViemAdapterFromPrivateKey }] = await Promise.all([import("@circle-fin/bridge-kit"), import("@circle-fin/adapter-viem-v2")]);
  return { kit: new BridgeKit(), adapter: createViemAdapterFromPrivateKey({ privateKey: process.env.ARC_BUYER_KEY as `0x${string}` }) };
}

async function demoQuote(fileNo: string) {
  const dep = d();
  const v = await p().verify({ company: dep.companySlug!, fileNo });
  if (!v.payable) throw new Error(`${fileNo} is not payable`);
  const need = planFunding({ due: v.payable.amount, onArc: await usdcBalance(p().arc, evm.buyer.address), buyer: evm.buyer.address, payee: v.payable.payTo, payContract: v.payable.payContract });
  const { kit, adapter } = await demoBridge();
  return quoteFunding(kit as never, adapter, ARC_NET, need);
}

export async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const path = (req.url ?? "").split("?")[0];
  const fn = routes[`${req.method} ${path}`];
  if (!fn) return next();
  let body: any = {};
  if (req.method === "POST") {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || "{}") : {};
  }
  try {
    const out = await fn(body);
    res.setHeader("content-type", "application/json");
    res.end(json(out));
  } catch (e) {
    console.error(`[api] ${path}`, e);
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: (e as Error).message }));
  }
}
