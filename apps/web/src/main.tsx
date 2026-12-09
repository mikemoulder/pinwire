import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Buyer } from "./Buyer";
import { Console } from "./Console";
import { loadConfig, following, type AppConfig } from "./lib";
import "./styles.css";

function useHashRoute() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function App() {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const hash = useHashRoute();

  useEffect(() => {
    loadConfig().then(setCfg).catch((e) => setErr(String(e)));
  }, []);

  // #/follow?c=acme-title&f=AT-2026-1182  (the QR code handed over at contract signing)
  useEffect(() => {
    if (!hash.startsWith("#/follow")) return;
    const q = new URLSearchParams(hash.split("?")[1] ?? "");
    const c = q.get("c"), f = q.get("f");
    if (c && f) following.set({ company: c, fileNo: f, since: new Date().toISOString() });
    location.hash = "#/";
  }, [hash]);

  if (err) return <div className="boot">Could not load config: {err}</div>;
  if (!cfg) return <div className="boot">Loading…</div>;

  const page = hash.startsWith("#/console") ? "console" : "buyer";
  return (
    <>
      <header className="top">
        <a className="brand" href="#/">
          <span className="pin" aria-hidden>
            <svg viewBox="0 0 24 24" width="22" height="22"><circle cx="12" cy="8" r="6" fill="var(--pin)" /><rect x="11" y="13" width="2" height="10" fill="var(--ink)" /></svg>
          </span>
          Pinwire
        </a>
        <nav>
          <a href="#/" className={page === "buyer" ? "on" : ""}>Verify &amp; Pay</a>
          {cfg.consoleEnabled && <a href="#/console" className={page === "console" ? "on" : ""}>Title Console</a>}
        </nav>
        <span className="net">
          <i /> {cfg.arcNetwork} · walrus {cfg.suiNetwork}
        </span>
      </header>
      {page === "console" ? <Console cfg={cfg} /> : <Buyer cfg={cfg} />}
      <footer className="foot">
        Payment instructions stored on Walrus via Morse · fingerprint enforced by Arc · two chains must agree before money moves
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
