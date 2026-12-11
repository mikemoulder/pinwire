import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createWalletClient, custom } from "viem";
import { aggregatorUrl, arcExplorerAddress, arcExplorerTx, usdc, type Check, type VerifyResult } from "pinwire-sdk";
import { MAINNET, config, demoFile, demoWalletAvailable, otherNetworkHref, readError, follows, pinwire, short, usd, type Followed } from "./lib";
import * as I from "./icons";
import { FundPanel } from "./Fund";

type Verdict = "checking" | "safe" | "stop";
const keyOf = (f: { company: string; fileNo: string }) => `${f.company}/${f.fileNo}`;

export function App() {
  const [list, setList] = useState<Followed[]>(() => follows.all());
  const [selected, setSelected] = useState<string | null>(() => (follows.all()[0] ? keyOf(follows.all()[0]) : null));
  const [adding, setAdding] = useState(false);
  const [invite, setInvite] = useState<{ company: string; fileNo: string } | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [demoWallet, setDemoWallet] = useState(false);

  // A QR code on the closing page opens /verify/?company=…&file=…
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const company = q.get("company")?.trim().toLowerCase();
    const asked = q.get("file")?.trim().toUpperCase();
    // ?file=demo asks for whichever demo invoice is still open
    const open = (fileNo: string) => {
      const already = follows.all().find((x) => x.company === company && x.fileNo === fileNo);
      if (already) setSelected(keyOf(already));
      else setInvite({ company: company!, fileNo });
    };
    if (company && asked) {
      if (asked === "DEMO") void demoFile().then(open);
      else open(asked);
      history.replaceState(null, "", MAINNET ? `${location.pathname}?net=mainnet` : location.pathname);
    }
    demoWalletAvailable().then((ok) => setDemoWallet(ok && !MAINNET)); // the dev wallet holds testnet keys only
  }, []);

  const current = list.find((f) => keyOf(f) === selected) ?? null;
  const showFollow = adding || !!invite || list.length === 0;

  const doFollow = (f: { company: string; fileNo: string }) => {
    const next = follows.add(f);
    setList(next);
    setSelected(keyOf(f));
    setAdding(false);
    setInvite(null);
  };
  const unfollow = (f: Followed) => {
    const next = follows.remove(f);
    setList(next);
    setSelected(next[0] ? keyOf(next[0]) : null);
  };
  const report = useCallback((k: string, v: Verdict) => setVerdicts((m) => (m[k] === v ? m : { ...m, [k]: v })), []);

  return (
    <div className="vf">
      <header className="vf-bar">
        <a className="vf-logo" href="/">
          <span className="mark" data-mark="dots" aria-hidden="true"></span>Pinwire
        </a>
        <span className="vf-bar__app">Verify</span>
        <span className="vf-bar__sp" />
        <nav className="vf-net" aria-label="Network">
          <span className="vf-net__dot" aria-hidden="true" />
          <span className="vf-net__name">Arc + Walrus</span>
          <span className="vf-seg">
            <a href={MAINNET ? otherNetworkHref : "/verify/"} aria-current={MAINNET ? undefined : "page"} title="Test money: the demo invoices and the attacks">Testnet</a>
            <a href={MAINNET ? "/verify/?net=mainnet" : otherNetworkHref} aria-current={MAINNET ? "page" : undefined} title="Real USDC on Arc mainnet, documents on Walrus mainnet">Mainnet</a>
          </span>
        </nav>
        <a className="vf-bar__link" href="/docs/buyers.html">How it works</a>
        <ThemeToggle />
      </header>

      <div className="vf-body">
        <nav className="vf-rail" aria-label="Files you follow">
          <p className="vf-label">Following</p>
          {list.length === 0 && <p className="vf-rail__empty">No files yet.</p>}
          <ul>
            {list.map((f) => {
              const k = keyOf(f);
              const v = verdicts[k];
              return (
                <li key={k}>
                  <button
                    className={`vf-file ${k === selected && !showFollow ? "is-on" : ""}`}
                    onClick={() => (setSelected(k), setAdding(false), setInvite(null))}
                  >
                    <span className={`vf-dot is-${v ?? "checking"}`} aria-hidden="true" />
                    <span className="vf-file__t">
                      <b>{f.fileNo}</b>
                      <span>{f.company}</span>
                    </span>
                    <span className="vf-file__st">{v === "stop" ? "Stop" : v === "safe" ? "OK" : ""}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button className="vf-add" onClick={() => (setAdding(true), setInvite(null))}>
            <I.Plus /> Follow a file
          </button>
          <div className="vf-rail__foot">
            Followed files are stored on this device only. Pinwire never takes a company or an address from an email.
          </div>
        </nav>

        <main className="vf-main" id="main">
          {showFollow ? (
            <FollowScreen key={invite ? keyOf(invite) : "new"} invite={invite} onFollow={doFollow} onCancel={list.length ? () => (setAdding(false), setInvite(null)) : undefined} />
          ) : current ? (
            <FileScreen key={keyOf(current)} f={current} demoWallet={demoWallet} onVerdict={report} onUnfollow={() => unfollow(current)} />
          ) : null}
        </main>
      </div>
    </div>
  );
}

// ── following a file ─────────────────────────────────────────────────────────

function FollowScreen({
  invite,
  onFollow,
  onCancel,
}: {
  invite: { company: string; fileNo: string } | null;
  onFollow: (f: { company: string; fileNo: string }) => void;
  onCancel?: () => void;
}) {
  const [company, setCompany] = useState(invite?.company ?? "");
  const [fileNo, setFileNo] = useState(invite?.fileNo ?? "");
  const [demo, setDemo] = useState(config.demo.fileNo);
  useEffect(() => void demoFile().then(setDemo), []);
  const [state, setState] = useState<{ kind: "idle" | "checking" } | { kind: "error"; msg: string; detail?: string } | { kind: "found"; name: string; verified: boolean }>({ kind: "idle" });

  const look = useCallback(async (slug: string) => {
    setState({ kind: "checking" });
    try {
      const c = await pinwire.follow(slug.trim().toLowerCase());
      setState({ kind: "found", name: c.slug, verified: c.verified });
      return c;
    } catch (e) {
      setState({ kind: "error", ...readError(e) });
      return null;
    }
  }, []);

  useEffect(() => {
    if (invite) look(invite.company);
  }, [invite, look]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = company.trim().toLowerCase();
    const file = fileNo.trim().toUpperCase();
    if (!slug || !file) return setState({ kind: "error", msg: "Enter the company name and your file number." });
    const c = await look(slug);
    if (c) onFollow({ company: slug, fileNo: file });
  };

  return (
    <div className="vf-follow">
      <p className="vf-label">{invite ? "From your closing paperwork" : "Follow a file"}</p>
      <h1>{invite ? `Follow file ${invite.fileNo}` : "Follow your closing file"}</h1>
      <p className="vf-lead">
        {invite
          ? "Your title company handed you this code at signing. Following the file lets you check every payment email against the instructions they pinned on Walrus and Arc."
          : "Use the company name and file number from your signed paperwork or the QR code your title company gave you. Never use one from an email."}
      </p>
      <form className="vf-form" onSubmit={submit}>
        <label>
          <span>Company on Pinwire</span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="brindlemoor" autoComplete="off" spellCheck={false} readOnly={!!invite} />
        </label>
        <label>
          <span>File number</span>
          <input value={fileNo} onChange={(e) => setFileNo(e.target.value)} placeholder="BT-2026-1182" autoComplete="off" spellCheck={false} readOnly={!!invite} />
        </label>
        {state.kind === "found" && (
          <div className={`vf-resolve ${state.verified ? "is-ok" : "is-bad"}`}>
            {state.verified ? <I.ShieldCheck /> : <I.ShieldAlert />}
            <span>
              <b>{state.name}</b> is registered on Arc{state.verified ? " and verified by the registry operator." : ", but not verified. Do not send money."}
            </span>
          </div>
        )}
        {state.kind === "error" && (
          <div className="vf-resolve is-bad">
            <I.CircleX />
            <span>
              {state.msg}
              {state.detail && <ErrDetail text={state.detail} />}
            </span>
          </div>
        )}
        <div className="vf-form__row">
          <button className="btn btn--primary" type="submit" disabled={state.kind === "checking"}>
            {state.kind === "checking" ? "Looking up the registry…" : "Follow this file"}
          </button>
          {onCancel && (
            <button className="btn btn--ghost" type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
        {!invite && (
          <p className="vf-hint">
            Trying the demo? Follow <code>{config.demo.company}</code> file <code>{demo}</code>.
          </p>
        )}
      </form>
    </div>
  );
}

// ── one followed file ────────────────────────────────────────────────────────

type Pay =
  | { kind: "idle" }
  | { kind: "paying"; via: "demo" | "wallet" }
  | { kind: "done"; hash: string; ms: number; how: string }
  | { kind: "error"; msg: string };

function FileScreen({
  f,
  demoWallet,
  onVerdict,
  onUnfollow,
}: {
  f: Followed;
  demoWallet: boolean;
  onVerdict: (k: string, v: Verdict) => void;
  onUnfollow: () => void;
}) {
  const [v, setV] = useState<VerifyResult | null>(null);
  const [email, setEmail] = useState("");
  const [checked, setChecked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ msg: string; detail?: string } | null>(null);
  const [ms, setMs] = useState<number | null>(null);
  const [pay, setPay] = useState<Pay>({ kind: "idle" });
  const [now, setNow] = useState(Date.now());
  const emailRef = useRef<string | null>(null);
  // Only the latest check may set the verdict: a slow first check that lands after an
  // email check would otherwise wipe the email's result off the screen.
  const seq = useRef(0);

  const run = useCallback(
    async (text: string | null, quiet = false) => {
      const mine = ++seq.current;
      if (!quiet) setBusy(true);
      setErr(null);
      const t0 = performance.now();
      try {
        const r = await pinwire.verify({ company: f.company, fileNo: f.fileNo, pastedEmail: text ?? undefined });
        if (mine !== seq.current) return;
        setV(r);
        setChecked(text);
        emailRef.current = text;
        if (!quiet) setMs(performance.now() - t0);
        onVerdict(keyOf(f), r.ok ? "safe" : "stop");
      } catch (e) {
        if (mine === seq.current) setErr(readError(e));
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    },
    [f, onVerdict],
  );

  // Initial check, then a quiet re-check every 20 s so a queued payee change shows up
  // while the page is open.
  useEffect(() => {
    run(null);
    const t = setInterval(() => run(emailRef.current, true), 20_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => (clearInterval(t), clearInterval(c));
  }, [run]);

  const sample = async (which: "real" | "fake") => {
    let text: string | null = null;
    try {
      if (MAINNET) throw new Error("the dev server's emails are for testnet");
      const r = await fetch("/api/demo/emails");
      if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) text = (await r.json())[which];
    } catch {
      /* static site */
    }
    const tpl: string = text ?? (await fetch(`/demo/${MAINNET ? "mainnet/" : ""}email-${which}.txt`).then((r) => (r.ok ? r.text() : "")));
    const t = tpl.replaceAll("{{FILE}}", f.fileNo); // the samples are templates for any demo invoice
    setEmail(t);
    run(t);
  };

  const doPay = async (via: "demo" | "wallet") => {
    if (!v?.ok || !v.payable) return;
    setPay({ kind: "paying", via });
    try {
      if (via === "demo") {
        const r = await fetch("/api/demo/pay", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fileNo: f.fileNo, pastedEmail: checked ?? undefined }),
        }).then((x) => x.json());
        if (r.error) throw new Error(r.error);
        if (r.refused) throw new Error((r.checks as Check[]).map((c) => c.detail).join(" "));
        setPay({ kind: "done", hash: r.hash, ms: r.settledMs, how: "Signed by you, relayed by the title company." });
      } else {
        const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<any> } }).ethereum;
        if (!eth) throw new Error("No browser wallet found. Install a wallet that supports Arc testnet.");
        const [account] = await eth.request({ method: "eth_requestAccounts" });
        const chainId = `0x${pinwire.arc.chain.id.toString(16)}`;
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] }).catch(() =>
          eth.request({
            method: "wallet_addEthereumChain",
            params: [{ chainId, chainName: pinwire.arc.chain.name, nativeCurrency: pinwire.arc.chain.nativeCurrency, rpcUrls: pinwire.arc.chain.rpcUrls.default.http, blockExplorerUrls: [pinwire.arc.chain.blockExplorers!.default.url] }],
          }),
        );
        const w = createWalletClient({ account, chain: pinwire.arc.chain, transport: custom(eth) });
        // One signature, bound to this file, this fingerprint and this payee, then one
        // transaction that carries it. If the pin moves in between, USDC rejects it.
        const signed = await pinwire.signPayment(v, w as never);
        const r = await pinwire.submitPayment(w as never, signed);
        setPay({ kind: "done", hash: r.hash, ms: r.settledMs, how: "Your signature names this file, document and payee only." });
      }
      run(checked);
    } catch (e) {
      setPay({ kind: "error", msg: (e as Error).message.split("\n")[0] });
    }
  };

  const verdict: Verdict = !v || busy ? "checking" : v.ok ? "safe" : "stop";
  const fails = v?.checks.filter((c) => c.status === "fail") ?? [];
  const warns = v?.checks.filter((c) => c.status === "warn") ?? [];
  const name = v?.identity?.name ?? f.company;
  const instr = v?.instructions;
  const pending = v?.pin?.pending.exists ? v.pin.pending : null;
  const remaining = v?.payable?.amount ?? null;

  const headline = useMemo(() => {
    if (!v) return "Reading Walrus and Arc…";
    if (v.ok) return checked ? "This email matches the instructions pinned on Arc." : "The pinned instructions check out on both chains.";
    const first = fails[0];
    if (first?.id === "email-address") return "This email's payment address is not the pinned one.";
    if (first?.id === "pending") return "The company's payee is being changed. Payments are frozen.";
    if (first?.id === "control") return "Someone is trying to take over the company's payment contract.";
    if (first?.id === "frozen") return "The title company froze this file. Nothing can be paid right now.";
    return first ? first.detail : "Verification failed.";
  }, [v, checked, fails]);

  return (
    <div className="vf-file-screen">
      <div className="vf-head">
        <div>
          <p className="vf-label">
            {f.fileNo} · followed {new Date(f.since).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
          </p>
          <h1>{name}</h1>
          <div className="vf-head__chips">
            {v?.company && (
              <span className={`vf-chip ${v.company.verified ? "is-ok" : "is-bad"}`}>
                {v.company.verified ? <I.ShieldCheck /> : <I.ShieldAlert />}
                {v.company.verified ? "Verified company" : "Not verified"}
              </span>
            )}
            {instr?.property && <span className="vf-chip">{instr.property}</span>}
            {instr && <span className="vf-chip">{usd(instr.amountDue)} USDC due</span>}
          </div>
        </div>
        <button className="vf-icon-btn" onClick={onUnfollow} title="Stop following this file" aria-label="Stop following this file">
          <I.Trash2 />
        </button>
      </div>

      <div className="vf-grid">
        <section className="vf-col">
          <div className={`vf-verdict is-${verdict}`} aria-live="polite">
            <span className="vf-verdict__icon">
              {verdict === "safe" ? <I.Check /> : verdict === "stop" ? <I.X /> : <I.LoaderCircle className="vf-spin" />}
            </span>
            <div>
              <b>{verdict === "safe" ? "Safe to pay" : verdict === "stop" ? "Stop. Do not pay." : "Checking"}</b>
              <span>{headline}</span>
            </div>
            {ms !== null && verdict !== "checking" && <span className="vf-verdict__ms">{(ms / 1000).toFixed(1)} s</span>}
          </div>
          {err && (
            <div className="vf-err">
              {err.msg}
              {err.detail && <ErrDetail text={err.detail} />}
            </div>
          )}

          <div className="vf-card">
            <label className="vf-card__head" htmlFor="email">
              <I.Mail /> Check a payment email
            </label>
            <textarea
              id="email"
              rows={7}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Paste the whole email, including any wallet address in it."
            />
            <div className="vf-card__row">
              <button className="btn btn--primary" disabled={busy || !email.trim()} onClick={() => run(email)}>
                {busy ? "Checking…" : "Check this email"}
              </button>
              {checked && (
                <button className="btn btn--ghost" onClick={() => (setEmail(""), run(null))}>
                  Clear
                </button>
              )}
              <span className="vf-sp" />
              <span className="vf-samples">
                Samples:
                <button onClick={() => sample("real")}>real email</button>
                <button onClick={() => sample("fake")}>forged email</button>
              </span>
            </div>
          </div>

          {v && (
            <div className="vf-card vf-card--flush">
              <div className="vf-card__head">
                <I.ShieldCheck /> {v.checks.length} checks
                <span className="vf-sp" />
                <span className="vf-count">
                  {v.checks.filter((c) => c.status === "pass").length} passed
                  {fails.length > 0 && <em className="is-stop"> · {fails.length} failed</em>}
                  {warns.length > 0 && <em className="is-warn"> · {warns.length} warning{warns.length > 1 ? "s" : ""}</em>}
                </span>
              </div>
              <ol className="vf-checks">
                {v.checks.map((c, i) => (
                  <li key={c.id + i} className={`is-${c.status}`}>
                    <span className="vf-checks__i">{c.status === "pass" ? <I.CircleCheck /> : c.status === "fail" ? <I.CircleX /> : <I.TriangleAlert />}</span>
                    <b>{c.label}</b>
                    <span>{c.detail}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <aside className="vf-col">
          {pending && <PendingCard to={pending.payTo} effectiveAt={Number(pending.effectiveAt) * 1000} now={now} />}

          {v?.payable && remaining !== null && (
            <div className="vf-card vf-pay">
              <p className="vf-label">Cash to close</p>
              <p className="vf-pay__amt">
                {remaining === 0n ? "Paid in full" : usd(usdc.format(remaining))}
                {remaining > 0n && <small> USDC</small>}
              </p>
              <p className="vf-pay__to">
                To escrow <code>{short(v.pin?.active.payTo)}</code> through PinnedPay <code>{short(v.payable.payContract)}</code>. The contract pays only the pinned
                address.
              </p>
              {remaining > 0n && (
                <div className="vf-pay__btns">
                  {!v.ok ? (
                    <button className="btn btn--primary" disabled>
                      <I.ShieldAlert /> Payment blocked
                    </button>
                  ) : (
                    <>
                      {demoWallet && (
                        <button className="btn btn--primary" disabled={pay.kind === "paying"} onClick={() => doPay("demo")}>
                          <I.Wallet /> {pay.kind === "paying" && pay.via === "demo" ? "Settling on Arc…" : "Pay from demo wallet"}
                        </button>
                      )}
                      <button className={`btn ${demoWallet ? "btn--ghost" : "btn--primary"}`} disabled={pay.kind === "paying"} onClick={() => doPay("wallet")}>
                        <I.Wallet /> {pay.kind === "paying" && pay.via === "wallet" ? "Sign in your wallet…" : "Sign and pay with your wallet"}
                      </button>
                    </>
                  )}
                </div>
              )}
              {v.ok && remaining > 0n && pay.kind !== "done" && <FundPanel v={v} demoWallet={demoWallet} onFunded={() => run(checked, true)} />}
              {pay.kind === "done" && (
                <div className="vf-paid">
                  <I.CircleCheck />
                  <span>
                    <b>Final on Arc in {(pay.ms / 1000).toFixed(2)} s.</b> {pay.how} A receipt follows on Walrus.{" "}
                    <a href={arcExplorerTx(config.arc, pay.hash)} target="_blank" rel="noreferrer">
                      View transaction <I.ExternalLink />
                    </a>
                  </span>
                </div>
              )}
              {pay.kind === "error" && <div className="vf-err">Payment refused: {pay.msg}</div>}
            </div>
          )}

          {instr && v && (
            <div className="vf-card">
              <div className="vf-card__head">
                <I.FileText /> Pinned instructions
                <span className="vf-sp" />
                <span className={`vf-stamp ${v.checks.find((c) => c.id === "fingerprint")?.status === "pass" ? "is-ok" : "is-bad"}`}>
                  {v.checks.find((c) => c.id === "fingerprint")?.status === "pass" ? "Matches Arc" : "Mismatch"}
                </span>
              </div>
              <dl className="vf-dl">
                <dt>File</dt>
                <dd>{instr.fileNo}</dd>
                {instr.payer && (
                  <>
                    <dt>Payer</dt>
                    <dd>{instr.payer}</dd>
                  </>
                )}
                <dt>Amount</dt>
                <dd>{usd(instr.amountDue)} USDC</dd>
                <dt>Pay to</dt>
                <dd>
                  <a href={arcExplorerAddress(config.arc, instr.payTo)} target="_blank" rel="noreferrer">
                    <code>{short(instr.payTo)}</code>
                  </a>
                </dd>
                {instr.validUntil && (
                  <>
                    <dt>Valid until</dt>
                    <dd>{instr.validUntil}</dd>
                  </>
                )}
                <dt>Fingerprint</dt>
                <dd>
                  <code>{short(v.current?.docHash)}</code>
                </dd>
                {v.current?.blobObjectId && v.pin?.active.blobId && (
                  <>
                    <dt>Walrus blob</dt>
                    <dd>
                      <a href={aggregatorUrl(pinwire.morse, v.pin.active.blobId)} target="_blank" rel="noreferrer">
                        <code>{short(v.pin.active.blobId)}</code> <I.ExternalLink />
                      </a>
                    </dd>
                  </>
                )}
              </dl>
            </div>
          )}

          {v && v.audit.timeline.length > 0 && (
            <div className="vf-card">
              <div className="vf-card__head">
                <I.History /> Both chains, one history
              </div>
              <ol className="vf-timeline">
                {[...v.audit.timeline].reverse().map((t, i) => (
                  <li key={i} className={`is-${t.tone}`}>
                    <span className={`vf-chain is-${t.source}`}>{t.source === "arc" ? "Arc" : "Walrus"}</span>
                    <span>
                      {t.text}
                      {t.at && <time>{t.at.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</time>}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {v && (v.audit.receipts.length > 0 || v.audit.unreceipted.length > 0) && (
            <div className="vf-card">
              <div className="vf-card__head">
                <I.FileText /> Receipts on Walrus
              </div>
              <ul className="vf-receipts">
                {v.audit.receipts.map((r) => (
                  <li key={r.revision} className={r.problem ? "is-bad" : "is-ok"}>
                    {r.problem ? <I.CircleX /> : <I.CircleCheck />}
                    <span>
                      {r.receipt ? `${usdc.format(BigInt(r.receipt.amount))} USDC from ${short(r.receipt.payer)}` : `Revision ${r.revision}`}
                      {r.problem ? `: ${r.problem}` : ", matches the payment Arc recorded"}
                      {r.receipt && (
                        <a href={arcExplorerTx(config.arc, r.receipt.txHash)} target="_blank" rel="noreferrer">
                          {" "}
                          tx <I.ExternalLink />
                        </a>
                      )}
                    </span>
                  </li>
                ))}
                {v.audit.unreceipted.map((e) => (
                  <li key={`u${e.index}`} className="is-wait">
                    <I.Clock />
                    <span>{usdc.format(e.amount)} USDC paid on Arc; its receipt is on the way to Walrus.</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function PendingCard({ to, effectiveAt, now }: { to: string; effectiveAt: number; now: number }) {
  const left = Math.max(0, Math.round((effectiveAt - now) / 1000));
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  return (
    <div className="vf-card vf-pending">
      <div className="vf-card__head">
        <I.Clock /> Payee change requested
      </div>
      <p className="vf-pending__t">
        {h > 0 ? `${h}:` : ""}
        {String(m).padStart(h > 0 ? 2 : 1, "0")}:{String(s).padStart(2, "0")}
      </p>
      <p>
        Someone holding the company's Arc key asked to pay <code>{short(to)}</code> instead. Payments are frozen until the cooldown ends. Call your title company on the number
        from your contract before paying.
      </p>
    </div>
  );
}

// The page theme lives on <html data-theme>, set before paint by /theme.js, which also handles the
// click (any [data-theme-toggle]). This button only mirrors the current theme for its icon and label.
function ThemeToggle() {
  const read = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const on = () => setTheme(read());
    window.addEventListener("pinwire:theme", on);
    return () => window.removeEventListener("pinwire:theme", on);
  }, []);
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button className="theme-toggle" type="button" data-theme-toggle aria-label={`Switch to ${next} theme`}>
      {theme === "dark" ? <I.Sun /> : <I.Moon />}
    </button>
  );
}

/** The raw error behind a plain sentence, for whoever wants it. */
function ErrDetail({ text }: { text: string }) {
  return (
    <details className="vf-errdetail">
      <summary>Details</summary>
      <code>{text}</code>
    </details>
  );
}
