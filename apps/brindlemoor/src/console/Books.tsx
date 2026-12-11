import { useEffect, useState } from "react";
import { statusLabel, usdc, type CompanyOverview, type FileRow } from "pinwire-sdk";
import { followUrl, pinwireFor, short, type Config } from "../shared/lib";
import * as I from "../shared/icons";

// All closings: the company's books, read from both chains through Pinwire.overview(). There
// is no Brindlemoor database behind this view and no Pinwire account: every number here is
// what Walrus and Arc say, so the office, an auditor or a lender each get the same picture.

const tone = (s: FileRow["status"]) =>
  s === "open" || s === "part-paid" ? "open" : s === "paid" || s === "closed" ? "ok" : s === "frozen" ? "warn" : "bad";
const money = (v: bigint) => Number(usdc.format(v)).toFixed(2);
const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

export function Books({ cfg, onOpen }: { cfg: Config; onOpen: (fileNo: string) => void }) {
  const [o, setO] = useState<CompanyOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      pinwireFor(cfg)
        .overview(cfg.company)
        .then((x) => live && (setO(x), setErr(null)))
        .catch((e) => {
          console.warn("books", e);
          const m = (e as Error).message.split("\n")[0];
          live && setErr(/HTTP request failed|fetch|network|timed? ?out|429/i.test(m) ? "Arc did not answer just now. Trying again every 30 seconds." : m);
        });
    load();
    const t = setInterval(load, 30_000);
    return () => ((live = false), clearInterval(t));
  }, [cfg]);

  if (!o) return <div className="bm-books">{err ? <p className="bm-muted is-bad">Could not read the books: {err}</p> : <p className="bm-muted"><I.LoaderCircle className="bm-spin" /> Reading every closing from Arc and Walrus…</p>}</div>;

  const real = o.files.filter((f) => !f.test);
  const tests = o.files.filter((f) => f.test);

  return (
    <div className="bm-books">
      <div className="bm-books__head">
        <div>
          <p className="bm-label">All closings</p>
          <h1>Brindlemoor's books</h1>
          <p className="bm-sub">
            Every file published on Walrus, checked against its pin and payments on Arc. Read in {(o.readMs / 1000).toFixed(1)} s, with no database and no
            account: anyone can build this view with <code>pinwire-sdk</code>.
          </p>
        </div>
      </div>

      <div className="bm-tiles">
        <div><span>Open files</span><b>{o.totals.open}</b></div>
        <div><span>Paid or closed</span><b>{o.totals.paid}</b></div>
        <div><span>Still due</span><b>{money(o.totals.due)} <small>USDC</small></b></div>
        <div><span>Received</span><b>{money(o.totals.received)} <small>USDC</small></b></div>
      </div>

      <div className="bm-card">
        <p className="bm-label">Needs attention</p>
        {!o.alerts.length && <p className="bm-muted bm-allclear"><I.ShieldCheck className="is-ok" /> Nothing. Every file on Walrus is pinned on Arc, and every payment has its receipt.</p>}
        <ul className="bm-alerts">
          {o.alerts.map((a, i) => (
            <li key={i} className={`is-${a.severity}`}>
              <I.TriangleAlert />
              <span><b>{a.fileNo}</b> {a.text}</span>
              <button className="bm-link" onClick={() => onOpen(a.fileNo)}>Open</button>
            </li>
          ))}
        </ul>
      </div>

      <div className="bm-card bm-ledger">
        <p className="bm-label">Files</p>
        <FileTable rows={real} cfg={cfg} onOpen={onOpen} />
        {tests.length > 0 && (
          <details>
            <summary>{tests.length} test runs, kept out of the totals</summary>
            <FileTable rows={tests} cfg={cfg} onOpen={onOpen} />
          </details>
        )}
      </div>

      <div className="bm-card bm-ledger">
        <p className="bm-label">Payments</p>
        {!o.payments.length && <p className="bm-muted">No payments yet.</p>}
        <table>
          <thead><tr><th>When</th><th>File</th><th className="num">Amount</th><th>Payer</th><th>Receipt on Walrus</th></tr></thead>
          <tbody>
            {o.payments.filter((p) => !/^E2E-/i.test(p.fileNo)).map((p) => (
              <tr key={`${p.fileNo}:${p.index}`}>
                <td>{when(p.at)}</td>
                <td><code>{p.fileNo}</code></td>
                <td className="num">{money(p.amount)} USDC</td>
                <td><code>{short(p.actor)}</code></td>
                <td>{p.receipted ? <span className="is-ok">issued</span> : <span className="is-warn">on its way</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FileTable({ rows, cfg, onOpen }: { rows: FileRow[]; cfg: Config; onOpen: (f: string) => void }) {
  return (
    <table>
      <thead><tr><th>File</th><th>Status</th><th className="num">Paid</th><th className="num">Due</th><th className="num">Revision</th><th className="num">Receipts</th><th>Pinned</th><th /></tr></thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.fileNo} className={f.fileNo === cfg.fileNo ? "is-current" : ""}>
            <td><code>{f.fileNo}</code></td>
            <td><span className={`bm-pill is-${tone(f.status)}`}>{statusLabel(f.status)}</span></td>
            <td className="num">{money(f.paid)}</td>
            <td className="num">{money(f.amountDue)}</td>
            <td className="num">{f.pinnedAt ? f.revision : "–"}</td>
            <td className="num">{f.payments.length ? `${Math.min(f.receipts, f.payments.length)} of ${f.payments.length}` : "–"}</td>
            <td>{f.pinnedAt ? when(f.pinnedAt) : "–"}</td>
            <td>
              <div className="bm-ledger__go">
                <button className="bm-link" onClick={() => onOpen(f.fileNo)}>Open</button>
                <a className="bm-link" href={followUrl({ company: cfg.company, fileNo: f.fileNo })} target="_blank" rel="noreferrer">Verify <I.ExternalLink /></a>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
