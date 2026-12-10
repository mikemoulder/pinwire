// "Need USDC on Arc?": tops up the buyer's own wallet before they pay, from USDC they hold on
// another chain (Circle CCTP, minted on Arc by Circle's forwarder) or with a card (Circle Onramp
// Kit). Both end the same way: the Arc balance is watched until it covers what is owed.
//
// Funding only ever lands in the buyer's wallet. The SDK's planFunding refuses the payee and the
// contract, and the bridge recipient comes from that plan, never from this page.
import { useEffect, useRef, useState } from "react";
import {
  ARC_BRIDGE_CHAIN,
  bridgeRequest,
  planFunding,
  quoteFunding,
  usdc,
  usdcBalance,
  waitForArrival,
  type FundingNeed,
  type RouteOption,
  type SourceChain,
  type VerifyResult,
} from "@pinwire/sdk";
import { config, pinwire, short, usd } from "./lib";
import * as I from "./icons";

type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };
const eth = () => (window as unknown as { ethereum?: Eth }).ethereum;

type Who = { kind: "demo" | "wallet"; address: `0x${string}` };
interface Plan {
  need: FundingNeed;
  routes: (RouteOption & { fee: bigint | null })[];
  scanMs: number;
}
type Phase =
  | { k: "idle" }
  | { k: "bridging"; step: string; from: string }
  | { k: "card" }
  | { k: "arriving"; balance: bigint; from: string }
  | { k: "done"; ms: number; balance: bigint; from: string; links: { name: string; url: string }[] }
  | { k: "error"; msg: string };

// The kits are large; load them only when a buyer asks to fund.
const loadBridge = () => Promise.all([import("@circle-fin/bridge-kit"), import("@circle-fin/adapter-viem-v2")]);

const big = (x: string | number | bigint) => BigInt(x);

