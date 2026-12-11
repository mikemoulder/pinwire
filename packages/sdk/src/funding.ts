// Getting a buyer's USDC onto Arc before they pay. Two routes, one rule.
//
//   Bridge: USDC the buyer already holds on another chain moves to Arc over Circle's CCTP. With
//           Circle's forwarder the buyer signs only on the source chain, never switches to Arc,
//           and needs no Arc gas.
//   Card:   Circle's Onramp Kit sells USDC for a card, Apple Pay or Google Pay and delivers it
//           on Arc.
//
// The rule: funding lands in the buyer's own wallet and nowhere else. It never goes to the
// payee directly, because then it would skip PinnedPay and every check Verify just ran. A
// scammer who cannot change the pin can still try "top up through this link to our account";
// planFunding() refuses any recipient that is not the buyer, and refuses the payee and the
// contract outright.
//
// This module is pure planning and balance reads (viem only). Executing a bridge needs Circle's
// App Kit, which the caller passes its own instance of, so the SDK stays light.
import { createPublicClient, erc20Abi, http, isAddress, getAddress, type PublicClient } from "viem";
import { usdc, usdcBalance, type ArcCtx, type ArcNetwork } from "./arc.js";

export interface SourceChain {
  /** Circle's chain name, as Bridge Kit and App Kit take it */
  chain: string;
  label: string;
  chainId: number;
  rpc: string;
  usdc: `0x${string}`;
  /** explorer transaction URL with {hash} */
  explorerTx: string;
  gasSymbol: string;
  /** lower is cheaper to burn from; Ethereum L1 last */
  cost: number;
}

