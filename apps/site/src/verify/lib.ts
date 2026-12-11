import { Pinwire, type ArcNetwork, type SuiNetwork } from "pinwire-sdk";
import testnetDep from "../../../../deployments/arc-testnet.json";
import mainnetDep from "../../../../deployments/arc-mainnet.json";

// Network and registry come from the committed deployment files, so the hosted build and the
// local demo always read the same contracts. Testnet is the default; /verify/?net=mainnet reads
// the live deployment on Arc mainnet and Walrus mainnet, where the money is real.
export const MAINNET = typeof location !== "undefined" && new URLSearchParams(location.search).get("net") === "mainnet";
const dep = MAINNET ? mainnetDep : testnetDep;
export const config = {
  sui: (MAINNET ? "mainnet" : "testnet") as SuiNetwork,
  arc: (MAINNET ? "arc-mainnet" : "arc-testnet") as ArcNetwork,
  registry: dep.registry as `0x${string}`,
  demo: { company: dep.companySlug, fileNo: dep.fileNo, pool: ((dep as { demoFiles?: string[] }).demoFiles ?? []) as string[] },
};
/** The same page on the other network. */
export const otherNetworkHref = MAINNET ? "/verify/" : "/verify/?net=mainnet";

export const pinwire = new Pinwire({ sui: config.sui, arc: config.arc, registry: config.registry });

/**
 * The demo invoice to offer: the first one in the pool nobody has paid yet, so a judge never
 * lands on an invoice the previous judge settled. Without a pool, the deployment's own file.
 */
let demoPick: Promise<string> | null = null;
export const demoFile = () =>
  (demoPick ??= pinwire
    .firstOpen(config.demo.company, config.demo.pool)
    .then((f) => f ?? config.demo.fileNo)
    .catch(() => config.demo.fileNo));

// The files a buyer follows live on their own device. This list is the trust anchor:
// it is written only from a QR code or the buyer's own typing, never from an email.
export interface Followed {
  company: string;
  fileNo: string;
  since: string;
}
// Each network keeps its own list: the same file number can exist on both.
const KEY = MAINNET ? "pinwire.follows.mainnet.v1" : "pinwire.follows.v1";
export const follows = {
  all(): Followed[] {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "[]");
    } catch {
      return [];
    }
  },
  add(f: Omit<Followed, "since">): Followed[] {
    const list = follows.all().filter((x) => !(x.company === f.company && x.fileNo === f.fileNo));
    const next = [{ ...f, since: new Date().toISOString() }, ...list];
    localStorage.setItem(KEY, JSON.stringify(next));
    return next;
  },
  remove(f: Followed): Followed[] {
    const next = follows.all().filter((x) => !(x.company === f.company && x.fileNo === f.fileNo));
    localStorage.setItem(KEY, JSON.stringify(next));
    return next;
  },
};

export const short = (s?: string | null) => (!s ? "" : s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);
export const usd = (s: string) => Number(s).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The local demo wallet exists only on the dev server (it holds the buyer key). */
export async function demoWalletAvailable(): Promise<boolean> {
  try {
    const r = await fetch("/api/demo/balances");
    return r.ok && (r.headers.get("content-type") ?? "").includes("json");
  } catch {
    return false;
  }
}