export function FundPanel({ v, demoWallet, onFunded }: { v: VerifyResult; demoWallet: boolean; onFunded: () => void }) {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<Who | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<"bridge" | "card">("bridge");
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [cardOff, setCardOff] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const kitRef = useRef<{ kit: any; adapter: any } | null>(null);
  const payable = v.payable!;

  // Plan for the chosen wallet: shortfall on Arc, every source chain, Circle's fee per route.
  const plan_ = async (w: Who) => {
    setLoading(true);
    setPhase({ k: "idle" });
    try {
      if (w.kind === "demo") {
        const r = await fetch("/api/demo/fund-plan").then((x) => x.json());
        if (r.error) throw new Error(r.error);
        const chains = new Map<string, SourceChain>(r.balances.map((b: { source: SourceChain }) => [b.source.chain, b.source]));
        setPlan({
          need: { due: big(r.need.due), onArc: big(r.need.onArc), shortfall: big(r.need.shortfall), recipient: r.need.recipient },
          routes: r.routes.map((x: any) => ({ ...x, source: chains.get(x.source)!, usdc: big(x.usdc), burn: big(x.burn), fee: r.fees[x.source] !== undefined ? big(r.fees[x.source]) : null })),
          scanMs: r.scanMs,
        });
      } else {
        const onArc = await usdcBalance(pinwire.arc, w.address);
        const need = planFunding({ due: payable.amount, onArc, buyer: w.address, payee: payable.payTo, payContract: payable.payContract });
        const [{ BridgeKit }, { createViemAdapterFromProvider }] = await loadBridge();
        const kit = new BridgeKit();
        const adapter = await createViemAdapterFromProvider({ provider: eth() as never });
        kitRef.current = { kit, adapter };
        const q = await quoteFunding(kit as never, adapter, config.arc, need);
        setPlan({ need, routes: q.routes.map((r) => ({ ...r, fee: q.fees[r.source.chain] ?? null })), scanMs: q.scanMs });
      }
    } catch (e) {
      setPhase({ k: "error", msg: (e as Error).message.split("\n")[0] });
    } finally {
      setLoading(false);
    }
  };

  const useDemo = () => {
    const w: Who = { kind: "demo", address: "0x0000000000000000000000000000000000000000" };
    setWho(w);
    plan_(w);
  };
  const connect = async () => {
    const e = eth();
    if (!e) return setPhase({ k: "error", msg: "No browser wallet found." });
    const [a] = await e.request({ method: "eth_requestAccounts" });
    const w: Who = { kind: "wallet", address: a };
    setWho(w);
    plan_(w);
  };

  const arrive = async (need: FundingNeed, from: string, t0: number, links: { name: string; url: string }[]) => {
    setPhase({ k: "arriving", balance: need.onArc, from });
    const r = await waitForArrival(pinwire.arc, need.recipient, need.due, { onTick: (b) => setPhase({ k: "arriving", balance: b, from }) });
    setPhase({ k: "done", ms: performance.now() - t0, balance: r.balance, from, links });
    onFunded();
  };

  const bridge = async (route: Plan["routes"][number]) => {
    if (!plan || !who) return;
    const t0 = performance.now();
    setPhase({ k: "bridging", step: "Signing on " + route.source.label, from: route.source.label });
    try {
      if (who.kind === "demo") {
        const r = await fetch("/api/demo/fund", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: route.source.chain }) }).then((x) => x.json());
        if (r.error || r.refused) throw new Error(r.error ?? r.reason);
        if (r.state !== "success") throw new Error(`bridge ${r.state}`);
        await arrive(plan.need, route.source.label, t0, r.steps.filter((s: any) => s.url).map((s: any) => ({ name: s.name, url: s.url })));
      } else {
        const { kit, adapter } = kitRef.current!;
        const e = eth()!;
        const hex = `0x${route.source.chainId.toString(16)}`;
        await e.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }).catch(() =>
          e.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: route.source.label, nativeCurrency: { name: route.source.gasSymbol, symbol: route.source.gasSymbol, decimals: 18 }, rpcUrls: [route.source.rpc] }] }),
        );
        const label: Record<string, string> = { approve: "Approving USDC", burn: "Burning on " + route.source.label, fetchAttestation: "Circle is attesting the burn", mint: "Minting on Arc" };
        for (const s of Object.keys(label)) kit.on(s, () => setPhase({ k: "bridging", step: label[s] + " done", from: route.source.label }));
        const r = await kit.bridge(bridgeRequest(config.arc, plan.need, route, adapter) as never);
        if (r.state !== "success") throw new Error(`bridge ${r.state}: ${(r.steps ?? []).find((s: any) => s.state === "error")?.name ?? ""}`);
        await arrive(plan.need, route.source.label, t0, (r.steps ?? []).filter((s: any) => s.explorerUrl).map((s: any) => ({ name: s.name, url: s.explorerUrl })));
      }
    } catch (e) {
      setPhase({ k: "error", msg: (e as Error).message.split("\n")[0] });
    }
  };

  const card = async () => {
    if (!plan) return;
    setMode("card");
    setCardOff(null);
    const t0 = performance.now();
    try {
      const res = await fetch("/api/onramp/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ destinationAddress: plan.need.recipient, amount: (Number((plan.need.shortfall + 9_999n) / 10_000n) / 100).toFixed(2) }) });
      const body = await res.json().catch(() => ({}));
      if (res.status === 503 || res.status === 404 || res.status === 405) return setCardOff("Card top-ups are not switched on for this deployment yet. They need the operator's Circle Onramp key; bridging from another chain works now.");
      if (!res.ok) throw new Error(`on-ramp session: ${body.error ?? res.status}`);
      const { createOnrampKit } = await import("@circle-fin/onramp-kit");
      const kit = createOnrampKit({ widgetBaseUrl: body.widgetBaseUrl });
      setPhase({ k: "card" });
      kit.mountIframe({
        session: body.session,
        container: cardRef.current!,
        title: "Buy USDC on Arc",
        onDepositSubmitted: () => arrive(plan.need, "card", t0, []),
        onDepositNotCompleted: (e: { code?: string }) => setPhase({ k: "error", msg: `Card purchase not completed (${e.code ?? "cancelled"}).` }),
        onInitializationError: (e: { code?: string }) => setPhase({ k: "error", msg: `The card widget did not load (${e.code ?? "error"}).` }),
      } as never);
    } catch (e) {
      setPhase({ k: "error", msg: (e as Error).message.split("\n")[0] });
    }
  };

  // Re-plan when the amount owed changes (a payment landed while the panel is open).
  useEffect(() => {
    if (who && phase.k === "idle") plan_(who);
  }, [payable.amount]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open)
    return (
      <button className="vf-fund__open" onClick={() => setOpen(true)}>
        <I.ArrowLeftRight /> Need USDC on Arc? Top up your wallet
      </button>
    );

  const need = plan?.need;
  const busy = phase.k === "bridging" || phase.k === "arriving" || loading;
  return (
    <div className="vf-fund">
      <div className="vf-fund__head">
        <b>Top up your wallet on Arc</b>
        <button className="vf-fund__x" aria-label="Close" onClick={() => setOpen(false)} disabled={busy}>
          <I.X />
        </button>
      </div>
      <p className="vf-fund__rule">
        <I.ShieldCheck /> Funds land in your own wallet only. They reach {short(payable.payTo)} through PinnedPay, after your checks, never directly.
      </p>

      {!who && (
        <div className="vf-pay__btns">
          {demoWallet && (
            <button className="btn btn--primary" onClick={useDemo}>
              <I.Wallet /> Use the demo wallet
            </button>
          )}
          <button className={`btn ${demoWallet ? "btn--ghost" : "btn--primary"}`} onClick={connect}>
            <I.Wallet /> Connect your wallet
          </button>
        </div>
      )}

      {loading && (
        <p className="vf-fund__note">
          <I.LoaderCircle className="vf-spin" /> Reading your USDC on Arc and seven other chains, and Circle's fee for each route…
        </p>
      )}

      {need && !loading && (
        <>
          <dl className="vf-fund__need">
            <div>
              <dt>Owed</dt>
              <dd>{usd(usdc.format(need.due))}</dd>
            </div>
            <div>
              <dt>On Arc</dt>
              <dd>{usd(usdc.format(phase.k === "arriving" || phase.k === "done" ? phase.balance : need.onArc))}</dd>
            </div>
            <div>
              <dt>Short</dt>
              <dd className={need.shortfall > 0n ? "is-short" : ""}>{usd(usdc.format(need.shortfall))}</dd>
            </div>
          </dl>
          <p className="vf-fund__note vf-mono">Wallet {short(need.recipient)}</p>

          {need.shortfall === 0n && phase.k !== "done" && (
            <p className="vf-fund__ok">
              <I.CircleCheck /> This wallet already covers the file. You can pay now.
            </p>
          )}

          {need.shortfall > 0n && phase.k !== "done" && (
            <>
              <div className="vf-fund__tabs" role="tablist">
                <button role="tab" aria-selected={mode === "bridge"} className={mode === "bridge" ? "is-on" : ""} onClick={() => setMode("bridge")} disabled={busy}>
                  <I.ArrowLeftRight /> From another chain
                </button>
                <button role="tab" aria-selected={mode === "card"} className={mode === "card" ? "is-on" : ""} onClick={card} disabled={busy}>
                  <I.CreditCard /> Card or Apple Pay
                </button>
              </div>

              {mode === "bridge" && (
                <>
                  <ul className="vf-routes">
                    {plan!.routes.map((r) => (
                      <li key={r.source.chain} className={r.usable ? "is-ok" : ""}>
                        <span className="vf-routes__c">{r.source.label}</span>
                        <span className="vf-routes__u">{usd(usdc.format(r.usdc))}</span>
                        <span className="vf-routes__why">{r.usable ? `fee ${r.fee !== null ? usdc.format(r.fee) : "?"} USDC` : r.reason}</span>
                        {r.usable && (
                          <button className="btn btn--primary" disabled={busy} onClick={() => bridge(r)}>
                            Move {usd(usdc.format(r.burn))}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {!plan!.routes.some((r) => r.usable) && (
                    <p className="vf-fund__note">
                      No chain holds enough USDC with gas to move it. Get USDC on any of these chains first, or buy it with a card. On testnet, Circle's faucet at faucet.circle.com
                      sends test USDC.
                    </p>
                  )}
                  <p className="vf-fund__note">
                    Circle's CCTP burns USDC on the source chain and mints it on {ARC_BRIDGE_CHAIN[config.arc].replace("_", " ")}. Circle's forwarder submits the mint, so you sign only on
                    the source chain and need no gas on Arc. Checked {plan!.routes.length} chains in {plan!.scanMs} ms.
                  </p>
                </>
              )}

              {mode === "card" && (
                <>
                  {cardOff && <p className="vf-fund__note">{cardOff}</p>}
                  <div ref={cardRef} className="vf-fund__widget" />
                  {!cardOff && (
                    <p className="vf-fund__note">
                      Circle Onramp Kit. The session is minted for {short(need.recipient)} only, so the USDC can only arrive in this wallet.
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}

      {phase.k === "bridging" && (
        <p className="vf-fund__note">
          <I.LoaderCircle className="vf-spin" /> {phase.step}…
        </p>
      )}
      {phase.k === "arriving" && (
        <p className="vf-fund__note">
          <I.LoaderCircle className="vf-spin" /> Waiting for USDC on Arc: {usd(usdc.format(phase.balance))} of {usd(usdc.format(need!.due))}.
        </p>
      )}
      {phase.k === "done" && (
        <div className="vf-paid">
          <I.CircleCheck />
          <span>
            <b>
              {usd(usdc.format(phase.balance))} USDC on Arc, {(phase.ms / 1000).toFixed(0)} s after you started.
            </b>{" "}
            {phase.from === "card" ? "Bought with a card." : `Moved from ${phase.from} over Circle CCTP.`} You can pay now.{" "}
            {phase.links.map((l) => (
              <a key={l.name} href={l.url} target="_blank" rel="noreferrer">
                {l.name} <I.ExternalLink />{" "}
              </a>
            ))}
          </span>
        </div>
      )}
      {phase.k === "error" && <div className="vf-err">Top-up stopped: {phase.msg}</div>}
    </div>
  );
}
