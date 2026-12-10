// Spread faucet USDC from the operator wallet to the title and buyer wallets.
// FUND_FROM=escrow sends from the demo escrow instead, recycling past demo payments to the buyer.
import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { ARC_USDC, erc20Abi, chainFor } from "@pinwire/sdk";
import { evm, ARC_NET } from "./env.js";

const chain = chainFor(ARC_NET);
const pc = createPublicClient({ chain, transport: http() });
const from = (process.env.FUND_FROM ?? "operator") as keyof typeof evm;
if (!evm[from]) throw new Error(`FUND_FROM must be one of ${Object.keys(evm).join(", ")}`);
const wc = createWalletClient({ chain, account: evm[from], transport: http() });
const plan: [keyof typeof evm, string][] = [["title", process.argv[2] ?? "1"], ["buyer", process.argv[3] ?? "10"]];  // buyer pays DEMO_AMOUNT (7) plus gas
for (const [who, amt] of plan) {
  if (Number(amt) <= 0) continue;
  const h = await wc.writeContract({ address: ARC_USDC, abi: erc20Abi, functionName: "transfer", args: [evm[who].address, parseUnits(amt, 6)] });
  await pc.waitForTransactionReceipt({ hash: h });
  console.log(`sent ${amt} USDC ${from} → ${who} ${evm[who].address}  ${h}`);
}
