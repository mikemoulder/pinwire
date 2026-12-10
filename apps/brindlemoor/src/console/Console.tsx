import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { arcExplorerTx, suiExplorerTx, usdc, type VerifyResult } from "@pinwire/sdk";
import { api, followUrl, loadConfig, pinwireFor, short, type Config } from "../shared/lib";
import * as I from "../shared/icons";

type Kind = "routine" | "attack" | "defence";
interface Action {
  id: string;
  path: string;
  label: string;
  blurb: string;
  kind: Kind;
}

const CLOSING: Action[] = [
  { id: "publish", path: "/api/console/publish", label: "Publish and pin instructions", blurb: "Dana publishes to Walrus with her staff key; Marcus pins the fingerprint on Arc.", kind: "routine" },
  { id: "open", path: "/api/console/open-closing", label: "Open the next closing", blurb: "A new file number, published and pinned. Paid files are never reopened.", kind: "routine" },
];
const DRILLS: Action[] = [
  { id: "attack", path: "/api/console/attack-staff-key", label: "Stolen staff key publishes", blurb: "A phished staff key writes a revision paying the attacker. It cannot touch Arc.", kind: "attack" },
  { id: "revoke", path: "/api/console/revoke-staff", label: "Revoke the staff key", blurb: "The owner revokes Dana's PublisherCap on Sui. Its revisions show as revoked.", kind: "defence" },
  { id: "restore", path: "/api/console/restore", label: "Restore the instructions", blurb: "The owner republishes the real document. Same payee, so Arc re-pins at once.", kind: "defence" },
  { id: "change", path: "/api/console/change-payee", label: "Change the payee on Arc", blurb: "With the Arc key, a new payee is queued behind the cooldown, visible to every buyer.", kind: "attack" },
  { id: "cancel", path: "/api/console/cancel-pending", label: "Cancel the payee change", blurb: "Re-pin the current payee: the change is dropped and both chains agree again.", kind: "defence" },
  { id: "newcap", path: "/api/console/new-staff-cap", label: "Issue a new staff key", blurb: "Give Dana a fresh PublisherCap after a revocation.", kind: "routine" },
];

interface LogLine {
  at: string;
  text: string;
  kind: "info" | "ok" | "bad";
  links: { label: string; href: string }[];
}

