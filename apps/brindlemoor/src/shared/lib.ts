import { Pinwire, type ArcNetwork, type SuiNetwork } from "pinwire-sdk";
import dep from "../../../../deployments/arc-testnet.json";

export interface Config {
  sui: SuiNetwork;
  arc: ArcNetwork;
  registry: `0x${string}`;
  company: string;
  fileNo: string;
  payContract: `0x${string}`;
  publicationId: string;
  roles?: Record<string, string>;
  /** demo invoices opened ahead of time; fileNo is the first one still unpaid */
  demoFiles?: string[];
  /** true only on the local dev server, where the API holds the keys */
  live: boolean;
}

/**
 * Dev: the API reports the current file. Built site: the committed deployment file. Either
 * way, when a demo pool exists the current file is the first pool invoice nobody has paid,
 * so a visitor never lands on an invoice the previous visitor already settled.
 */
export async function loadConfig(): Promise<Config> {
  const c = await baseConfig();
  if (!c.demoFiles?.length) return c;
  const open = await pinwireFor(c).firstOpen(c.company, c.demoFiles).catch(() => null);
  // unread (the chain did not answer): offer the pool's first invoice, not the last one opened
  return { ...c, fileNo: open ?? c.demoFiles[0] };
}

/** The sample emails are templates: {{FILE}} becomes the invoice the visitor is looking at. */
export const fillEmail = (t: string, fileNo: string) => t.replaceAll("{{FILE}}", fileNo);

async function baseConfig(): Promise<Config> {
  try {
    const r = await fetch("/api/config");
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) {
      const c = await r.json();
      return { sui: c.suiNetwork, arc: c.arcNetwork, registry: c.registry, company: c.company, fileNo: c.fileNo, payContract: c.payContract, publicationId: c.publicationId, roles: c.roles, demoFiles: c.demoFiles, live: true };
    }
  } catch {
    /* static build */
  }
  return {
    sui: "testnet",
    arc: "arc-testnet",
    registry: dep.registry as `0x${string}`,
    company: dep.companySlug,
    fileNo: dep.fileNo,
    payContract: dep.payContract as `0x${string}`,
    publicationId: dep.publicationId,
    roles: dep.escrow ? { escrow: dep.escrow } : undefined,
    demoFiles: (dep as { demoFiles?: string[] }).demoFiles,
    live: false,
  };
}

let pw: Pinwire | null = null;
// Arc first, directly; the same-origin read-only relay (functions/rpc) only when that fails
export const pinwireFor = (c: Config) => (pw ??= new Pinwire({ sui: c.sui, arc: c.arc, registry: c.registry, arcRpcFallbackUrls: [`/rpc/${c.arc}`] }));

/** Where buyers verify: Pinwire's own domain, never ours (a company site can be cloned). */
export const PINWIRE_URL: string = import.meta.env.VITE_PINWIRE_URL ?? (import.meta.env.DEV ? "http://127.0.0.1:5190" : "https://pinwire.pages.dev");
export const followUrl = (c: { company: string; fileNo: string }) => `${PINWIRE_URL}/verify/?company=${encodeURIComponent(c.company)}&file=${encodeURIComponent(c.fileNo)}`;

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: r.statusText }));
  if (!r.ok || j.error) throw new Error(j.error ?? r.statusText);
  return j as T;
}

export const short = (s?: string | null) => (!s ? "" : s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);
