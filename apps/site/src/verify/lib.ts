import { Pinwire, type ArcNetwork, type SuiNetwork } from "@pinwire/sdk";
import dep from "../../../../deployments/arc-testnet.json";

// Network and registry come from the committed deployment file, so the hosted build
// and the local demo always read the same contracts.
export const config = {
  sui: "testnet" as SuiNetwork,
  arc: "arc-testnet" as ArcNetwork,
  registry: dep.registry as `0x${string}`,
  demo: { company: dep.companySlug, fileNo: dep.fileNo },
};

export const pinwire = new Pinwire({ sui: config.sui, arc: config.arc, registry: config.registry });

// The files a buyer follows live on their own device. This list is the trust anchor:
// it is written only from a QR code or the buyer's own typing, never from an email.
export interface Followed {
  company: string;
  fileNo: string;
  since: string;
}
const KEY = "pinwire.follows.v1";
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
