// Shared script helpers: env, wallets, Pinwire instance.
import { config as loadEnv } from "dotenv";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { privateKeyToAccount } from "viem/accounts";
import { Pinwire, arcWallet, type ArcNetwork, type SuiNetwork } from "pinwire-sdk";

// The repo root is the first ancestor whose package.json declares workspaces. Search from this
// module's file when it has a real file URL (tsx), else from cwd (Vite's SSR runner rewrites
// import.meta.url, which is why a fixed "../" pointed at the wrong place under the dev server).
function findRoot(): string {
  const starts = [process.cwd()];
  if (import.meta.url.startsWith("file:")) starts.unshift(dirname(fileURLToPath(import.meta.url)));
  for (let dir of starts) {
    for (;;) {
      const pkg = join(dir, "package.json");
      if (existsSync(pkg) && JSON.parse(readFileSync(pkg, "utf8")).workspaces) return dir + "/";
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  throw new Error("pinwire: repo root (package.json with workspaces) not found");
}
export const ROOT = findRoot();
// ENV_FILE=.env.mainnet runs any script against the mainnet keys and deployments/<network>.json
export const ENV_FILE = process.env.ENV_FILE ?? ".env";
if (!/^\.env(\.[a-z]+)?$/.test(ENV_FILE)) throw new Error("pinwire: ENV_FILE must be .env or .env.<name>");
loadEnv({ path: `${ROOT}${ENV_FILE}`, quiet: true });
for (const k of ["SUI_OWNER_KEY", "SUI_STAFF_KEY", "ARC_OPERATOR_KEY", "ARC_BUYER_KEY"]) {
  if (!process.env[k]) throw new Error(`pinwire: ${k} missing from ${ROOT}${ENV_FILE} (run npm run keygen)`);
}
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
  guardian: privateKeyToAccount(env.ARC_GUARDIAN_KEY as `0x${string}`),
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
  /** demo invoices opened ahead of time; pages hand each visitor the first one still unpaid */
  demoFiles: string[];
  /** public address the closings pay into, so static builds can label the payee */
  escrow: `0x${string}`;
  /** earlier PinnedPay deployments, newest last */
  retiredPayContracts: `0x${string}`[];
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
