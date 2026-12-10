// Testnet only: swap SUI for WAL at Walrus's testnet exchange (what `walrus get-wal` does),
// and send the staff wallet a little SUI for gas plus a share of the WAL.
// Usage: npm run get-wal -- <swap SUI> <staff SUI> <staff WAL>
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { sui, SUI_NET } from "./env.js";

if (SUI_NET !== "testnet") throw new Error("get-wal is testnet only");
const EXCHANGE_PKG = "0x82593828ed3fcb8c6a235eac9abd0adbe9c5f9bbffa9b1e7a45cdd884481ef9f";
const EXCHANGE = "0xf4d164ea2def5fe07dc573992a029e010dba09b1a8dcbc44c5c2e79567f39073";
const swapSui = BigInt(Math.round(Number(process.argv[2] ?? "0.5") * 1e9));
const staffSui = BigInt(Math.round(Number(process.argv[3] ?? "0.2") * 1e9));
// Staff publishes closing revisions, so it pays Walrus storage too: give it a share of the WAL.
const staffWal = BigInt(Math.round(Number(process.argv[4] ?? "0.1") * 1e9));

const client = new SuiGrpcClient({ network: "testnet", baseUrl: "https://fullnode.testnet.sui.io:443" });
const me = sui.owner.toSuiAddress();
const tx = new Transaction();
const [toSwap, toStaff] = tx.splitCoins(tx.gas, [swapSui, staffSui]);
if (staffWal > swapSui) throw new Error("staff WAL share cannot exceed the SUI swapped");
const wal = tx.moveCall({ target: `${EXCHANGE_PKG}::wal_exchange::exchange_all_for_wal`, arguments: [tx.object(EXCHANGE), toSwap] });
if (staffWal > 0n) {
  const [walForStaff] = tx.splitCoins(wal, [staffWal]);
  tx.transferObjects([walForStaff], sui.staff.toSuiAddress());
}
tx.transferObjects([wal], me);
tx.transferObjects([toStaff], sui.staff.toSuiAddress());
const r: any = await client.signAndExecuteTransaction({ transaction: tx, signer: sui.owner, include: { effects: true } });
console.log("digest", r.Transaction?.digest ?? r.digest ?? JSON.stringify(r).slice(0, 300));
