// Fund the buyer's wallet on Arc from USDC it holds on another chain, the way Verify does it in
// the browser: plan the shortfall, scan every source chain, estimate the fees, bridge over CCTP
// with Circle's forwarder minting on Arc, and watch the Arc balance until it covers the file.
//   npm run fund                          fund the demo file's shortfall from the best source
//   npm run fund -- --dry                 plan only: shortfall, balances, ranked routes, fees
//   npm run fund -- --file BT-2026-1183 --from Base_Sepolia
//   npm run fund -- --stage Base_Sepolia 3   move 3 USDC from Arc to the buyer on Base Sepolia
//                                            (sets up a source for a demo; Arc gas is USDC)
import { BridgeKit } from "@circle-fin/bridge-kit";
import { createViemAdapterFromPrivateKey } from "@circle-fin/adapter-viem-v2";
import { planFunding, rankRoutes, bridgeRequest, scanSources, waitForArrival, usdcBalance, usdc, ARC_BRIDGE_CHAIN, SOURCE_CHAINS, type SourceChain } from "@pinwire/sdk";
import { ARC_NET, env, evm, loadDep, pinwire } from "./env.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const dep = loadDep();
const p = pinwire();
const buyer = evm.buyer.address;
const kit = new BridgeKit();
const adapter = createViemAdapterFromPrivateKey({ privateKey: env.ARC_BUYER_KEY as `0x${string}` });
const stepLog = (r: { steps?: { name: string; state: string; txHash?: string; explorerUrl?: string }[] }) =>
  (r.steps ?? []).map((s) => `  ${s.name.padEnd(17)} ${s.state.padEnd(8)} ${s.explorerUrl ?? s.txHash ?? ""}`).join("\n");

if (args.includes("--stage")) {
  const chain = args[args.indexOf("--stage") + 1];
  const amount = args[args.indexOf("--stage") + 2] ?? "2";
  if (!SOURCE_CHAINS[ARC_NET].some((s) => s.chain === chain)) throw new Error(`unknown source chain ${chain}`);
  console.log(`staging ${amount} USDC: Arc -> ${chain}, buyer ${buyer} on both ends`);
  const t0 = performance.now();
  const r = await kit.bridge({ from: { adapter, chain: ARC_BRIDGE_CHAIN[ARC_NET] as never }, to: { recipientAddress: buyer, chain: chain as never, useForwarder: true }, amount });
  console.log(`${r.state} in ${((performance.now() - t0) / 1000).toFixed(1)} s\n${stepLog(r as never)}`);
  process.exit(r.state === "success" ? 0 : 1);
}

const fileNo = flag("file") ?? dep.fileNo!;
const v = await p.verify({ company: dep.companySlug!, fileNo });
if (!v.payable) throw new Error(`${fileNo} is not payable: ${v.checks.filter((c) => c.status === "fail").map((c) => c.id).join(", ") || "closed"}`);
const onArc = await usdcBalance(p.arc, buyer);
const need = planFunding({ due: v.payable.amount, onArc, buyer, payee: v.payable.payTo, payContract: v.payable.payContract });
console.log(`${fileNo}: ${usdc.format(need.due)} USDC due, buyer holds ${usdc.format(onArc)} on Arc, short ${usdc.format(need.shortfall)}`);
if (need.shortfall === 0n) {
  console.log("Nothing to fund: the wallet already covers the file.");
  process.exit(0);
}

const t0 = performance.now();
const balances = await scanSources(ARC_NET, buyer);
console.log(`scanned ${balances.length} chains in ${Math.round(performance.now() - t0)} ms`);

// Fees depend on the route; estimate for every chain that holds any USDC, in parallel.
const feeOf = new Map<string, bigint>();
await Promise.all(
  balances
    .filter((b) => b.usdc > 0n)
    .map(async (b) => {
      try {
        const e = await kit.estimate({ from: { adapter, chain: b.source.chain as never }, to: { recipientAddress: need.recipient, chain: ARC_BRIDGE_CHAIN[ARC_NET] as never, useForwarder: true }, amount: usdc.format(need.shortfall) });
        const total = e.fees.reduce((a, f) => a + (f.amount ? usdc.parse(f.amount) : 0n), 0n);
        feeOf.set(b.source.chain, total);
        console.log(`  fee ${b.source.label}: ${e.fees.map((f) => `${f.type} ${f.amount ?? "?"}`).join(", ")}`);
      } catch (err) {
        console.log(`  fee ${b.source.label}: estimate failed (${(err as Error).message.split("\n")[0]})`);
      }
    }),
);
const routes = rankRoutes(need.shortfall, balances, (s: SourceChain) => feeOf.get(s.chain) ?? 0n);
for (const r of routes) console.log(`  ${r.usable ? "OK  " : "--  "}${r.source.label.padEnd(17)} ${usdc.format(r.usdc).padStart(8)} USDC  ${r.reason ?? `burn ${usdc.format(r.burn)}`}`);

const wanted = flag("from");
const route = wanted ? routes.find((r) => r.source.chain === wanted) : routes[0];
if (!route?.usable) {
  console.log(`\nNo usable source${wanted ? ` on ${wanted}` : ""}. Put USDC and a little gas on one of these chains, or use the card on-ramp in Verify.`);
  process.exit(args.includes("--dry") ? 0 : 1);
}
if (args.includes("--dry")) process.exit(0);

console.log(`\nbridging ${usdc.format(route.burn)} USDC from ${route.source.label} to ${need.recipient} on Arc`);
const tb = performance.now();
const result = await kit.bridge(bridgeRequest(ARC_NET, need, route, adapter) as never);
console.log(`${result.state} in ${((performance.now() - tb) / 1000).toFixed(1)} s\n${stepLog(result as never)}`);
if (result.state !== "success") process.exit(1);

const arrived = await waitForArrival(p.arc, buyer, need.due, { timeoutMs: 20 * 60_000, onTick: (b, ms) => process.stdout.write(`\r  Arc balance ${usdc.format(b)} after ${(ms / 1000).toFixed(0)} s   `) });
console.log(`\nfunded: ${usdc.format(arrived.balance)} USDC on Arc, ${((performance.now() - tb) / 1000).toFixed(1)} s from first signature. ${fileNo} is payable from this wallet.`);