export function Console() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [v, setV] = useState<VerifyResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [bal, setBal] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    loadConfig().then(setCfg);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const refresh = useCallback(async (c: Config) => {
    setChecking(true);
    try {
      setV(await pinwireFor(c).verify({ company: c.company, fileNo: c.fileNo }));
    } finally {
      setChecking(false);
    }
    if (c.live) api("/api/demo/balances").then(setBal).catch(() => {});
  }, []);

  useEffect(() => {
    if (!cfg) return;
    refresh(cfg);
    const t = setInterval(() => refresh(cfg), 15_000);
    return () => clearInterval(t);
  }, [cfg, refresh]);

  const push = (l: Omit<LogLine, "at">) => setLog((x) => [{ ...l, at: new Date().toLocaleTimeString("en-US", { hour12: false }) }, ...x].slice(0, 40));

  const run = async (a: Action) => {
    if (!cfg) return;
    setBusy(a.id);
    try {
      const r = await api(a.path, {});
      const links: LogLine["links"] = [];
      if (r.arcTx) links.push({ label: "Arc tx", href: arcExplorerTx(cfg.arc, r.arcTx) });
      if (r.morse?.digest) links.push({ label: "Sui tx", href: suiExplorerTx(pinwireFor(cfg).morse, r.morse.digest) });
      if (r.digest) links.push({ label: "Sui tx", href: suiExplorerTx(pinwireFor(cfg).morse, r.digest) });
      const detail = r.nothingPending
        ? "nothing was pending"
        : r.fileNo
          ? `now on file ${r.fileNo}`
          : r.morse?.revisionId !== undefined
            ? `Walrus revision ${r.morse.revisionId}`
            : r.publisherCapId
              ? `cap ${short(r.publisherCapId)}`
              : "done";
      push({ text: `${a.label}: ${detail}`, kind: a.kind === "attack" ? "bad" : "ok", links });
      const next = r.fileNo ? { ...cfg, fileNo: r.fileNo } : cfg;
      if (r.fileNo) setCfg(next);
      await refresh(next);
    } catch (e) {
      push({ text: `${a.label} failed: ${(e as Error).message.split("\n")[0]}`, kind: "bad", links: [] });
    } finally {
      setBusy(null);
    }
  };

  if (!cfg) return <div className="bm-boot">Loading the console…</div>;

  const fails = v?.checks.filter((c) => c.status === "fail") ?? [];
  const pin = v?.pin;
  const pending = pin?.pending.exists ? pin.pending : null;
  const left = pending ? Math.max(0, Math.round((Number(pending.effectiveAt) * 1000 - now) / 1000)) : 0;
  const paid = pin ? usdc.format(pin.active.paid) : null;
  const due = pin ? usdc.format(pin.active.amount) : null;
  const url = followUrl(cfg);

  return (
    <div className="bm-app">
      <header className="bm-bar">
        <a className="bm-logo" href="/">
          <span className="mark" data-mark="ring" aria-hidden="true"></span>Brindlemoor
        </a>
        <span className="bm-bar__app">Staff console</span>
        <span className="bm-sp" />
        <span className={`bm-mode ${cfg.live ? "is-live" : ""}`}>{cfg.live ? "Signed in on the office machine" : "Read only: actions run on the office machine"}</span>
      </header>

      <main className="bm-main">
        <div className="bm-file">
          <div className="bm-file__head">
            <div>
              <p className="bm-label">Current closing</p>
              <h1>File {cfg.fileNo}</h1>
              <p className="bm-sub">{v?.instructions?.property ?? "…"}{v?.instructions?.payer ? ` · buyer ${v.instructions.payer}` : ""}</p>
            </div>
            <div className={`bm-buyer ${!v || checking ? "is-wait" : v.ok ? "is-ok" : "is-bad"}`}>
              <span className="bm-buyer__k">What the buyer sees</span>
              <b>{!v ? "Checking…" : v.ok ? "Safe to pay" : "Stop"}</b>
              <span>{!v ? "" : v.ok ? `All ${v.checks.length} checks pass` : fails.map((f) => f.label).join(" · ")}</span>
            </div>
          </div>

          <dl className="bm-facts">
            <div><dt>Pinned payee</dt><dd><code>{short(pin?.active.payTo)}</code>{pin && cfg.roles?.escrow && pin.active.payTo.toLowerCase() === cfg.roles.escrow.toLowerCase() ? <em className="is-ok">escrow</em> : pin ? <em className="is-bad">not escrow</em> : null}</dd></div>
            <div><dt>Fingerprint on Arc</dt><dd><code>{short(pin?.active.docHash)}</code></dd></div>
            <div><dt>Walrus head</dt><dd><code>{short(v?.current?.docHash)}</code>{v?.current && pin ? (v.current.docHash === pin.active.docHash ? <em className="is-ok">matches</em> : <em className="is-bad">differs</em>) : null}</dd></div>
            <div><dt>Paid</dt><dd>{paid !== null ? `${paid} of ${due} USDC` : "…"}</dd></div>
          </dl>

          {pending && (
            <div className="bm-pending">
              <I.Clock />
              <div>
                <b>Payee change queued to <code>{short(pending.payTo)}</code></b>
                <span>Applies in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} unless cancelled. Buyers following the file see it now and cannot pay.</span>
              </div>
            </div>
          )}

          <div className="bm-groups">
            <ActionGroup title="Closing" actions={CLOSING} busy={busy} live={cfg.live} run={run} />
            <ActionGroup title="Security drills" note="Run each attack against the live chains and watch the buyer's view." actions={DRILLS} busy={busy} live={cfg.live} run={run} />
          </div>
        </div>

        <aside className="bm-side">
          <div className="bm-card bm-qr">
            <p className="bm-label">Hand to the buyer at signing</p>
            <QRCodeSVG value={url} size={168} marginSize={0} fgColor="#111111" bgColor="#ffffff" />
            <code>{cfg.company} · {cfg.fileNo}</code>
            <div className="bm-qr__links">
              <a href={`/closing/`} target="_blank" rel="noreferrer">Print the closing page <I.ExternalLink /></a>
              <a href={url} target="_blank" rel="noreferrer">Open in Pinwire Verify <I.ExternalLink /></a>
            </div>
          </div>

          <div className="bm-card">
            <p className="bm-label">Revisions on Walrus</p>
            <ol className="bm-revs">
              {[...(v?.history ?? [])].reverse().slice(0, 6).map((r) => {
                const doc = r.json as { payTo?: string } | null;
                const isPin = pin?.active.docHash === r.docHash;
                return (
                  <li key={r.id} className={isPin ? "is-pin" : r.authorCapRevoked ? "is-bad" : ""}>
                    <b>{r.id}</b>
                    <span>payee <code>{short(doc?.payTo)}</code>{r.authorCapRevoked ? ", revoked key" : ""}</span>
                    <em>{isPin ? "pinned" : r.isPublicHead ? "head, unpinned" : ""}</em>
                  </li>
                );
              })}
            </ol>
          </div>

          {cfg.live && (
            <div className="bm-card">
              <p className="bm-label">Demo balances, USDC on Arc</p>
              <dl className="bm-bal">
                <dt>Buyer</dt><dd>{bal.buyer ?? "…"}</dd>
                <dt>Escrow</dt><dd>{bal.escrow ?? "…"}</dd>
                <dt>Attacker</dt><dd>{bal.attacker ?? "…"}</dd>
              </dl>
            </div>
          )}

          <div className="bm-card bm-log">
            <p className="bm-label">Activity</p>
            {log.length === 0 && <p className="bm-muted">Nothing yet this session.</p>}
            <ul>
              {log.map((l, i) => (
                <li key={i} className={`is-${l.kind}`}>
                  <span className="bm-log__t">{l.at}</span>
                  <span>
                    {l.text}
                    {l.links.map((k) => (
                      <a key={k.href} href={k.href} target="_blank" rel="noreferrer">
                        {k.label} <I.ExternalLink />
                      </a>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </main>
    </div>
  );
}

function ActionGroup({ title, note, actions, busy, live, run }: { title: string; note?: string; actions: Action[]; busy: string | null; live: boolean; run: (a: Action) => void }) {
  return (
    <div className="bm-group">
      <div className="bm-group__head">
        <h2>{title}</h2>
        {note && <p>{note}</p>}
      </div>
      <div className="bm-actions">
        {actions.map((a) => (
          <button key={a.id} className={`bm-action is-${a.kind}`} disabled={!live || !!busy} onClick={() => run(a)}>
            <span className="bm-action__i">{a.kind === "attack" ? <I.TriangleAlert /> : a.kind === "defence" ? <I.ShieldCheck /> : <I.FileText />}</span>
            <span className="bm-action__t">
              <b>{busy === a.id ? "Working on both chains…" : a.label}</b>
              <span>{a.blurb}</span>
            </span>
            {busy === a.id && <I.LoaderCircle className="bm-spin" />}
          </button>
        ))}
      </div>
    </div>
  );
}
