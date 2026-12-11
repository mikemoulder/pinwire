// Arc side of Pinwire: registry lookups, pins, payments. USDC via its ERC-20 interface
// (6 decimals) at 0x3600…0000, which is the same balance as native gas.
import {
  createPublicClient,
  encodeAbiParameters,
  keccak256,
  toBytes,
  createWalletClient,
  defineChain,
  http,
  fallback,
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

// Multicall3 at its canonical address; its bytecode is deployed on both Arc networks (checked
// with eth_getCode). getFiles() batches the company view through it.
const multicall3 = { address: "0xcA11bde05977b3631167028862bE2a173976CA11" as const, blockCreated: 0 };

export const arcTestnet: Chain = defineChain({
  id: 5042002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
  blockExplorers: { default: { name: "ArcScan", url: "https://explorer.testnet.arc.io" } },
  contracts: { multicall3 },
  testnet: true,
});

export const arcMainnet: Chain = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } },
  blockExplorers: { default: { name: "ArcScan", url: "https://explorer.arc.io" } },
  contracts: { multicall3 },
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

/**
 * The read client. `fallbackUrls` are tried in order only when the primary endpoint fails
 * (a browser whose extension or network blocks the public RPC host, an outage); the primary
 * stays first, so a page that can reach Arc directly always does.
 */
export function arcContext(network: ArcNetwork, registry: `0x${string}`, rpcUrl?: string, fallbackUrls: string[] = []): ArcCtx {
  const chain = chainFor(network);
  // with a fallback, one quick try: a blocked host should cost a moment, not every retry
  const primary = fallbackUrls.length ? http(rpcUrl, { retryCount: 0, timeout: 5_000 }) : http(rpcUrl, { retryCount: 4, retryDelay: 250 });
  const transport = fallbackUrls.length ? fallback([primary, ...fallbackUrls.map((u) => http(u, { retryCount: 3, retryDelay: 250 }))]) : primary;
  return { network, chain, registry, public: createPublicClient({ chain, transport }) as PublicClient };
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

/** The custom error a contract reverted with, if the failure was a revert at all. */
export function revertName(e: unknown): string | undefined {
  let cur = e as { cause?: unknown; data?: { errorName?: string }; name?: string } | undefined;
  for (let i = 0; cur && i < 6; i++) {
    if (cur.data?.errorName) return cur.data.errorName;
    cur = cur.cause as typeof cur;
  }
  return undefined;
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
  } catch (e) {
    // only the registry's own answer means "not registered"; a dropped or refused RPC call must
    // not tell a client that a genuine company is unknown (found under load in the live eval)
    if (revertName(e) === "UnknownCompany") return null;
    throw e;
  }
}

// ── pins ─────────────────────────────────────────────────────────────────────

