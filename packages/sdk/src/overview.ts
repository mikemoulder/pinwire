// The company view: every invoice a company has, across both chains, in one read.
//
// Walrus is where the company says which invoices exist (one entry per file number in its
// closings collection); Arc is where each one is enforced (the pin, the journal of payments).
// overview() lists the files on the Walrus side, reads each one's state on the Arc side, and
// summarize() reconciles the two: a file published on Walrus that Arc never pinned is how a
// stolen staff key shows up; a file pinned on Arc with nothing on Walrus should never exist;
// a payment Arc recorded without a receipt on Walrus is a gap in the company's books.
//
// summarize() is pure, so the reconciliation rules are tested without a network.
import type { JournalEntry, PinState } from "./arc.js";

export type FileStatus = "open" | "part-paid" | "paid" | "closed" | "frozen" | "change-pending" | "unpinned" | "orphan-pin";

export interface FileInput {
  fileNo: string;
  onWalrus: boolean;
  pin: PinState | null;
  journal: JournalEntry[];
  receipts: number; // receipt revisions on Walrus for this file
}

export interface FileRow {
  fileNo: string;
  status: FileStatus;
  amountDue: bigint;
  paid: bigint;
  revision: number;
  payTo: `0x${string}` | null;
  pinnedAt: Date | null;
  payments: JournalEntry[];
  receipts: number;
  pendingPayTo: `0x${string}` | null;
  pendingAt: Date | null;
  /** files the company's own test runs created (E2E-...), kept apart from real closings */
  test: boolean;
}

export type AlertKind = "unpinned" | "orphan-pin" | "change-pending" | "frozen" | "unreceipted";
export interface Alert {
  kind: AlertKind;
  severity: "high" | "medium" | "low";
  fileNo: string;
  text: string;
}

export interface Payment extends JournalEntry {
  fileNo: string;
  receipted: boolean;
}

export interface CompanyOverview {
  company: string;
  files: FileRow[];
  totals: { files: number; open: number; paid: number; due: bigint; received: bigint };
  payments: Payment[];
  alerts: Alert[];
  readMs: number;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const fmt = (v: bigint) => {
  const s = (Number(v) / 1e6).toFixed(2);
  return `${s} USDC`;
};

function statusOf(f: FileInput): FileStatus {
  const a = f.pin?.active;
  if (!a?.exists) return f.onWalrus ? "unpinned" : "orphan-pin";
  if (!f.onWalrus) return "orphan-pin";
  if (a.frozen) return "frozen";
  if (f.pin!.pending.exists) return "change-pending";
  if (a.closed) return "closed";
  if (a.paid >= a.amount && a.amount > 0n) return "paid";
  if (a.paid > 0n) return "part-paid";
  return "open";
}

/** Reconcile what Walrus lists with what Arc enforces, file by file, and roll it up. */
export function summarize(company: string, inputs: FileInput[], now = new Date(), readMs = 0): CompanyOverview {
  const files: FileRow[] = [];
  const alerts: Alert[] = [];
  const payments: Payment[] = [];
  for (const f of inputs) {
    const a = f.pin?.active;
    const status = statusOf(f);
    const paidEntries = f.journal.filter((j) => j.kind === "paid");
    const row: FileRow = {
      fileNo: f.fileNo,
      status,
      amountDue: a?.exists ? a.amount : 0n,
      paid: a?.exists ? a.paid : 0n,
      revision: a?.exists ? Number(a.revision) : 0,
      payTo: a?.exists && a.payTo !== ZERO ? a.payTo : null,
      pinnedAt: a?.exists ? new Date(Number(a.pinnedAt) * 1000) : null,
      payments: paidEntries,
      receipts: f.receipts,
      pendingPayTo: f.pin?.pending.exists ? f.pin.pending.payTo : null,
      pendingAt: f.pin?.pending.exists ? new Date(Number(f.pin.pending.effectiveAt) * 1000) : null,
      test: /^E2E-/i.test(f.fileNo),
    };
    files.push(row);
    // receipts are issued in payment order, so the first `receipts` payments are covered
    paidEntries.forEach((p, i) => payments.push({ ...p, fileNo: f.fileNo, receipted: i < f.receipts }));

    if (status === "unpinned")
      alerts.push({ kind: "unpinned", severity: "high", fileNo: f.fileNo, text: "Published on Walrus but never pinned on Arc. A stolen staff key looks like this; buyers are told not to pay it." });
    if (status === "orphan-pin")
      alerts.push({ kind: "orphan-pin", severity: "high", fileNo: f.fileNo, text: "Pinned on Arc with no instructions on Walrus. Buyers cannot check it." });
    if (row.pendingPayTo) {
      const mins = Math.max(0, Math.round((row.pendingAt!.getTime() - now.getTime()) / 60000));
      alerts.push({
        kind: "change-pending",
        severity: "high",
        fileNo: f.fileNo,
        text: `Payee change queued to ${row.pendingPayTo.slice(0, 6)}…${row.pendingPayTo.slice(-4)}, ${mins > 0 ? `takes effect in ${mins} min` : "ready to take effect"}. Confirm it by phone or cancel it.`,
      });
    }
    if (status === "frozen") alerts.push({ kind: "frozen", severity: "medium", fileNo: f.fileNo, text: "Online payment is on hold for this file." });
    const missing = paidEntries.length - f.receipts;
    if (missing > 0)
      alerts.push({ kind: "unreceipted", severity: "low", fileNo: f.fileNo, text: `${missing} payment${missing > 1 ? "s" : ""} on Arc still waiting for a receipt on Walrus.` });
  }
  const order: Record<Alert["severity"], number> = { high: 0, medium: 1, low: 2 };
  alerts.sort((x, y) => order[x.severity] - order[y.severity] || x.fileNo.localeCompare(y.fileNo));
  files.sort((x, y) => Number(x.test) - Number(y.test) || y.fileNo.localeCompare(x.fileNo, undefined, { numeric: true }));
  payments.sort((x, y) => y.at.getTime() - x.at.getTime());
  const real = files.filter((r) => !r.test);
  return {
    company,
    files,
    totals: {
      files: real.length,
      open: real.filter((r) => r.status === "open" || r.status === "part-paid").length,
      paid: real.filter((r) => r.status === "paid" || r.status === "closed").length,
      due: real.reduce((s, r) => s + (r.amountDue > r.paid ? r.amountDue - r.paid : 0n), 0n),
      received: real.reduce((s, r) => s + r.paid, 0n),
    },
    payments,
    alerts,
    readMs,
  };
}

/** Plain-words line for a status, for dashboards. */
export function statusLabel(s: FileStatus) {
  return {
    open: "Open",
    "part-paid": "Partly paid",
    paid: "Paid",
    closed: "Closed",
    frozen: "On hold",
    "change-pending": "Payee change pending",
    unpinned: "Not pinned on Arc",
    "orphan-pin": "Missing on Walrus",
  }[s];
}

export { fmt as formatUsdc };
