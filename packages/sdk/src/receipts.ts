// Receipts: every payment Arc records gets a receipt on Walrus, which Verify checks back
// against the Arc journal line it names (see reconcile() in evaluate.ts).
//
// The journal holds what happened but not the transaction hash, which a receipt should
// carry so anyone can open it in an explorer. locatePayment() finds it: it estimates the
// block from the journal timestamp and Arc's measured block rate, then searches log
// windows around the estimate, inside Arc's 10k-block getLogs cap, nearest first.
import { getAbiItem, keccak256, toBytes } from "viem";
import { PinnedPayAbi } from "./abi.js";
import type { ArcCtx, JournalEntry } from "./arc.js";
import type { ReceiptDoc } from "./evaluate.js";

/** Arc RPCs refuse eth_getLogs spans of 10,000 blocks or more. */
export const MAX_LOG_SPAN = 9_999n;

export interface PaymentTx {
  txHash: `0x${string}`;
  blockNumber: bigint;
  logIndex: number;
}

const paidEvent = getAbiItem({ abi: PinnedPayAbi, name: "Paid" });

/** Blocks per second over the last `sample` blocks: Arc's rate, measured rather than assumed. */
export async function blockRate(ctx: ArcCtx, sample = 20_000n) {
  const head = await ctx.public.getBlock();
  const past = await ctx.public.getBlock({ blockNumber: head.number - sample });
  const secs = Number(head.timestamp - past.timestamp) || 1;
  return { head, perSecond: Number(sample) / secs };
}

/**
 * Find the transaction behind a Paid journal line. `taken` holds "txHash:logIndex" keys
 * already used by other receipts, so identical payments in one block are told apart.
 */
export async function locatePayment(
  ctx: ArcCtx,
  payContract: `0x${string}`,
  fileNo: string,
  entry: JournalEntry,
  opts: { taken?: Set<string>; maxWindows?: number; rate?: Awaited<ReturnType<typeof blockRate>> } = {},
): Promise<PaymentTx | null> {
  if (entry.kind !== "paid") throw new Error(`journal line ${entry.index} is ${entry.kind}, not a payment`);
  const { head, perSecond } = opts.rate ?? (await blockRate(ctx));
  const secsAgo = Math.max(0, Number(head.timestamp) - Math.floor(entry.at.getTime() / 1000));
  const estimate = head.number - BigInt(Math.round(secsAgo * perSecond));
  const fileKey = keccak256(toBytes(fileNo));
  const half = MAX_LOG_SPAN / 2n;
  const maxWindows = opts.maxWindows ?? 12;

  // windows: the one centred on the estimate, then alternately older and newer
  for (let i = 0; i < maxWindows; i++) {
    const step = BigInt(Math.ceil(i / 2)) * (MAX_LOG_SPAN + 1n);
    const centre = i === 0 ? estimate : i % 2 ? estimate - step : estimate + step;
    let from = centre - half;
    let to = centre + half;
    if (to > head.number) to = head.number;
    if (from < 0n) from = 0n;
    if (from > to) continue;
    const logs = await ctx.public.getLogs({ address: payContract, event: paidEvent, args: { fileKey }, fromBlock: from, toBlock: to });
    for (const log of logs) {
      const a = log.args as { payer?: string; payTo?: string; amount?: bigint; docHash?: string; revision?: bigint };
      const key = `${log.transactionHash}:${log.logIndex}`;
      if (opts.taken?.has(key)) continue;
      const same =
        a.payer?.toLowerCase() === entry.actor.toLowerCase() &&
        a.payTo?.toLowerCase() === entry.payTo.toLowerCase() &&
        a.amount === entry.amount &&
        a.docHash?.toLowerCase() === entry.docHash.toLowerCase() &&
        Number(a.revision) === entry.revision;
      if (!same) continue;
      const block = await ctx.public.getBlock({ blockNumber: log.blockNumber! });
      if (Number(block.timestamp) !== Math.floor(entry.at.getTime() / 1000)) continue;
      return { txHash: log.transactionHash!, blockNumber: log.blockNumber!, logIndex: log.logIndex! };
    }
  }
  return null;
}

export function buildReceipt(
  a: { company: string; fileNo: string; chain: ReceiptDoc["chain"]; payContract: `0x${string}` },
  entry: JournalEntry,
  tx: PaymentTx,
): ReceiptDoc {
  return {
    schema: "pinwire/receipt@1",
    company: a.company,
    fileNo: a.fileNo,
    chain: a.chain,
    payContract: a.payContract,
    journalIndex: entry.index,
    payer: entry.actor,
    payTo: entry.payTo,
    amount: entry.amount.toString(),
    docHash: entry.docHash,
    revision: entry.revision,
    txHash: tx.txHash,
    logIndex: tx.logIndex,
    paidAt: entry.at.toISOString(),
  };
}
