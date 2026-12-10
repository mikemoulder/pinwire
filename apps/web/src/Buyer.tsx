import { useCallback, useEffect, useMemo, useState } from "react";
import { createWalletClient, custom } from "viem";
import { aggregatorUrl, arcExplorerAddress, arcExplorerTx, usdc, type VerifyResult, type Check } from "@pinwire/sdk";
import { api, following, pinwireFor, shortAddr, type AppConfig, type Following } from "./lib";

type PayState =
  | { kind: "idle" }
  | { kind: "paying" }
  | { kind: "done"; hash: string; settledMs: number; url: string }
  | { kind: "error"; message: string };

export function Buyer({ cfg }: { cfg: AppConfig }) {
  const pw = useMemo(() => pinwireFor(cfg), [cfg]);
  const [follow, setFollow] = useState<Following | null>(following.get());
  const [email, setEmail] = useState("");
  const [checkedEmail, setCheckedEmail] = useState<string | null>(null);
  const [v, setV] = useState<VerifyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pay, setPay] = useState<PayState>({ kind: "idle" });
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const run = useCallback(
    async (text?: string) => {
      if (!follow) return;
      setBusy(true);
      setErr(null);
      setPay({ kind: "idle" });
      try {
        const r = await pw.verify({ company: follow.company, fileNo: follow.fileNo, pastedEmail: text || undefined });
        setV(r);
        setCheckedEmail(text || null);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [follow, pw],
  );

  useEffect(() => {
    run();
  }, [run]);

  const loadSample = async (which: "real" | "fake") => {
    const fromApi = await fetch("/api/demo/emails").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const t: string = fromApi?.[which] ?? (await (await fetch(`/demo/email-${which}.txt`)).text());
    setEmail(t);
    run(t);
  };

  const doPay = async () => {
    if (!v?.ok || !v.payable) return;
    setPay({ kind: "paying" });
    try {
      if (cfg.consoleEnabled) {
        const r = await api("/api/demo/pay", { pastedEmail: checkedEmail ?? undefined });
        if (r.refused) throw new Error(r.checks.map((c: Check) => c.detail).join(" "));
        setPay({ kind: "done", hash: r.hash, settledMs: r.settledMs, url: r.url });
      } else {
        const eth = (window as any).ethereum;
        if (!eth) throw new Error("No browser wallet found.");
        const [account] = await eth.request({ method: "eth_requestAccounts" });
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${pw.arc.chain.id.toString(16)}` }] }).catch(() => {});
        const w = createWalletClient({ account, chain: pw.arc.chain, transport: custom(eth) });
        const r = await pw.pay(v, w as any);
        setPay({ kind: "done", hash: r.hash, settledMs: r.settledMs, url: arcExplorerTx(cfg.arcNetwork, r.hash) });
      }
      run(checkedEmail ?? undefined);
    } catch (e) {
      setPay({ kind: "error", message: (e as Error).message.split("\n")[0] });
    }
  };

  if (!follow) return <FollowForm cfg={cfg} onFollow={(f) => (following.set(f), setFollow(f))} />;

  const fails = v?.checks.filter((c) => c.status === "fail") ?? [];
  const verdict: "safe" | "danger" | "pending" = !v ? "pending" : v.ok ? "safe" : "danger";
  const headline = !v
    ? "Checking the pinned instructions…"
    : v.ok
      ? checkedEmail
        ? "This email matches the pinned instructions."
        : "Pinned instructions verified on both chains."
      : fails[0]?.id === "email-address"
        ? "Do not pay. This email's payment address is not the pinned one."
        : `Do not pay. ${fails[0]?.label ?? "Verification failed"}.`;

  return (
    <main className="buyer">
      <section className="col main-col">
        <div className="card follow-card">
          <div className="eyebrow">You are following</div>
          <div className="follow-row">
            <div>
              <div className="company">{v?.company?.morseSlug ? displayName(v) : follow.company}</div>
              <div className="file">
                File <b>{follow.fileNo}</b> · since {new Date(follow.since).toLocaleDateString()}
              </div>
            </div>
            {v?.company && (
              <span className={`badge ${v.company.verified ? "ok" : "bad"}`}>{v.company.verified ? "Verified company" : "Unverified"}</span>
            )}
          </div>
          <p className="hint">
            Set at contract signing, on this device. Pinwire never takes the company or the address from an email.{" "}
            <button className="link" onClick={() => (following.clear(), setFollow(null), setV(null))}>
              change
            </button>
          </p>
        </div>

        <div className="card">
          <label className="eyebrow" htmlFor="email">
            Got payment instructions by email? Paste them here.
          </label>
          <textarea
            id="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Paste the whole email: Pinwire pulls out the payment address and checks it against the pinned instructions."
            rows={8}
          />
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => run(email)}>
              {busy ? "Checking…" : "Check this email"}
            </button>
            <span className="spacer" />
            <button className="ghost" onClick={() => loadSample("real")}>Sample: real email</button>
            <button className="ghost" onClick={() => loadSample("fake")}>Sample: scam email</button>
          </div>
        </div>

        <div className={`verdict ${verdict}`} aria-live="polite">
          <div className="verdict-icon">{verdict === "safe" ? "✓" : verdict === "danger" ? "✕" : "…"}</div>
          <div>
            <div className="verdict-title">{verdict === "safe" ? "Safe to pay" : verdict === "danger" ? "Stop" : "Verifying"}</div>
            <div className="verdict-sub">{headline}</div>
          </div>
        </div>
        {err && <div className="error">{err}</div>}

        {v && (
          <ol className="checks">
            {v.checks.map((c) => (
              <li key={c.id} className={c.status}>
                <span className="dot" />
                <div>
                  <div className="check-label">{c.label}</div>
                  <div className="check-detail">{c.detail}</div>
                </div>
              </li>
            ))}
          </ol>
        )}

        {v?.payable && (
          <div className="card pay-card">
            <div className="pay-row">
              <div>
                <div className="eyebrow">Cash to close</div>
                <div className="amount">
                  {Number(usdc.format(v.payable.amount)).toLocaleString(undefined, { minimumFractionDigits: 2 })} <small>USDC</small>
                </div>
                <div className="hint">
                  To escrow {shortAddr(v.pin?.active.payTo)} through {shortAddr(v.payable.payContract)} on Arc
                </div>
              </div>
              <button className="pay" disabled={!v.ok || pay.kind === "paying" || v.payable.amount === 0n} onClick={doPay}>
                {pay.kind === "paying" ? "Settling…" : v.payable.amount === 0n ? "Paid in full" : v.ok ? "Pay with USDC" : "Payment blocked"}
              </button>
            </div>
            {pay.kind === "done" && (
              <div className="settled">
                <b>Final on Arc in {(pay.settledMs / 1000).toFixed(2)}s.</b> No recall window needed, because the payee was verified first.{" "}
                <a href={pay.url} target="_blank" rel="noreferrer">
                  View transaction ↗
                </a>
              </div>
            )}
            {pay.kind === "error" && <div className="error">Payment refused: {pay.message}</div>}
          </div>
        )}
      </section>

      <aside className="col side-col">
        {v?.pin?.pending.exists && <PendingBanner v={v} now={now} />}
        {v?.instructions && <InstructionsDoc v={v} cfg={cfg} pw={pw} />}
        {v && v.history.length > 0 && <History v={v} />}
      </aside>
    </main>
  );
}

function displayName(v: VerifyResult) {
  return v.company?.slug === "acme-title" ? "Acme Title & Escrow (demo)" : v.company?.slug;
}

function PendingBanner({ v, now }: { v: VerifyResult; now: number }) {
  const eff = Number(v.pin!.pending.effectiveAt) * 1000;
  const left = Math.max(0, Math.round((eff - now) / 1000));
  return (
    <div className="pending">
      <div className="eyebrow">Payee change requested</div>
      <div className="countdown">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </div>
      <p>
        Someone holding the company's Arc key asked to send funds to <code>{shortAddr(v.pin!.pending.payTo)}</code>. Payments are frozen until the cooldown ends, so everyone has time to notice.
        Call the title company on the number from your contract.
      </p>
    </div>
  );
}

function InstructionsDoc({ v, cfg, pw }: { v: VerifyResult; cfg: AppConfig; pw: ReturnType<typeof pinwireFor> }) {
  const i = v.instructions!;
  const pinOk = v.checks.find((c) => c.id === "fingerprint")?.status === "pass";
  return (
    <div className="doc">
      <div className="doc-head">
        <div>
          <div className="eyebrow">Pinned payment instructions</div>
          <div className="doc-title">{i.property}</div>
        </div>
        <div className={`stamp ${pinOk ? "ok" : "bad"}`}>{pinOk ? "PINNED" : "MISMATCH"}</div>
      </div>
      <dl>
        <dt>File</dt>
        <dd>{i.fileNo}</dd>
        <dt>Payer</dt>
        <dd>{i.payer}</dd>
        <dt>Amount</dt>
        <dd>
          {i.amountDue} {i.currency}
        </dd>
        <dt>Pay via</dt>
        <dd>
          <a href={arcExplorerAddress(cfg.arcNetwork, i.payContract)} target="_blank" rel="noreferrer">
            <code>{i.payContract}</code>
          </a>
        </dd>
        <dt>Payee</dt>
        <dd>
          <code>{i.payTo}</code>
        </dd>
        <dt>Valid until</dt>
        <dd>{i.validUntil}</dd>
      </dl>
      <div className="fingerprints">
        <div>
          <span>Walrus revision {v.current?.id}</span>
          <code>{shortHash(v.current?.docHash)}</code>
        </div>
        <div>
          <span>Arc pin (rev {String(v.pin?.active.revision ?? "–")})</span>
          <code>{shortHash(v.pin?.active.docHash)}</code>
        </div>
      </div>
      <div className="doc-links">
        {v.pin?.active.blobId && (
          <a href={aggregatorUrl(pw.morse, v.pin.active.blobId)} target="_blank" rel="noreferrer">
            Raw document on Walrus ↗
          </a>
        )}
        <a href={`https://suiscan.xyz/${cfg.suiNetwork}/object/${v.company?.morsePublication}`} target="_blank" rel="noreferrer">
          Morse publication ↗
        </a>
      </div>
    </div>
  );
}

function History({ v }: { v: VerifyResult }) {
  const pinned = v.pin?.active.docHash.toLowerCase();
  return (
    <div className="card history">
      <div className="eyebrow">Revision history on Walrus</div>
      <ol>
        {[...v.history].reverse().map((r) => {
          const doc = r.json as any;
          const isPinned = r.docHash.toLowerCase() === pinned;
          return (
            <li key={r.id} className={`${isPinned ? "pinned" : ""} ${r.isPublicHead ? "head" : ""}`}>
              <div className="rev-top">
                <b>Rev {r.id}</b>
                {r.isPublicHead && <span className="tag">current</span>}
                {isPinned && <span className="tag ok">pinned on Arc</span>}
                {!isPinned && r.isPublicHead && <span className="tag bad">not pinned</span>}
                {r.authorCapRevoked === true && <span className="tag bad">author revoked</span>}
              </div>
              <div className="rev-body">
                payee <code>{shortAddr(doc?.payTo)}</code> · by <code>{shortAddr(r.author)}</code> · <code>{shortHash(r.docHash)}</code>
              </div>
              {doc?.note && <div className="rev-note">“{doc.note}”</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function FollowForm({ cfg, onFollow }: { cfg: AppConfig; onFollow: (f: Following) => void }) {
  const [company, setCompany] = useState(cfg.company);
  const [fileNo, setFileNo] = useState(cfg.fileNo);
  return (
    <main className="buyer single">
      <div className="card follow-new">
        <div className="eyebrow">Step 1, at contract signing</div>
        <h1>Follow your closing</h1>
        <p>
          Your title company gives you a code or QR when you sign. Pinwire remembers it on this device, so later emails can only be <i>checked</i>, never trusted.
        </p>
        <label>
          Company code
          <input value={company} onChange={(e) => setCompany(e.target.value)} />
        </label>
        <label>
          File number
          <input value={fileNo} onChange={(e) => setFileNo(e.target.value)} />
        </label>
        <button className="primary" onClick={() => onFollow({ company: company.trim(), fileNo: fileNo.trim(), since: new Date().toISOString() })}>
          Follow this closing
        </button>
      </div>
    </main>
  );
}

const shortHash = (h?: string) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "–");
