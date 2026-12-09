import { Pinwire, type ArcNetwork, type SuiNetwork } from "@pinwire/sdk";

export interface AppConfig {
  suiNetwork: SuiNetwork;
  arcNetwork: ArcNetwork;
  registry: `0x${string}`;
  company: string;
  fileNo: string;
  payContract: `0x${string}`;
  publicationId: string;
  roles?: Record<string, string>;
  consoleEnabled: boolean;
}

/** Dev: served by the local API. Public build: baked in through VITE_* env vars. */
export async function loadConfig(): Promise<AppConfig> {
  try {
    const r = await fetch("/api/config");
    if (r.ok && r.headers.get("content-type")?.includes("json")) return await r.json();
  } catch {
    /* static build */
  }
  const e = import.meta.env;
  return {
    suiNetwork: (e.VITE_SUI_NETWORK ?? "testnet") as SuiNetwork,
    arcNetwork: (e.VITE_ARC_NETWORK ?? "arc-testnet") as ArcNetwork,
    registry: e.VITE_REGISTRY,
    company: e.VITE_COMPANY ?? "acme-title",
    fileNo: e.VITE_FILE_NO ?? "AT-2026-1182",
    payContract: e.VITE_PAY_CONTRACT,
    publicationId: e.VITE_PUBLICATION_ID,
    consoleEnabled: false,
  };
}

let instance: Pinwire | null = null;
export function pinwireFor(c: AppConfig) {
  return (instance ??= new Pinwire({ sui: c.suiNetwork, arc: c.arcNetwork, registry: c.registry }));
}

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

// The closing a buyer follows is stored on their own device: the trust anchor.
const KEY = "pinwire.following";
export interface Following {
  company: string;
  fileNo: string;
  since: string;
}
export const following = {
  get(): Following | null {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "null");
    } catch {
      return null;
    }
  },
  set(f: Following) {
    localStorage.setItem(KEY, JSON.stringify(f));
  },
  clear() {
    localStorage.removeItem(KEY);
  },
};

export const shortAddr = (s?: string) => (!s ? "" : s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);
