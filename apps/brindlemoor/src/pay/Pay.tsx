import { useEffect, useRef, useState } from "react";
import type { Check, VerifyResult } from "pinwire-sdk";
import { api, fillEmail, followUrl, loadConfig, pinwireFor, type Config } from "../shared/lib";
import * as I from "../shared/icons";

// Brindlemoor's "Pay an invoice" page: what a client sees when they pay. It reads like any
// company's payment page. Pinwire runs inside it through the SDK: every time the invoice is
// shown, and again right before paying, the payment details are checked against what the
// company registered (Walrus) and pinned (Arc). The client never sees a wallet or a chain.

const PHONE = "(512) 555-0143";
const OFFICER = "Dana Whitfield";

const dollars = (units: bigint) =>
  (Number(units) / 1e6).toLocaleString("en-US", { style: "currency", currency: "USD" });
const longDate = (iso?: string) =>
  iso ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "";
const lastName = (full?: string) => (full ?? "").trim().split(/\s+/).pop()?.toLowerCase() ?? "";

// The SDK's checks, grouped into the few promises a client cares about.
const PROMISES: { text: string; ids: string[] }[] = [
  { text: "This invoice is registered to Brindlemoor Title & Escrow", ids: ["company", "verified", "link", "control"] },
  { text: "Issued by an authorised member of our staff", ids: ["found", "author"] },
  { text: "The payment details have not changed since we issued them", ids: ["pinned", "fingerprint", "history"] },
  { text: "It pays our registered escrow account and nothing else", ids: ["payee"] },
  { text: "No change to the payment details is waiting to take effect", ids: ["pending", "frozen", "expiry"] },
];
const statusOf = (checks: Check[], ids: string[]) => {
  const mine = checks.filter((c) => ids.includes(c.id));
  if (mine.some((c) => c.status === "fail")) return "fail";
  return mine.length ? "pass" : "skip";
};

/** Why payment is paused, in the client's words. */
function pauseReason(v: VerifyResult): string {
  const failed = new Set(v.checks.filter((c) => c.status === "fail").map((c) => c.id));
  if (failed.has("pending")) return "Someone asked to change where this invoice is paid. Changes like this have a waiting period, and we confirm every one by phone.";
  if (failed.has("frozen")) return "We have put a hold on online payment for this invoice.";
  if (failed.has("author") || failed.has("fingerprint") || failed.has("payee"))
    return "The payment details for this invoice were changed without the sign-off we require.";
  if (failed.has("expiry")) return "This invoice has expired. We will send you an updated one.";
  return "We could not confirm this invoice's payment details.";
}

type Step =
  | { kind: "find"; error?: string; busy?: boolean }
  | { kind: "invoice" }
  | { kind: "paying"; stage: string }
  | { kind: "paid"; hash: string; url: string; amount: bigint; at: Date; via: "card" | "demo"; receiptMs?: number; receiptDone?: boolean };

