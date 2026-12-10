// Local-only API for the Title Console and the demo buyer wallet. Runs inside the Vite dev
// server (see vite.config.ts) so private keys stay in .env on this machine and never reach
// the browser bundle. The public build ships the buyer page only, with an injected wallet.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Pinwire, revokeStaffCap, issueStaffCap, usdcBalance, usdc, getPin, arcExplorerTx, type Instructions } from "@pinwire/sdk";
import { sui, evm, SUI_NET, ARC_NET, loadDep, saveDep, wallet, json } from "../../../scripts/env.js";
import { closingInstructions, demoEmails, nextFileNo } from "../../../scripts/demo-data.js";

const d = () => loadDep();
let pw: Pinwire | null = null;
const p = () => (pw ??= new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d().registry! }));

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
      payContract: dep.payContract,
      publicationId: dep.publicationId,
      roles: {
        escrow: evm.escrow.address,
        attacker: evm.attacker.address,
        buyer: evm.buyer.address,
        titleAdmin: evm.title.address,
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

  // Local demo buyer wallet: verify server-side again, then pay with the buyer key from .env
  "POST /api/demo/pay": async (b) => {
    const dep = d();
    const v = await p().verify({ company: dep.companySlug!, fileNo: dep.fileNo!, pastedEmail: b.pastedEmail });
    if (!v.ok) return { refused: true, checks: v.checks.filter((c) => c.status === "fail") };
    const r = await p().pay(v, wallet(p(), "buyer"), b.amount ? usdc.parse(b.amount) : undefined);
    return { hash: r.hash, settledMs: r.settledMs, block: r.receipt.blockNumber, url: arcExplorerTx(ARC_NET, r.hash) };
  },

  // The two emails for the current closing (the real one and the forged one)
  "GET /api/demo/emails": async () => demoEmails(d(), evm.escrow.address, evm.attacker.address),

  "GET /api/demo/balances": async () => {
    const out: Record<string, string> = {};
    for (const k of ["buyer", "escrow", "attacker"] as const) out[k] = usdc.format(await usdcBalance(p().arc, evm[k].address));
    return out;
  },
};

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
