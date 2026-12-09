// Shared script helpers: env, wallets, Pinwire instance.
import { config as loadEnv } from "dotenv";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { privateKeyToAccount } from "viem/accounts";
import { Pinwire, arcWallet, type ArcNetwork, type SuiNetwork } from "@pinwire/sdk";

export const ROOT = new URL("..", import.meta.url).pathname;
loadEnv({ path: `${ROOT}.env`, quiet: true });
export const env = process.env as Record<string, string>;
export const SUI_NET = (env.SUI_NETWORK ?? "testnet") as SuiNetwork;
export const ARC_NET = (env.ARC_NETWORK ?? "arc-testnet") as ArcNetwork;

export const sui = {
  owner: Ed25519Keypair.fromSecretKey(env.SUI_OWNER_KEY),
  staff: Ed25519Keypair.fromSecretKey(env.SUI_STAFF_KEY),
};
export const evm = {
  operator: privateKeyToAccount(env.ARC_OPERATOR_KEY as `0x${string}`),
  title: privateKeyToAccount(env.ARC_TITLE_KEY as `0x${string}`),
  buyer: privateKeyToAccount(env.ARC_BUYER_KEY as `0x${string}`),
  escrow: privateKeyToAccount(env.ARC_ESCROW_KEY as `0x${string}`),
  attacker: privateKeyToAccount(env.ARC_ATTACKER_KEY as `0x${string}`),
};

// deployment state lives in deployments/<network>.json (committed; contains no secrets)
const DEP = `${ROOT}deployments/${ARC_NET}.json`;
export type Deployment = Partial<{
  registry: `0x${string}`;
  payContract: `0x${string}`;
  companySlug: string;
  companyName: string;
  publicationId: string;
  morseSlug: string;
  ownerCapId: string;
  ownerPublisherCapId: string;
  staffPublisherCapId: string;
  fileNo: string;
}>;
export const loadDep = (): Deployment => (existsSync(DEP) ? JSON.parse(readFileSync(DEP, "utf8")) : {});
export const saveDep = (d: Deployment) => writeFileSync(DEP, JSON.stringify(d, null, 2) + "\n");

export function pinwire() {
  const d = loadDep();
  if (!d.registry) throw new Error("No registry deployed yet: run npm run deploy");
  return new Pinwire({ sui: SUI_NET, arc: ARC_NET, registry: d.registry });
}
export const wallet = (p: Pinwire, who: keyof typeof evm) => arcWallet(p.arc, evm[who]);

export const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