export interface PinState {
  active: {
    docHash: `0x${string}`;
    blobId: string;
    revision: bigint;
    payTo: `0x${string}`;
    amount: bigint;
    paid: bigint;
    pinnedAt: bigint;
    exists: boolean;
    frozen: boolean;
    closed: boolean;
  };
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

export interface PayContractInfo {
  admin: `0x${string}`;
  guardian: `0x${string}`;
  pendingAdmin: `0x${string}`;
  adminEffectiveAt: bigint;
  morsePublication: string;
  cooldown: bigint;
}

export async function payContractInfo(ctx: ArcCtx, payContract: `0x${string}`): Promise<PayContractInfo> {
  const read = (functionName: string) => ctx.public.readContract({ address: payContract, abi: PinnedPayAbi, functionName } as never);
  const [admin, guardian, pendingAdmin, adminEffectiveAt, morsePublication, cooldown] = await Promise.all(
    ["admin", "guardian", "pendingAdmin", "adminEffectiveAt", "morsePublication", "cooldown"].map(read),
  );
  return {
    admin: admin as `0x${string}`,
    guardian: guardian as `0x${string}`,
    pendingAdmin: pendingAdmin as `0x${string}`,
    adminEffectiveAt: adminEffectiveAt as bigint,
    morsePublication: morsePublication as string,
    cooldown: cooldown as bigint,
  };
}

// ── the file's on-chain journal ──────────────────────────────────────────────

/** Order matches `PinnedPay.Kind`. */
export const JOURNAL_KINDS = ["pinned", "change-queued", "change-cancelled", "change-promoted", "paid", "frozen", "unfrozen", "closed"] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

export interface JournalEntry {
  index: number;
  kind: JournalKind;
  at: Date;
  revision: number;
  actor: `0x${string}`;
  payTo: `0x${string}`;
  docHash: `0x${string}`;
  amount: bigint;
}

/** Every pin, payee change, freeze and payment for a file, oldest first, in one call. */
export async function getJournal(ctx: ArcCtx, payContract: `0x${string}`, fileNo: string): Promise<JournalEntry[]> {
  return decodeJournal(await ctx.public.readContract({ address: payContract, abi: PinnedPayAbi, functionName: "journal", args: [fileNo] }));
}

/**
 * Pin and journal for many files in one Multicall3 request. The company view reads every
 * file at once, and Arc's public RPC answers 30+ parallel reads with 429s. A file whose read
 * reverts comes back as null / [] rather than failing the whole batch.
 */
export async function getFiles(ctx: ArcCtx, payContract: `0x${string}`, fileNos: string[]): Promise<{ pin: PinState | null; journal: JournalEntry[] }[]> {
  if (!fileNos.length) return [];
  const res = await ctx.public.multicall({
    allowFailure: true,
    contracts: fileNos.flatMap((f) => [
      { address: payContract, abi: PinnedPayAbi, functionName: "getPin", args: [f] } as const,
      { address: payContract, abi: PinnedPayAbi, functionName: "journal", args: [f] } as const,
    ]),
  });
  return fileNos.map((_, i) => {
    const [p, j] = [res[2 * i], res[2 * i + 1]];
    const pin = p.status === "success" ? (() => { const [active, pending] = p.result as unknown as [PinState["active"], PinState["pending"]]; return { active, pending }; })() : null;
    return { pin, journal: j.status === "success" ? decodeJournal(j.result) : [] };
  });
}

function decodeJournal(r: unknown): JournalEntry[] {
  const raw = r as readonly {
    kind: number;
    at: bigint;
    revision: bigint;
    actor: `0x${string}`;
    payTo: `0x${string}`;
    docHash: `0x${string}`;
    amount: bigint;
  }[];
  return raw.map((e, index) => ({
    index,
    kind: JOURNAL_KINDS[e.kind] ?? ("pinned" as JournalKind),
    at: new Date(Number(e.at) * 1000),
    revision: Number(e.revision),
    actor: e.actor,
    payTo: e.payTo,
    docHash: e.docHash,
    amount: e.amount,
  }));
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

/** The guardian and admin controls, as one helper (each call waits for its receipt). */
export async function controlOnArc(
  ctx: ArcCtx,
  w: ArcWallet,
  payContract: `0x${string}`,
  action: "freeze" | "unfreeze" | "cancelPending" | "promote" | "cancelAdminTransfer" | "acceptAdmin",
  fileNo?: string,
) {
  const args = fileNo === undefined ? [] : [fileNo];
  const { request } = await ctx.public.simulateContract({ account: w.account, address: payContract, abi: PinnedPayAbi, functionName: action, args } as never);
  const hash = await w.writeContract(request as never);
  const receipt = await ctx.public.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${action} reverted: ${hash}`);
  return { hash, receipt };
}

export async function proposeAdminOnArc(ctx: ArcCtx, w: ArcWallet, payContract: `0x${string}`, to: `0x${string}`) {
  const { request } = await ctx.public.simulateContract({ account: w.account, address: payContract, abi: PinnedPayAbi, functionName: "proposeAdmin", args: [to] });
  const hash = await w.writeContract(request as never);
  const receipt = await ctx.public.waitForTransactionReceipt({ hash });
  return { hash, receipt };
}

// ── one-signature payments (EIP-3009) ────────────────────────────────────────

/** Circle's USDC is FiatToken v2: EIP-712 domain name "USDC", version "2". */
export const USDC_EIP712 = { name: "USDC", version: "2" } as const;

export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/**
 * The nonce the buyer signs. Mirrors PinnedPay.paymentNonce: it commits to the chain, the
 * contract, the file, the document fingerprint and the payee, so USDC itself refuses the
 * signature for anything other than the instructions the buyer verified.
 */
export function paymentNonce(chainId: number, payContract: `0x${string}`, fileNo: string, docHash: `0x${string}`, payTo: `0x${string}`, salt: `0x${string}`) {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "bytes32" }],
      [BigInt(chainId), payContract, keccak256(toBytes(fileNo)), docHash, payTo, salt],
    ),
  );
}

export interface SignedPayment {
  payContract: `0x${string}`;
  fileNo: string;
  docHash: `0x${string}`;
  payTo: `0x${string}`;
  amount: bigint;
  auth: { from: `0x${string}`; validAfter: bigint; validBefore: bigint; salt: `0x${string}`; v: number; r: `0x${string}`; s: `0x${string}` };
}

/** The buyer signs once, off chain. Nothing moves until someone submits it. */
export async function signPayment(
  ctx: ArcCtx,
  w: ArcWallet,
  a: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; payTo: `0x${string}`; amount: bigint; validForSeconds?: number },
): Promise<SignedPayment> {
  const salt = keccak256(toBytes(`${w.account.address}:${a.fileNo}:${Date.now()}:${Math.random()}`));
  const nonce = paymentNonce(ctx.chain.id, a.payContract, a.fileNo, a.docHash, a.payTo, salt);
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + (a.validForSeconds ?? 600));
  const signature = await w.signTypedData({
    account: w.account,
    domain: { ...USDC_EIP712, chainId: ctx.chain.id, verifyingContract: ARC_USDC },
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message: { from: w.account.address, to: a.payContract, value: a.amount, validAfter: 0n, validBefore, nonce },
  });
  const r = `0x${signature.slice(2, 66)}` as `0x${string}`;
  const s = `0x${signature.slice(66, 130)}` as `0x${string}`;
  let v = parseInt(signature.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { ...a, auth: { from: w.account.address, validAfter: 0n, validBefore, salt, v, r, s } };
}

/**
 * Thrown when a payment was broadcast but its confirmation could not be read. The money may
 * well have moved: callers must show "submitted, confirming" with the hash, and must never
 * offer to pay again on this error (a fresh signature would be a second payment).
 */
export class PaymentUnconfirmedError extends Error {
  constructor(readonly hash: `0x${string}`, cause: unknown) {
    super(`Payment ${hash} was sent but its confirmation could not be read yet. Check it before paying again.`);
    this.name = "PaymentUnconfirmedError";
    (this as { cause?: unknown }).cause = cause;
  }
}

/** Wait for a broadcast transaction, riding out refused or dropped RPC reads. */
async function confirm(ctx: ArcCtx, hash: `0x${string}`, attempts = 5) {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ctx.public.waitForTransactionReceipt({ hash, pollingInterval: 200, timeout: 60_000 });
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw new PaymentUnconfirmedError(hash, last);
}

/** Anyone submits the buyer's signature: the buyer, or the title company as a relayer. */
export async function submitSignedPayment(ctx: ArcCtx, relayer: ArcWallet, p: SignedPayment) {
  const { request } = await ctx.public.simulateContract({
    account: relayer.account,
    address: p.payContract,
    abi: PinnedPayAbi,
    functionName: "payWithAuthorization",
    args: [p.fileNo, p.docHash, p.payTo, p.amount, p.auth],
  });
  const t0 = performance.now();
  const hash = await relayer.writeContract(request as never);
  const receipt = await confirm(ctx, hash);
  const settledMs = Math.round(performance.now() - t0);
  if (receipt.status !== "success") throw new Error(`payWithAuthorization reverted: ${hash}`);
  return { hash, receipt, settledMs };
}

/** approve (if needed) + pay. Returns timings so the UI can show settlement speed. */
export async function payOnArc(
  ctx: ArcCtx,
  w: ArcWallet,
  a: { payContract: `0x${string}`; fileNo: string; docHash: `0x${string}`; payTo: `0x${string}`; amount: bigint },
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
    args: [a.fileNo, a.docHash, a.payTo, a.amount],
  });
  const t0 = performance.now();
  const hash = await w.writeContract(request as never);
  const receipt = await confirm(ctx, hash);
  const settledMs = Math.round(performance.now() - t0);
  if (receipt.status !== "success") throw new Error(`pay reverted: ${hash}`);
  return { hash, receipt, settledMs };
}
