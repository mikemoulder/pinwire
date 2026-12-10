// Generates every test wallet Pinwire needs and writes them to .env (gitignored).
// Safe to re-run: existing keys are kept, only missing ones are created.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const ENV = new URL("../.env", import.meta.url).pathname;
const env: Record<string, string> = {};
if (existsSync(ENV)) {
  for (const line of readFileSync(ENV, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
}

const sui = (name: string) => {
  if (!env[name]) env[name] = new Ed25519Keypair().getSecretKey(); // suiprivkey1…
};
const evm = (name: string) => {
  if (!env[name]) env[name] = generatePrivateKey();
};

// Sui / Morse side
sui("SUI_OWNER_KEY");   // title company: owns the Morse publication (OwnerCap)
sui("SUI_STAFF_KEY");   // closing officer: holds a PublisherCap
// Arc side
evm("ARC_OPERATOR_KEY"); // deploys PinwireRegistry, sets "verified"
evm("ARC_TITLE_KEY");    // title company admin on its PinnedPay contract
evm("ARC_GUARDIAN_KEY"); // owner's cold key: freezes files, vetoes payee and admin changes
evm("ARC_BUYER_KEY");    // Maria
evm("ARC_ESCROW_KEY");   // title company's escrow account (the legitimate payTo)
evm("ARC_ATTACKER_KEY"); // the fraudster's address, for the demo

env.SUI_NETWORK ??= "testnet";
env.ARC_RPC_URL ??= "https://rpc.testnet.arc.io";
env.ARC_CHAIN_ID ??= "5042002";
env.ARC_USDC ??= "0x3600000000000000000000000000000000000000";
env.COOLDOWN_SECONDS ??= "60";

writeFileSync(ENV, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });

const suiAddr = (k: string) => Ed25519Keypair.fromSecretKey(env[k]).toSuiAddress();
const evmAddr = (k: string) => privateKeyToAccount(env[k] as `0x${string}`).address;

console.log("Sui (testnet)");
console.log("  owner   ", suiAddr("SUI_OWNER_KEY"), " ← fund with SUI: https://faucet.sui.io");
console.log("  staff   ", suiAddr("SUI_STAFF_KEY"));
console.log("Arc (testnet)");
console.log("  operator", evmAddr("ARC_OPERATOR_KEY"), " ← fund with USDC: https://faucet.circle.com (Arc Testnet)");
console.log("  title   ", evmAddr("ARC_TITLE_KEY"));
console.log("  guardian", evmAddr("ARC_GUARDIAN_KEY"));
console.log("  buyer   ", evmAddr("ARC_BUYER_KEY"));
console.log("  escrow  ", evmAddr("ARC_ESCROW_KEY"));
console.log("  attacker", evmAddr("ARC_ATTACKER_KEY"));
