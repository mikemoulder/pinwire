// Generates every wallet Pinwire needs and writes them to .env (gitignored).
// Safe to re-run: existing keys are kept, only missing ones are created.
//   npm run keygen                         testnet keys in .env
//   ENV_FILE=.env.mainnet npm run keygen   mainnet keys, plus a Solana key that funds Arc over CCTP
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const ENV_FILE = process.env.ENV_FILE ?? ".env";
if (!/^\.env(\.[a-z]+)?$/.test(ENV_FILE)) throw new Error("ENV_FILE must be .env or .env.<name>, which git ignores");
const ENV = new URL(`../${ENV_FILE}`, import.meta.url).pathname;
const MAINNET = ENV_FILE === ".env.mainnet";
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

if (MAINNET && !env.SOLANA_FUNDER_KEY) {
  // holds the USDC that is bridged to Arc; base58 64-byte secret, as Solana wallets export it
  const { Keypair } = await import("@solana/web3.js");
  const bs58 = (await import("bs58")).default;
  env.SOLANA_FUNDER_KEY = bs58.encode(Keypair.generate().secretKey);
}

env.SUI_NETWORK ??= MAINNET ? "mainnet" : "testnet";
env.ARC_NETWORK ??= MAINNET ? "arc-mainnet" : "arc-testnet";
env.ARC_RPC_URL ??= MAINNET ? "https://rpc.mainnet.arc.io" : "https://rpc.testnet.arc.io";
env.ARC_CHAIN_ID ??= MAINNET ? "5042" : "5042002";
env.ARC_USDC ??= "0x3600000000000000000000000000000000000000";
env.COOLDOWN_SECONDS ??= "60";
if (MAINNET) env.DEMO_AMOUNT ??= "0.10";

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
