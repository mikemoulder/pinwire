// Funding plans: shortfall, the recipient rule, route ranking, the exact bridge request, and
// the source-chain table checked against Circle's own.
// Run: npm test -w @pinwire/sdk
import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeKit } from "@circle-fin/bridge-kit";
import {
  planFunding,
  rankRoutes,
  grossUpFee,
  bridgeRequest,
  scanSources,
  waitForArrival,
  FundingRefused,
  SOURCE_CHAINS,
  ARC_BRIDGE_CHAIN,
  usdc,
  type ArcCtx,
  type SourceBalance,
} from "../src/index.js";

const BUYER = "0x4768de836114a63F6E7D3A69aaFe3FaeEE4f292a";
const ESCROW = "0xDb2B42D181EcB780DAd9847A150f315e67827c53";
const PAY = "0x521ebcab0aeea97f5775f5a4ccd59baf957f9f83";
const src = (chain: string) => SOURCE_CHAINS["arc-testnet"].find((s) => s.chain === chain)!;
const bal = (chain: string, u: string, gas = 10n ** 15n, error: string | null = null): SourceBalance => ({ source: src(chain), usdc: usdc.parse(u), gas, error });

test("the shortfall is what is owed minus what is already on Arc", () => {
  const n = planFunding({ due: usdc.parse("7"), onArc: usdc.parse("0.99"), buyer: BUYER.toLowerCase(), payee: ESCROW, payContract: PAY });
  assert.equal(usdc.format(n.shortfall), "6.01");
  assert.equal(n.recipient, BUYER); // checksummed
  assert.equal(planFunding({ due: 5n, onArc: 9n, buyer: BUYER, payee: ESCROW, payContract: PAY }).shortfall, 0n);
});

test("funding is never sent to the payee or the contract", () => {
  assert.throws(() => planFunding({ due: 1n, onArc: 0n, buyer: ESCROW.toLowerCase(), payee: ESCROW, payContract: PAY }), FundingRefused);
  assert.throws(() => planFunding({ due: 1n, onArc: 0n, buyer: PAY, payee: ESCROW, payContract: PAY }), FundingRefused);
  assert.throws(() => planFunding({ due: 1n, onArc: 0n, buyer: "not-an-address", payee: ESCROW, payContract: PAY }), FundingRefused);
});

test("routes rank usable first, cheap chains before Ethereum, and say why the rest cannot be used", () => {
  const routes = rankRoutes(usdc.parse("6"), [
    bal("Ethereum_Sepolia", "50"),
    bal("Base_Sepolia", "20"),
    bal("Arbitrum_Sepolia", "3"),
    bal("Optimism_Sepolia", "40", 0n),
    bal("Avalanche_Fuji", "0", 0n, "fetch failed"),
  ]);
  assert.deepEqual(
    routes.map((r) => [r.source.chain, r.usable]),
    // unusable ones by chain cost, then the biggest balance: the closest to working comes first
    [["Base_Sepolia", true], ["Ethereum_Sepolia", true], ["Optimism_Sepolia", false], ["Arbitrum_Sepolia", false], ["Avalanche_Fuji", false]],
  );
  assert.match(routes[2].reason!, /no ETH for gas/);
  assert.match(routes[3].reason!, /3 USDC on Arbitrum Sepolia, 6 needed/);
  assert.match(routes[4].reason!, /could not read/);
});

test("the bridge fee is added so the full shortfall arrives", () => {
  const [r] = rankRoutes(usdc.parse("6"), [bal("Base_Sepolia", "6.1")], () => usdc.parse("0.2"));
  assert.equal(usdc.format(r.burn), "6.2");
  assert.equal(r.usable, false); // 6.1 cannot cover 6 plus a 0.2 fee
});

test("nothing to fund means no usable route", () => {
  assert.equal(rankRoutes(0n, [bal("Base_Sepolia", "20")])[0].usable, false);
});