/** Where buyers' USDC usually is. Values from Circle's Bridge Kit chain table (checked in tests). */
export const SOURCE_CHAINS: Record<ArcNetwork, SourceChain[]> = {
  "arc-testnet": [
    { chain: "Base_Sepolia", label: "Base Sepolia", chainId: 84532, rpc: "https://sepolia.base.org", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", explorerTx: "https://sepolia.basescan.org/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Arbitrum_Sepolia", label: "Arbitrum Sepolia", chainId: 421614, rpc: "https://sepolia-rollup.arbitrum.io/rpc", usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", explorerTx: "https://sepolia.arbiscan.io/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Optimism_Sepolia", label: "OP Sepolia", chainId: 11155420, rpc: "https://sepolia.optimism.io", usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7", explorerTx: "https://sepolia-optimistic.etherscan.io/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Unichain_Sepolia", label: "Unichain Sepolia", chainId: 1301, rpc: "https://sepolia.unichain.org", usdc: "0x31d0220469e10c4E71834a79b1f276d740d3768F", explorerTx: "https://unichain-sepolia.blockscout.com/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Polygon_Amoy_Testnet", label: "Polygon Amoy", chainId: 80002, rpc: "https://polygon-amoy-bor-rpc.publicnode.com", usdc: "0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582", explorerTx: "https://amoy.polygonscan.com/tx/{hash}", gasSymbol: "POL", cost: 2 },
    { chain: "Avalanche_Fuji", label: "Avalanche Fuji", chainId: 43113, rpc: "https://api.avax-test.network/ext/bc/C/rpc", usdc: "0x5425890298aed601595a70ab815c96711a31bc65", explorerTx: "https://subnets-test.avax.network/c-chain/tx/{hash}", gasSymbol: "AVAX", cost: 2 },
    { chain: "Ethereum_Sepolia", label: "Ethereum Sepolia", chainId: 11155111, rpc: "https://ethereum-sepolia-rpc.publicnode.com", usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", explorerTx: "https://sepolia.etherscan.io/tx/{hash}", gasSymbol: "ETH", cost: 3 },
  ],
  "arc-mainnet": [
    { chain: "Base", label: "Base", chainId: 8453, rpc: "https://mainnet.base.org", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", explorerTx: "https://basescan.org/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Arbitrum", label: "Arbitrum", chainId: 42161, rpc: "https://arb1.arbitrum.io/rpc", usdc: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", explorerTx: "https://arbiscan.io/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Optimism", label: "OP Mainnet", chainId: 10, rpc: "https://mainnet.optimism.io", usdc: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", explorerTx: "https://optimistic.etherscan.io/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Unichain", label: "Unichain", chainId: 130, rpc: "https://mainnet.unichain.org", usdc: "0x078D782b760474a361dDA0AF3839290b0EF57AD6", explorerTx: "https://unichain.blockscout.com/tx/{hash}", gasSymbol: "ETH", cost: 1 },
    { chain: "Polygon", label: "Polygon", chainId: 137, rpc: "https://polygon.publicnode.com", usdc: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", explorerTx: "https://polygonscan.com/tx/{hash}", gasSymbol: "POL", cost: 2 },
    { chain: "Avalanche", label: "Avalanche", chainId: 43114, rpc: "https://api.avax.network/ext/bc/C/rpc", usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", explorerTx: "https://subnets.avax.network/c-chain/tx/{hash}", gasSymbol: "AVAX", cost: 2 },
    { chain: "Ethereum", label: "Ethereum", chainId: 1, rpc: "https://ethereum-rpc.publicnode.com", usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", explorerTx: "https://etherscan.io/tx/{hash}", gasSymbol: "ETH", cost: 3 },
  ],
};

/** Circle's name for Arc itself, the bridge destination. */
export const ARC_BRIDGE_CHAIN: Record<ArcNetwork, string> = { "arc-testnet": "Arc_Testnet", "arc-mainnet": "Arc" };

export class FundingRefused extends Error {}

export interface FundingNeed {
  /** still owed on the file */
  due: bigint;
  /** what the buyer's wallet holds on Arc now */
  onArc: bigint;
  /** due minus onArc, never negative */
  shortfall: bigint;
  /** where funding must land: the buyer's own wallet */
  recipient: `0x${string}`;
}

/**
 * How much the buyer is short on Arc, and the only address funding may be sent to. Refuses a
 * recipient that is the file's payee or the PinnedPay contract: money for the closing reaches
 * the payee through pay() or not at all.
 */
export function planFunding(args: {
  due: bigint;
  onArc: bigint;
  buyer: string;
  payee: string;
  payContract: string;
}): FundingNeed {
  if (!isAddress(args.buyer)) throw new FundingRefused(`not an address: ${args.buyer}`);
  const buyer = getAddress(args.buyer);
  if (buyer === getAddress(args.payee)) throw new FundingRefused("Funding goes to your own wallet, never to the payee. Pay the payee through PinnedPay.");
  if (buyer === getAddress(args.payContract)) throw new FundingRefused("Funding goes to your own wallet, never to the PinnedPay contract.");
  if (args.due < 0n || args.onArc < 0n) throw new FundingRefused("negative amount");
  return { due: args.due, onArc: args.onArc, shortfall: args.due > args.onArc ? args.due - args.onArc : 0n, recipient: buyer };
}

export interface SourceBalance {
  source: SourceChain;
  usdc: bigint;
  /** native gas balance, 18 decimals */
  gas: bigint;
  error: string | null;
}

/** USDC and gas the address holds on every source chain, read in parallel; a dead RPC is reported, not thrown. */
export async function scanSources(network: ArcNetwork, address: `0x${string}`, opts: { timeoutMs?: number; clients?: (s: SourceChain) => PublicClient } = {}): Promise<SourceBalance[]> {
  const make = opts.clients ?? ((s: SourceChain) => createPublicClient({ transport: http(s.rpc, { timeout: opts.timeoutMs ?? 6000, retryCount: 1 }) }) as PublicClient);
  return Promise.all(
    SOURCE_CHAINS[network].map(async (source): Promise<SourceBalance> => {
      try {
        const c = make(source);
        const [u, g] = await Promise.all([
          c.readContract({ address: source.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] }) as Promise<bigint>,
          c.getBalance({ address }),
        ]);
        return { source, usdc: u, gas: g, error: null };
      } catch (e) {
        return { source, usdc: 0n, gas: 0n, error: (e as Error).message.split("\n")[0] };
      }
    }),
  );
}

export interface RouteOption {
  source: SourceChain;
  usdc: bigint;
  /** what to burn on the source so `shortfall` arrives after the forwarding fee */
  burn: bigint;
  usable: boolean;
  /** why not, in the buyer's words */
  reason: string | null;
}

/**
 * Every source chain ranked for this shortfall: usable ones first, cheapest chain first, then
 * the largest balance. `fee` is the bridge's total fee for the route in USDC base units (from
 * App Kit's estimate); it is added so the buyer receives the full shortfall.
 */
export function rankRoutes(shortfall: bigint, balances: SourceBalance[], fee: (s: SourceChain) => bigint = () => 0n): RouteOption[] {
  return balances
    .map((b): RouteOption => {
      const burn = shortfall + fee(b.source);
      const reason = b.error
        ? `could not read ${b.source.label}`
        : b.usdc === 0n
          ? `no USDC on ${b.source.label}`
          : b.usdc < burn
            ? `${usdc.format(b.usdc)} USDC on ${b.source.label}, ${usdc.format(burn)} needed`
            : b.gas === 0n
              ? `USDC on ${b.source.label}, but no ${b.source.gasSymbol} for gas there`
              : null;
      return { source: b.source, usdc: b.usdc, burn, usable: reason === null && shortfall > 0n, reason };
    })
    .sort((a, b) => Number(b.usable) - Number(a.usable) || a.source.cost - b.source.cost || (b.usdc > a.usdc ? 1 : b.usdc < a.usdc ? -1 : 0));
}

/**
 * The exact arguments for App Kit's `kit.bridge()`: burn on the source from the buyer's wallet,
 * mint on Arc to the buyer's wallet through Circle's forwarder. The recipient comes from the
 * plan, never from the caller, so a UI bug cannot point it anywhere else.
 */
export function bridgeRequest<A>(network: ArcNetwork, need: FundingNeed, route: RouteOption, adapter: A) {
  if (!route.usable) throw new FundingRefused(route.reason ?? "route not usable");
  return {
    from: { adapter, chain: route.source.chain },
    to: { recipientAddress: need.recipient, chain: ARC_BRIDGE_CHAIN[network], useForwarder: true as const },
    amount: usdc.format(route.burn),
    token: "USDC" as const,
  };
}

/** The slice of Circle's Bridge Kit / App Kit this module drives. */
export interface BridgeStepLike {
  name: string;
  state: string;
  txHash?: string;
  explorerUrl?: string;
  error?: unknown;
}
export interface BridgeOutcomeLike {
  state: string;
  steps?: BridgeStepLike[];
}
export interface BridgeKitLike {
  estimate(params: never): Promise<{ fees: { type: string; amount: string | null }[] }>;
  bridge(params: never): Promise<BridgeOutcomeLike>;
}

export interface FundingQuote {
  need: FundingNeed;
  balances: SourceBalance[];
  /** total bridge fee per source chain, USDC base units, for chains that hold USDC */
  fees: Record<string, bigint>;
  routes: RouteOption[];
  scanMs: number;
}

/**
 * Everything the buyer needs to choose a route: balances on every source chain, Circle's fee
 * for each chain that holds USDC (estimated in parallel), and the ranked routes.
 */
export async function quoteFunding<A>(kit: BridgeKitLike, adapter: A, network: ArcNetwork, need: FundingNeed, opts: { balances?: SourceBalance[] } = {}): Promise<FundingQuote> {
  const t0 = Date.now();
  const balances = opts.balances ?? (await scanSources(network, need.recipient));
  const scanMs = Date.now() - t0;
  const fees: Record<string, bigint> = {};
  if (need.shortfall > 0n)
    await Promise.all(
      balances
        .filter((b) => b.usdc > 0n)
        .map(async (b) => {
          try {
            const quote = async (amount: bigint) => {
              const e = await kit.estimate({
                from: { adapter, chain: b.source.chain },
                to: { recipientAddress: need.recipient, chain: ARC_BRIDGE_CHAIN[network], useForwarder: true },
                amount: usdc.format(amount),
              } as never);
              return e.fees.reduce((a, f) => a + (f.amount ? usdc.parse(f.amount) : 0n), 0n);
            };
            fees[b.source.chain] = await grossUpFee(need.shortfall, quote);
          } catch {
            /* no quote: the route is ranked without a fee and the bridge call will say why */
          }
        }),
    );
  return { need, balances, fees, routes: rankRoutes(need.shortfall, balances, (s: SourceChain) => fees[s.chain] ?? 0n), scanMs };
}

/**
 * The fee to add so that `shortfall` still arrives. Part of the fast-transfer fee is a share of
 * the amount burned, so a fee quoted on the shortfall is too small once it is added to the burn
 * (found live: Base Sepolia -> Arc landed 0.000008 USDC short). Quote again at the amount that
 * will actually be burned until the fee stops moving; it only grows, so this settles in two or
 * three quotes.
 */
export async function grossUpFee(shortfall: bigint, quote: (amount: bigint) => Promise<bigint>, maxQuotes = 5): Promise<bigint> {
  let fee = await quote(shortfall);
  for (let i = 1; i < maxQuotes; i++) {
    const next = await quote(shortfall + fee);
    if (next <= fee) return fee;
    fee = next;
  }
  return fee;
}

/** Bridge result steps in one shape, for logs and the UI. */
export function bridgeSteps(r: BridgeOutcomeLike) {
  const steps: BridgeStepLike[] = r.steps ?? [];
  return steps.map((s: BridgeStepLike) => ({ name: s.name, state: s.state, txHash: s.txHash ?? null, url: s.explorerUrl ?? null }));
}

/**
 * Watches the buyer's Arc balance until it covers `target`, for both routes: the bridge result
 * and the card widget's events are conveniences, the balance on Arc is the fact.
 */
export async function waitForArrival(
  ctx: ArcCtx,
  who: `0x${string}`,
  target: bigint,
  opts: { timeoutMs?: number; intervalMs?: number; onTick?: (balance: bigint, elapsedMs: number) => void; signal?: AbortSignal } = {},
): Promise<{ balance: bigint; elapsedMs: number }> {
  const t0 = Date.now();
  const timeout = opts.timeoutMs ?? 20 * 60_000;
  for (;;) {
    const balance = await usdcBalance(ctx, who);
    const elapsedMs = Date.now() - t0;
    opts.onTick?.(balance, elapsedMs);
    if (balance >= target) return { balance, elapsedMs };
    if (elapsedMs > timeout) throw new Error(`USDC did not arrive on Arc within ${Math.round(timeout / 60000)} min (balance ${usdc.format(balance)})`);
    if (opts.signal?.aborted) throw new Error("stopped");
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 2000));
  }
}

