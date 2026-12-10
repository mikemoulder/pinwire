import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { type Instructions } from "@pinwire/sdk";
import { followUrl, loadConfig, pinwireFor, short, type Config } from "../shared/lib";
import * as I from "../shared/icons";

// The page a closing officer prints or shows at contract signing. The QR code is the buyer's
// trust anchor: it opens Pinwire Verify on Pinwire's own domain with this company and file.
export function Closing() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [doc, setDoc] = useState<Instructions | null>(null);

  useEffect(() => {
    loadConfig().then(async (c) => {
      setCfg(c);
      const v = await pinwireFor(c).verify({ company: c.company, fileNo: c.fileNo });
      setDoc(v.instructions);
    });
  }, []);

  if (!cfg) return <div className="bm-boot">Loading your closing…</div>;
  const url = followUrl(cfg);

  return (
    <div className="bm-sheet">
      <header className="bm-sheet__bar">
        <a className="bm-logo" href="/">
          <span className="mark" data-mark="ring" aria-hidden="true"></span>Brindlemoor
        </a>
        <span className="bm-sp" />
        <button className="btn btn--secondary bm-noprint" onClick={() => print()}>Print this page</button>
      </header>

      <main className="bm-sheet__main">
        <p className="bm-label">Your closing · File {cfg.fileNo}</p>
        <h1>Follow your closing on Pinwire before you pay</h1>
        <p className="bm-lead">
          Scan this code now, while you are with us. From then on Pinwire Verify checks every email about your payment against the instructions we pinned on Walrus and Arc.
        </p>

        <div className="bm-follow">
          <div className="bm-follow__qr">
            <QRCodeSVG value={url} size={220} marginSize={0} fgColor="#111111" bgColor="#ffffff" />
          </div>
          <div className="bm-follow__how">
            <ol>
              <li><b>Scan the code</b> with your phone's camera. It opens Pinwire Verify with company <code>{cfg.company}</code> and file <code>{cfg.fileNo}</code>.</li>
              <li><b>Tap Follow this file.</b> Your phone keeps it; no account is needed.</li>
              <li><b>Paste any payment email</b> into Verify before you send money. Pay only on a green Safe to pay.</li>
            </ol>
            <p className="bm-muted">No camera? Open <code>{new URL(url).host}/verify</code> and type the company and file number above.</p>
          </div>
        </div>

        <div className="bm-sheet__grid">
          <div className="bm-card">
            <p className="bm-label">Pinned payment instructions</p>
            {doc ? (
              <dl className="bm-dl">
                <dt>Property</dt><dd>{doc.property}</dd>
                <dt>Buyer</dt><dd>{doc.payer}</dd>
                <dt>Cash to close</dt><dd>{doc.amountDue} USDC on Arc</dd>
                <dt>Paid through</dt><dd><code>PinnedPay {short(doc.payContract)}</code></dd>
                <dt>Final payee</dt><dd><code>escrow {short(doc.payTo)}</code></dd>
                <dt>Valid until</dt><dd>{doc.validUntil}</dd>
              </dl>
            ) : (
              <p className="bm-muted">Reading the instructions from Walrus…</p>
            )}
          </div>
          <div className="bm-card bm-promise">
            <I.ShieldCheck />
            <div>
              <b>We never change payment instructions by email.</b>
              <p>If an email says our account changed, it did not come from us. Paste it into Pinwire Verify and call your closing officer, Dana Whitfield, on the number in your contract.</p>
            </div>
          </div>
        </div>
      </main>
      <footer className="bm-sheet__foot">Brindlemoor Title &amp; Escrow is a fictional company built to demonstrate Pinwire. Testnet only.</footer>
    </div>
  );
}
