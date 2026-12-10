// Spread faucet USDC from the operator wallet to the title, buyer and staff-side wallets.
import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { ARC_USDC, erc20Abi, chainFor } from "@pinwire/sdk";
import { evm, ARC_NET } from "./env.js";

const chain = chainFor(ARC_NET);
const pc = createPublicClient({ chain, transport: http() });
const wc = createWalletClient({ chain, account: evm.operator, transport: http() });
const plan: [keyof typeof evm, string][] = [["title", process.argv[2] ?? "1"], ["buyer", process.argv[3] ?? "10"]];  // buyer pays DEMO_AMOUNT (7) plus gas
for (const [who, amt] of plan) {
  if (Number(amt) <= 0) continue;
  const h = await wc.writeContract({ address: ARC_USDC, abi: erc20Abi, functionName: "transfer", args: [evm[who].address, parseUnits(amt, 6)] });
  await pc.waitForTransactionReceipt({ hash: h });
  console.log(`sent ${amt} USDC → ${who} ${evm[who].address}  ${h}`);
}
