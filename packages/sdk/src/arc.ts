// Arc side of Pinwire: registry lookups, pins, payments. USDC via its ERC-20 interface
// (6 decimals) at 0x3600…0000, which is the same balance as native gas.
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseUnits,
  formatUnits,
  type Account,
  type Chain,
  type PublicClient,
  type WalletClient,
  type Transport,
} from "viem";
import { PinnedPayAbi, PinwireRegistryAbi, erc20Abi } from "./abi.js";

export type ArcNetwork = "arc-testnet" | "arc-mainnet";

export const ARC_USDC = "0x3600000000000000000000000000000000000000" as const;

export const arcTestnet = defineChain({
  id: 5042002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
  blockExplorers: { default: { name: "ArcScan", url: "https://explorer.testnet.arc.io" } },
  testnet: true,
});

export const arcMainnet = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } },
  blockExplorers: { default: { name: "ArcScan", url: "https://explorer.arc.io" } },
});

export const chainFor = (n: ArcNetwork): Chain => (n === "arc-mainnet" ? arcMainnet : arcTestnet);

export const usdc = {
  parse: (s: string) => parseUnits(s.replace(/,/g, ""), 6),
  format: (v: bigint) => formatUnits(v, 6),
};

export function arcExplorerTx(n: ArcNetwork, hash: string) {
  return `${chainFor(n).blockExplorers!.default.url}/tx/${hash}`;
}
export function arcExplorerAddress(n: ArcNetwork, a: string) {
  return `${chainFor(n).blockExplorers!.default.url}/address/${a}`;
}

export interface ArcCtx {
  network: ArcNetwork;
  chain: Chain;
  public: PublicClient;
  registry: `0x${string}`;
}

export function arcContext(network: ArcNetwork, registry: `0x${string}`, rpcUrl?: string): ArcCtx {
  const chain = chainFor(network);
  return { network, chain, registry, public: createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient };
}

export type ArcWallet = WalletClient<Transport, Chain, Account>;

export function arcWallet(ctx: ArcCtx, account: Account, rpcUrl?: string): ArcWallet {
  return createWalletClient({ chain: ctx.chain, account, transport: http(rpcUrl) });
}

// ── registry ─────────────────────────────────────────────────────────────────

export interface Company {
  slug: string;
  admin: `0x${string}`;
  payContract: `0x${string}`;
  morsePublication: string;
  morseSlug: string;
  verified: boolean;
  registeredAt: bigint;
}

export async function getCompany(ctx: ArcCtx, slug: string): Promise<Company | null> {
  try {
    const c = (await ctx.public.readContract({
      address: ctx.registry,
      abi: PinwireRegistryAbi,
      functionName: "getCompany",
      args: [slug],
    })) as Omit<Company, "slug">;
    return { slug, ...c };
  } catch {
    return null; // UnknownCompany
  }
}

// ── pins ─────────────────────────────────────────────────────────────────────

export interface PinState {
  active: { docHash: `0x${string}`; blobId: string; revision: bigint; payTo: `0x${string}`; amount: bigint; paid: bigint; pinnedAt: bigint; exists: boolean };
  pending: { docHash: `0x${string}`; blobId: string; revision: bigint; payTo: `0x${string}`; amount: bigint; effectiveAt: bigint; exists: boolean };
}

export async function getPin(ctx: ArcCtx, payContract: `0x${string}`, fileNo: string): Promise<PinState> {
  const [active, pending] = (await ctx.public.readContract({
    address: payContract,
    abi: PinnedPayAbi,
    functionName: "getPin",
    args: [fileNo],
  })) as unknown as [PinState["active"], PinState["pending"]];
  return { active, pending };
}

export async function payContractInfo(ctx: ArcCtx, payContract: `0x${string}`) {
  const [admin, morsePublication, cooldown] = await Promise.all([
    ctx.public.readContract({ address: payContract, abi: PinnedPayAbi, functionName: "admin" }),
    ctx.public.readContract({ address: payContract, abi: PinnedPayAbi, functionName: "morsePublication" }),
    ctx.public.readContract({ address: payContract, abi: PinnedPayAbi, functionName: "cooldown" }),
  ]);
  return { admin: admin as `0x${string}`, morsePublication: morsePublication as string, cooldown: cooldown as bigint };
}

export async function pinOnArc(
  ctx: ArcCtx,
  w: ArcWallet,
  a: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; blobId: string; revision: number; payTo: `0x${string}`; amount: bigint },
) {
  const hash = await w.writeContract({
    address: a.payContract,
    abi: PinnedPayAbi,
    functionName: "pin",
    args: [a.fileNo, a.docHash, a.blobId, BigInt(a.revision), a.payTo, a.amount],
  });
  const receipt = await ctx.public.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`pin reverted: ${hash}`);
  return { hash, receipt };
}

export async function usdcBalance(ctx: ArcCtx, who: `0x${string}`) {
  return (await ctx.public.readContract({ address: ARC_USDC, abi: erc20Abi, functionName: "balanceOf", args: [who] })) as bigint;
}

/** approve (if needed) + pay. Returns timings so the UI can show settlement speed. */
export async function payOnArc(
  ctx: ArcCtx,
  w: ArcWallet,
  a: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; amount: bigint },
) {
  const owner = w.account.address;
  const allowance = (await ctx.public.readContract({
    address: ARC_USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, a.payContract],
  })) as bigint;
  if (allowance < a.amount) {
    const h = await w.writeContract({ address: ARC_USDC, abi: erc20Abi, functionName: "approve", args: [a.payContract, a.amount] });
    await ctx.public.waitForTransactionReceipt({ hash: h });
  }
  // simulate first so a mismatch surfaces as a readable revert, not a burned tx
  const { request } = await ctx.public.simulateContract({
    account: w.account,
    address: a.payContract,
    abi: PinnedPayAbi,
    functionName: "pay",
    args: [a.fileNo, a.docHash, a.amount],
  });
  const t0 = performance.now();
  const hash = await w.writeContract(request as never);
  const receipt = await ctx.public.waitForTransactionReceipt({ hash, pollingInterval: 200 });
  const settledMs = Math.round(performance.now() - t0);
  if (receipt.status !== "success") throw new Error(`pay reverted: ${hash}`);
  return { hash, receipt, settledMs };
}