export function Pay() {
  const params = new URLSearchParams(location.search);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [invoiceNo, setInvoiceNo] = useState(params.get("invoice") ?? "");
  const [name, setName] = useState(params.get("name") ?? "");
  const [v, setV] = useState<VerifyResult | null>(null);
  const [step, setStep] = useState<Step>({ kind: "find" });
  const [howOpen, setHowOpen] = useState(false);
  const [cardNote, setCardNote] = useState<string | null>(null);
  const [card, setCard] = useState<{ phase: "loading" | "widget" | "arriving" | "error"; msg?: string; since?: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadConfig().then((c) => {
      setCfg(c);
      if (params.get("invoice") && params.get("name")) void find(c, params.get("invoice")!, params.get("name")!);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function find(c: Config, no: string, who: string) {
    setStep({ kind: "find", busy: true });
    try {
      const r = await pinwireFor(c).verify({ company: c.company, fileNo: no.trim().toUpperCase() });
      if (!r.instructions) {
        // a lookup that never reached the records is not "no such invoice": say what failed
        const bad = r.checks.find((x) => x.status === "fail" && x.id !== "found");
        const reached = !bad || !/fetch|network|timeout|failed to|reach|load/i.test(bad.detail ?? "");
        console.warn("invoice lookup", r.checks.map((x) => `${x.id}:${x.status} ${x.detail ?? ""}`).join("\n"));
        if (!reached) {
          setStep({ kind: "find", error: "We couldn't reach our payment records just now. Please try again in a few seconds." });
          return;
        }
      }
      if (!r.instructions || lastName(r.instructions.payer) !== lastName(who)) {
        setStep({ kind: "find", error: "We couldn't find an invoice with that number and last name. Check the invoice we sent you, or call us." });
        return;
      }
      setV(r);
      setStep({ kind: "invoice" });
      history.replaceState(null, "", `?invoice=${encodeURIComponent(r.instructions.fileNo)}&name=${encodeURIComponent(who.trim())}`);
    } catch (e) {
      console.warn("invoice lookup failed", e);
      setStep({ kind: "find", error: "We couldn't reach our payment records just now. Please try again in a few seconds." });
    }
  }

  async function payWithDemoAccount(via: "card" | "demo" = "demo") {
    if (!cfg || !v?.instructions) return;
    setPayError(null);
    const fileNo = v.instructions.fileNo;
    try {
      // check again right before money moves: details can change between viewing and paying
      setStep({ kind: "paying", stage: "Confirming the payment details" });
      const fresh = await pinwireFor(cfg).verify({ company: cfg.company, fileNo });
      setV(fresh);
      if (!fresh.ok || !fresh.payable) {
        setStep({ kind: "invoice" });
        return;
      }
      setStep({ kind: "paying", stage: "Sending your payment" });
      const r = await api<{ hash: string; url: string; refused?: boolean }>("/api/demo/pay", { fileNo });
      if (r.refused) {
        setV(await pinwireFor(cfg).verify({ company: cfg.company, fileNo }));
        setStep({ kind: "invoice" });
        return;
      }
      setStep({ kind: "paid", hash: r.hash, url: r.url, amount: fresh.payable.amount, at: new Date(), via });
      top.current?.scrollIntoView();
    } catch (e) {
      const m = (e as Error).message;
      setPayError(
        /exceeds balance|insufficient|transfer amount/i.test(m)
          ? "The demo account doesn't have enough test money for this invoice. Top it up with: FUND_FROM=escrow npm run fund-arc -- 0 8"
          : `The payment did not go through, and no money moved. (${m})`,
      );
      setStep({ kind: "invoice" });
    }
  }

  // Card: Circle's checkout buys the balance as USDC on Arc into the client's own account. When
  // Circle reports the card payment, wait until the money is really there, then pay the invoice
  // through Pinwire like any other payment (verified again first).
  async function payByCard() {
    if (!cfg || !v?.instructions) return;
    if (!cfg.live) return setCardNote("Paying is switched off on this public copy of the demo: it needs the payment keys, which stay on our office machine. The demo video shows a full card payment. To pay test money yourself, use a crypto wallet below.");
    setCardNote(null);
    setCard({ phase: "loading" });
    try {
      const r = await api<{ off?: boolean; refused?: boolean; session: unknown; widgetBaseUrl: string; due: string; before: string }>("/api/pay/card-session", { fileNo: v.instructions.fileNo });
      if (r.off) {
        setCard(null);
        return setCardNote("Card payments use Circle's checkout. They are not switched on for this server yet; use the demo account below.");
      }
      if (r.refused) {
        setCard(null);
        return setV(await pinwireFor(cfg).verify({ company: cfg.company, fileNo: v.instructions.fileNo }));
      }
      const { createOnrampKit } = await import("@circle-fin/onramp-kit");
      setCard({ phase: "widget" });
      await new Promise((ok) => requestAnimationFrame(ok));
      createOnrampKit({ widgetBaseUrl: r.widgetBaseUrl }).mountIframe({
        session: r.session,
        container: cardRef.current!,
        title: "Pay by card",
        onDepositSubmitted: () => waitForCardMoney(Number(r.before) + Number(r.due)),
        onDepositNotCompleted: (e: { code?: string }) => setCard({ phase: "error", msg: `The card payment was not completed (${e.code ?? "cancelled"}). Nothing was charged to this invoice.` }),
        onInitializationError: (e: { code?: string }) => setCard({ phase: "error", msg: `The card checkout did not load (${e.code ?? "error"}).` }),
      } as never);
    } catch (e) {
      setCard({ phase: "error", msg: `The card checkout could not start. (${(e as Error).message.split("\n")[0]})` });
    }
  }

  async function waitForCardMoney(target: number) {
    const since = Date.now();
    setCard({ phase: "arriving", since });
    while (Date.now() - since < 15 * 60_000) {
      const b = await api<{ buyer: string }>("/api/demo/balances").catch(() => null);
      if (b && Number(b.buyer) >= target - 1e-6) {
        setCard(null);
        return payWithDemoAccount("card");
      }
      await new Promise((ok) => setTimeout(ok, 4000));
    }
    setCard({ phase: "error", msg: "Circle accepted the card payment, but the money has not reached the account yet. Nothing has been paid to the invoice; try again in a few minutes." });
  }

  // the receipt: the office saves one on Walrus for each payment; show when it lands
  useEffect(() => {
    if (step.kind !== "paid" || step.receiptDone || !cfg?.live) return;
    const t0 = performance.now();
    const id = setInterval(async () => {
      const r = await api<{ receipts: { txHash: string; ms: number }[] }>("/api/console/receipts").catch(() => null);
      const hit = r?.receipts.find((x) => x.txHash.toLowerCase() === step.hash.toLowerCase());
      if (hit) setStep({ ...step, receiptDone: true, receiptMs: hit.ms });
      else if (performance.now() - t0 > 90_000) clearInterval(id);
    }, 2000);
    return () => clearInterval(id);
  }, [step, cfg]);

  if (!cfg) return <div className="bm-boot">Loading…</div>;

  const instr = v?.instructions;
  const pin = v?.pin?.active;
  const amount = pin?.exists ? pin.amount : 0n;
  const paid = pin?.exists ? pin.paid : 0n;
  const balance = amount > paid ? amount - paid : 0n;
  const closed = !!pin?.closed;

  return (
    <div className="pay" ref={top}>
      <header className="pay-bar">
        <a className="bm-logo" href="/">
          <span className="mark" data-mark="ring" aria-hidden="true"></span>Brindlemoor
        </a>
        <span className="pay-bar__app">Pay an invoice</span>
        <span className="bm-sp" />
        <a className="pay-bar__help" href={`tel:${PHONE.replace(/\D/g, "")}`}>
          <I.Phone /> Questions? {PHONE}
        </a>
      </header>

      {step.kind === "find" && (
        <main className="pay-find">
          <h1>Pay an invoice</h1>
          <p className="pay-lead">Enter the invoice number from the invoice we gave you, and your last name.</p>
          <form
            className="bm-card pay-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (invoiceNo.trim() && name.trim()) void find(cfg, invoiceNo, name);
            }}
          >
            <label>
              Invoice number
              <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="BT-2026-0000" autoComplete="off" required />
            </label>
            <label>
              Last name
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="family-name" required />
            </label>
            {step.error && <p className="pay-err">{step.error}</p>}
            <button className="btn btn--primary" type="submit" disabled={step.busy}>
              {step.busy ? <><I.LoaderCircle className="bm-spin" /> Finding your invoice</> : "Find my invoice"}
            </button>
          </form>
          <p className="pay-demo">
            Demo invoice: <b>{cfg.fileNo}</b>, last name <b>Alvarez</b>.{" "}
            <button type="button" onClick={() => { setInvoiceNo(cfg.fileNo); setName("Alvarez"); void find(cfg, cfg.fileNo, "Alvarez"); }}>
              Open it
            </button>
          </p>
          <p className="pay-safe">
            <I.ShieldCheck /> We never change payment details by email. If an email says our details changed, call us before you pay.
          </p>
        </main>
      )}

      {v && instr && (step.kind === "invoice" || step.kind === "paying") && (
        <main className="pay-main">
          <div className="pay-doc" role="region" aria-label={`Invoice ${instr.fileNo}`}>
            <div className="pay-doc__head">
              <div>
                <span className="mark" data-mark="ring" aria-hidden="true"></span>
                <b>Brindlemoor Title &amp; Escrow</b>
                <span>2200 South Lamar Blvd, Austin, TX 78704</span>
              </div>
              <div className="pay-doc__no">
                <span>Invoice</span>
                <b>{instr.fileNo}</b>
              </div>
            </div>
            <dl className="pay-doc__meta">
              <div><dt>Billed to</dt><dd>{instr.payer}</dd></div>
              <div><dt>Property</dt><dd>{instr.property}</dd></div>
              <div><dt>Issued</dt><dd>{longDate(instr.issuedAt)}</dd></div>
              <div><dt>Due by</dt><dd>{longDate(instr.validUntil)}</dd></div>
            </dl>
            <table className="pay-doc__lines">
              <thead><tr><th>Description</th><th>Amount</th></tr></thead>
              <tbody>
                <tr>
                  <td>Cash to close<span>Held in escrow until the deed is recorded.</span></td>
                  <td>{dollars(amount)}</td>
                </tr>
              </tbody>
              <tfoot>
                {paid > 0n && <tr><td>Paid so far</td><td>−{dollars(paid)}</td></tr>}
                <tr className="pay-doc__due"><td>{closed ? "Paid in full" : "Balance due"}</td><td>{dollars(balance)}</td></tr>
              </tfoot>
            </table>
            <p className="pay-doc__foot">Demo amount in test money. Brindlemoor Title &amp; Escrow is a fictional company built to show Pinwire.</p>
          </div>

          <aside className="pay-side">
            <div className="bm-card pay-card">
              <span className="bm-label">{closed ? "Paid" : "Amount to pay"}</span>
              <b className="pay-card__amt">{dollars(closed ? paid : balance)}</b>

              {closed ? (
                <div className="pay-badge is-ok"><I.CircleCheck /><div><b>This invoice is paid in full.</b><span>Thank you. Your receipt is on file with us.</span></div></div>
              ) : v.ok ? (
                <div className="pay-badge is-ok">
                  <I.ShieldCheck />
                  <div>
                    <b>Payment details verified</b>
                    <span>Checked by Pinwire {v.timings ? `in ${(v.timings.totalMs / 1000).toFixed(1)} s` : ""} against the details we registered for this invoice.</span>
                    <button type="button" className="pay-link" onClick={() => setHowOpen(!howOpen)}>{howOpen ? "Hide" : "How we know"}</button>
                  </div>
                </div>
              ) : (
                <div className="pay-badge is-bad">
                  <I.ShieldAlert />
                  <div>
                    <b>Online payment is paused</b>
                    <span>{pauseReason(v)} Please call {OFFICER} on {PHONE} before you pay. Never pay to details sent by email.</span>
                    <button type="button" className="pay-link" onClick={() => setHowOpen(!howOpen)}>{howOpen ? "Hide" : "What we found"}</button>
                  </div>
                </div>
              )}

              {howOpen && (
                <ul className="pay-how">
                  {PROMISES.map((p) => {
                    const s = statusOf(v.checks, p.ids);
                    return (
                      <li key={p.text} className={`is-${s}`}>
                        {s === "fail" ? <I.CircleX /> : <I.CircleCheck />}
                        {p.text}
                      </li>
                    );
                  })}
                  <li className="pay-how__tech">
                    <a href={followUrl({ company: cfg.company, fileNo: instr.fileNo })} target="_blank" rel="noreferrer">
                      See every check on Pinwire <I.ExternalLink />
                    </a>
                  </li>
                </ul>
              )}

              {!closed && (
                <div className="pay-methods">
                  {step.kind === "paying" ? (
                    <div className="pay-progress"><I.LoaderCircle className="bm-spin" /> {step.stage}…</div>
                  ) : (
                    <>
                      <button className="btn btn--primary pay-btn" type="button" disabled={!v.ok || !!card} onClick={payByCard}>
                        <I.CreditCard /> Pay with card or Apple Pay
                      </button>
                      {cardNote && <p className="pay-note">{cardNote}</p>}
                      <button className="btn btn--secondary pay-btn" type="button" disabled={!v.ok || !cfg.live} onClick={() => payWithDemoAccount("demo")}>
                        <I.Wallet /> Pay with demo account
                      </button>
                      {!cfg.live && <p className="pay-note">The demo account needs keys that stay on our office machine, so it is off on this public copy. The checks above are live.</p>}
                      {payError && <p className="pay-err">{payError}</p>}
                      <a className="pay-alt" href={followUrl({ company: cfg.company, fileNo: instr.fileNo })} target="_blank" rel="noreferrer">
                        Pay from a crypto wallet instead
                      </a>
                    </>
                  )}
                </div>
              )}
              <p className="pay-fine"><I.Lock /> Payments go only to our registered escrow account, protected by Pinwire.</p>
            </div>
          </aside>

          <EmailCheck cfg={cfg} fileNo={instr.fileNo} />
        </main>
      )}

      {step.kind === "paid" && instr && (
        <main className="pay-find pay-done">
          <div className="pay-done__icon"><I.Check /></div>
          <h1>Payment received</h1>
          <p className="pay-lead">Thank you{instr.payer ? `, ${instr.payer.split(" ")[0]}` : ""}. We received {dollars(step.amount)} for invoice <span className="pay-nowrap">{instr.fileNo}</span>.</p>
          <dl className="bm-card pay-receipt">
            <div><dt>Amount</dt><dd>{dollars(step.amount)}</dd></div>
            <div><dt>Paid to</dt><dd>Brindlemoor Title &amp; Escrow, escrow account</dd></div>
            <div><dt>Paid with</dt><dd>{step.via === "card" ? "Card, through Circle" : "Demo account"}</dd></div>
            <div><dt>For</dt><dd>{instr.property}</dd></div>
            <div><dt>Date</dt><dd>{step.at.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" })}</dd></div>
            <div><dt>Confirmation</dt><dd className="pay-mono">{step.hash.slice(2, 10).toUpperCase()}</dd></div>
            <div>
              <dt>Receipt</dt>
              <dd>
                {step.receiptDone ? (
                  <span className="is-ok">Saved permanently{step.receiptMs ? ` in ${(step.receiptMs / 1000).toFixed(1)} s` : ""}</span>
                ) : cfg.live ? (
                  <span className="pay-wait"><I.LoaderCircle className="bm-spin" /> Saving a permanent copy</span>
                ) : (
                  "On file with us"
                )}
              </dd>
            </div>
          </dl>
          <div className="pay-done__row">
            <button className="btn btn--secondary" type="button" onClick={() => print()}><I.Printer /> Print receipt</button>
            <a className="pay-alt" href={step.url} target="_blank" rel="noreferrer">Payment record <I.ExternalLink /></a>
          </div>
        </main>
      )}

      {card && (
        <div className="pay-modal" role="dialog" aria-modal="true" aria-label="Pay by card">
          <div className="pay-modal__box">
            <div className="pay-modal__head">
              <b>Pay by card</b>
              <span>{v?.payable ? dollars(v.payable.amount) : ""} · Invoice {v?.instructions?.fileNo}</span>
              <button type="button" aria-label="Close" onClick={() => setCard(null)} disabled={card.phase === "arriving"}><I.X /></button>
            </div>
            {card.phase === "loading" && <div className="pay-modal__msg"><I.LoaderCircle className="bm-spin" /> Opening the secure checkout</div>}
            {card.phase === "arriving" && (
              <div className="pay-modal__msg">
                <I.LoaderCircle className="bm-spin" />
                <div><b>Card payment accepted</b><span>Waiting for the money to arrive, then we pay your invoice. This usually takes under a minute.</span></div>
              </div>
            )}
            {card.phase === "error" && <div className="pay-modal__msg is-bad"><I.CircleX /><span>{card.msg}</span></div>}
            <div ref={cardRef} className="pay-modal__widget" hidden={card.phase !== "widget"} />
            <p className="pay-modal__foot"><I.Lock /> Card details go to Circle, never to us. Circle turns the payment into digital dollars (USDC), and Pinwire makes sure they reach only our escrow account.</p>
          </div>
        </div>
      )}

      <footer className="pay-foot">
        © 2026 Brindlemoor Title &amp; Escrow · Payments protected by <a href={followUrl({ company: cfg.company, fileNo: instr?.fileNo ?? cfg.fileNo }).split("/verify")[0]}>Pinwire</a>
      </footer>
    </div>
  );
}

// "Got an email about this invoice?": the client pastes it and Pinwire compares it with the
// invoice's registered payment details.
function EmailCheck({ cfg, fileNo }: { cfg: Config; fileNo: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<VerifyResult | null>(null);
  const [samples, setSamples] = useState<{ real: string; fake: string } | null>(null);

  useEffect(() => {
    // the local server builds the samples from the live deployment; the hosted site serves the
    // copies `npm run seed -- emails` wrote for the current demo invoice
    const local = () => api<{ real: string; fake: string }>("/api/demo/emails");
    const hosted = async () => {
      const [real, fake] = await Promise.all(["real", "fake"].map((w) => fetch(`/demo/email-${w}.txt`).then((r) => (r.ok ? r.text() : Promise.reject()))));
      return { real, fake };
    };
    (cfg.live ? local() : hosted()).then((x) => setSamples({ real: fillEmail(x.real, fileNo), fake: fillEmail(x.fake, fileNo) })).catch(() => {});
  }, [cfg, fileNo]);

  async function check() {
    setBusy(true);
    setRes(null);
    try {
      setRes(await pinwireFor(cfg).verify({ company: cfg.company, fileNo, pastedEmail: text }));
    } finally {
      setBusy(false);
    }
  }

  const addr = res?.checks.find((c) => c.id === "email-address");
  const tone = res?.checks.find((c) => c.id === "email-tone");
  const verdict = !res ? null : addr?.status === "fail" ? "bad" : addr?.status === "pass" && res.ok ? "ok" : "none";

  return (
    <div className="bm-card pay-email" role="region" aria-label="Check an email">
      <h2><I.Mail /> Got an email about this invoice?</h2>
      <p className="bm-muted">Scammers send fake invoices and "our bank details changed" emails. Paste the email here and we will tell you if it matches this invoice.</p>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setRes(null); }} rows={5} placeholder="Paste the whole email" />
      <div className="pay-email__row">
        <button className="btn btn--secondary" type="button" disabled={!text.trim() || busy} onClick={check}>
          {busy ? <><I.LoaderCircle className="bm-spin" /> Checking</> : "Check this email"}
        </button>
        {samples && (
          <span className="pay-samples">
            Try: <button type="button" onClick={() => { setText(samples.real); setRes(null); }}>our email</button>
            <button type="button" onClick={() => { setText(samples.fake); setRes(null); }}>a fake one</button>
          </span>
        )}
      </div>
      {verdict === "bad" && (
        <div className="pay-badge is-bad">
          <I.ShieldAlert />
          <div>
            <b>This email did not come from us.</b>
            <span>The payment details in it do not match this invoice. Do not pay or reply. Call {OFFICER} on {PHONE}.</span>
            {tone?.status !== "pass" && tone?.detail && <span className="pay-sub">It also pushes you to hurry, a common scam tactic.</span>}
          </div>
        </div>
      )}
      {verdict === "ok" && (
        <div className="pay-badge is-ok">
          <I.CircleCheck />
          <div><b>This email matches your invoice.</b><span>Its payment details are the ones we registered. You can pay safely on this page.</span></div>
        </div>
      )}
      {verdict === "none" && (
        <div className="pay-badge is-wait">
          <I.Info />
          <div><b>No payment details in this email.</b><span>Pay only on this page, never to details sent by email.</span></div>
        </div>
      )}
    </div>
  );
}
