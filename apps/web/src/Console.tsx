import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api, shortAddr, type AppConfig } from "./lib";

interface LogLine {
  at: string;
  text: string;
  kind: "info" | "ok" | "bad";
  link?: string;
}

const ACTIONS: { id: string; path: string; label: string; blurb: string; kind: "ok" | "bad" | "info" }[] = [
  { id: "publish", path: "/api/console/publish", label: "Publish & pin instructions", blurb: "Closing officer writes the instructions to Walrus; the company pins the fingerprint on Arc.", kind: "ok" },
  { id: "attack", path: "/api/console/attack-staff-key", label: "Attack: stolen staff key", blurb: "Attacker uses a phished staff key to publish a revision with their own wallet. They cannot touch Arc.", kind: "bad" },
  { id: "revoke", path: "/api/console/revoke-staff", label: "Revoke staff PublisherCap", blurb: "Owner revokes the compromised key on Sui. Its revisions are flagged everywhere.", kind: "info" },
  { id: "restore", path: "/api/console/restore", label: "Restore correct instructions", blurb: "Owner republishes the real instructions; same payee, so the Arc pin updates immediately.", kind: "ok" },
  { id: "change", path: "/api/console/change-payee", label: "Attack: change payee on Arc", blurb: "Even with the company's Arc key, a new payee waits out the cooldown while every buyer sees a warning.", kind: "bad" },
  { id: "cancel", path: "/api/console/cancel-pending", label: "Cancel pending payee change", blurb: "Company spots the change and cancels it before it takes effect.", kind: "info" },
  { id: "newcap", path: "/api/console/new-staff-cap", label: "Issue new staff cap", blurb: "Give the closing officer a fresh key (resets the demo).", kind: "info" },
];

export function Console({ cfg }: { cfg: AppConfig }) {
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [bal, setBal] = useState<Record<string, string>>({});
  const followUrl = `${location.origin}${location.pathname}#/follow?c=${cfg.company}&f=${cfg.fileNo}`;

  const refresh = () => api("/api/demo/balances").then(setBal).catch(() => {});
  useEffect(() => {
    refresh();
  }, []);

  const push = (l: Omit<LogLine, "at">) => setLog((x) => [{ ...l, at: new Date().toLocaleTimeString() }, ...x]);

  const run = async (a: (typeof ACTIONS)[number]) => {
    setBusy(a.id);
    push({ text: `${a.label}…`, kind: "info" });
    try {
      const r = await api(a.path, {});
      const arc = r.arcTx ? ` · Arc ${shortAddr(r.arcTx)}` : "";
      const morse = r.morse ? ` · Morse rev ${r.morse.revisionId} (${shortAddr(r.morse.blobId)})` : r.digest ? ` · Sui ${shortAddr(r.digest)}` : "";
      push({ text: `${a.label}: done${morse}${arc}`, kind: a.kind === "bad" ? "bad" : "ok", link: r.arcTxUrl });
    } catch (e) {
      push({ text: `${a.label}: ${(e as Error).message}`, kind: "bad" });
    } finally {
      setBusy(null);
      refresh();
    }
  };

  return (
    <main className="console">
      <section className="col main-col">
        <div className="card">
          <div className="eyebrow">Title Console · Acme Title &amp; Escrow (demo)</div>
          <h1>File {cfg.fileNo}</h1>
          <p className="hint">
            Morse publication <code>{shortAddr(cfg.publicationId)}</code> · PinnedPay <code>{shortAddr(cfg.payContract)}</code>
          </p>
        </div>
        <div className="actions">
          {ACTIONS.map((a) => (
            <button key={a.id} className={`action ${a.kind}`} disabled={!!busy} onClick={() => run(a)}>
              <b>{busy === a.id ? "Working…" : a.label}</b>
              <span>{a.blurb}</span>
            </button>
          ))}
        </div>
        <div className="card log">
          <div className="eyebrow">Activity</div>
          {log.length === 0 && <p className="hint">Nothing yet.</p>}
          <ul>
            {log.map((l, i) => (
              <li key={i} className={l.kind}>
                <span>{l.at}</span> {l.text}{" "}
                {l.link && (
                  <a href={l.link} target="_blank" rel="noreferrer">
                    ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      </section>
      <aside className="col side-col">
        <div className="card qr">
          <div className="eyebrow">Hand to the buyer at signing</div>
          <QRCodeSVG value={followUrl} size={180} bgColor="transparent" fgColor="#1b1b1b" />
          <code className="code">
            {cfg.company} / {cfg.fileNo}
          </code>
          <a href={followUrl} className="hint">Open follow link</a>
        </div>
        <div className="card">
          <div className="eyebrow">Balances (USDC on Arc)</div>
          <dl className="bal">
            <dt>Buyer (Maria)</dt>
            <dd>{bal.buyer ?? "–"}</dd>
            <dt>Escrow (real payee)</dt>
            <dd>{bal.escrow ?? "–"}</dd>
            <dt>Attacker</dt>
            <dd>{bal.attacker ?? "–"}</dd>
          </dl>
        </div>
      </aside>
    </main>
  );
}
