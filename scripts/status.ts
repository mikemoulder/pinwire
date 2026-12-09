// Balances of every wallet on both chains.
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { createPublicClient, http, formatUnits } from "viem";
import { arcTestnet, arcMainnet, ARC_USDC, erc20Abi } from "@pinwire/sdk";
import { sui, evm, SUI_NET, ARC_NET } from "./env.js";

const WAL_TYPE: Record<string, string> = {
  testnet: "0x8270feb7375eee355e64fdb69c50abb6b5f9393a722883c1cf45f8e26048810a::wal::WAL",
  mainnet: "0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL",
};
const c = new SuiGrpcClient({ network: SUI_NET, baseUrl: `https://fullnode.${SUI_NET}.sui.io:443` });
for (const [n, kp] of Object.entries(sui)) {
  const a = kp.toSuiAddress();
  const s = await c.getBalance({ owner: a });
  let w = "0";
  try { w = (await c.getBalance({ owner: a, coinType: WAL_TYPE[SUI_NET] })).balance.balance; } catch {}
  console.log(`sui ${n.padEnd(8)} ${a}  SUI ${(Number(s.balance.balance) / 1e9).toFixed(3)}  WAL ${(Number(w) / 1e9).toFixed(3)}`);
}
const pc = createPublicClient({ chain: ARC_NET === "arc-mainnet" ? arcMainnet : arcTestnet, transport: http() });
for (const [n, acct] of Object.entries(evm)) {
  const b = (await pc.readContract({ address: ARC_USDC, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] })) as bigint;
  console.log(`arc ${n.padEnd(8)} ${acct.address}  USDC ${formatUnits(b, 6)}`);
}