test("the bridge request mints to the buyer through the forwarder, whatever the caller wanted", () => {
  const need = planFunding({ due: usdc.parse("7"), onArc: usdc.parse("1"), buyer: BUYER, payee: ESCROW, payContract: PAY });
  const [route] = rankRoutes(need.shortfall, [bal("Base_Sepolia", "20")], () => 12_345n);
  const req = bridgeRequest("arc-testnet", need, route, { id: "adapter" });
  assert.deepEqual(req.to, { recipientAddress: BUYER, chain: "Arc_Testnet", useForwarder: true });
  assert.deepEqual(req.from, { adapter: { id: "adapter" }, chain: "Base_Sepolia" });
  assert.equal(req.amount, "6.012345");
  const [bad] = rankRoutes(need.shortfall, [bal("Base_Sepolia", "1")]);
  assert.throws(() => bridgeRequest("arc-testnet", need, bad, {}), FundingRefused);
});

test("the source-chain table matches Circle's Bridge Kit, and every chain can forward to Arc", async () => {
  const kit = (await new BridgeKit().getSupportedChains()) as { chain: string; chainId: number; usdcAddress: string; cctp?: { forwarderSupported?: { destination?: boolean } } }[];
  for (const net of ["arc-testnet", "arc-mainnet"] as const) {
    const arc = kit.find((c) => c.chain === ARC_BRIDGE_CHAIN[net]);
    assert.ok(arc?.cctp?.forwarderSupported?.destination, `${ARC_BRIDGE_CHAIN[net]} accepts forwarded mints`);
    for (const s of SOURCE_CHAINS[net]) {
      const k = kit.find((c) => c.chain === s.chain);
      assert.ok(k, `${s.chain} is a Bridge Kit chain`);
      assert.equal(k.chainId, s.chainId, s.chain);
      assert.equal(k.usdcAddress.toLowerCase(), s.usdc.toLowerCase(), `${s.chain} USDC`);
    }
  }
});

test("scanSources reports a dead RPC instead of failing the whole scan", async () => {
  const fake = (s: { chain: string }) =>
    ({
      readContract: async () => {
        if (s.chain === "Base_Sepolia") return usdc.parse("12");
        throw new Error("fetch failed\nstack");
      },
      getBalance: async () => 5n,
    }) as never;
  const out = await scanSources("arc-testnet", BUYER, { clients: fake });
  assert.equal(out.length, SOURCE_CHAINS["arc-testnet"].length);
  assert.equal(usdc.format(out.find((b) => b.source.chain === "Base_Sepolia")!.usdc), "12");
  assert.equal(out.find((b) => b.source.chain === "Ethereum_Sepolia")!.error, "fetch failed");
});

test("waitForArrival returns once the Arc balance covers the target", async () => {
  const seen = [0n, 0n, usdc.parse("3"), usdc.parse("7")];
  let i = 0;
  const ctx = { public: { readContract: async () => seen[Math.min(i++, seen.length - 1)] } } as unknown as ArcCtx;
  const ticks: bigint[] = [];
  const r = await waitForArrival(ctx, BUYER, usdc.parse("7"), { intervalMs: 1, onTick: (b) => ticks.push(b) });
  assert.equal(usdc.format(r.balance), "7");
  assert.equal(ticks.length, 4);
});

test("the fee is grossed up so a fee charged on the burn still leaves the shortfall", async () => {
  // Circle-like fee: 1.3 bps of the amount burned plus a fixed part, rounded up to base units
  const fee = async (amount: bigint) => (amount * 13n + 99_999n) / 100_000n + 120_000n;
  const shortfall = usdc.parse("4.737376");
  const naive = await fee(shortfall);
  assert.ok(shortfall + naive - (await fee(shortfall + naive)) < shortfall, "quoting on the shortfall lands short");
  const f = await grossUpFee(shortfall, fee);
  assert.ok(shortfall + f - (await fee(shortfall + f)) >= shortfall, "grossed-up burn delivers the whole shortfall");
});
