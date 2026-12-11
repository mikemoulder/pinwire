// A read-only relay to Arc's public RPC, served from the page's own origin. The browser SDK
// tries Arc directly first and comes here only when that fails (an extension or network that
// blocks the RPC host). Only read methods pass, so the relay can never send a transaction,
// and it holds no keys. Used by both Pages projects: functions/rpc/[net].ts.
const UPSTREAM: Record<string, string> = {
  "arc-testnet": "https://rpc.testnet.arc.io",
  "arc-mainnet": "https://rpc.mainnet.arc.io",
};
const READS = new Set([
  "eth_chainId", "eth_blockNumber", "eth_call", "eth_getLogs", "eth_getCode", "eth_getBalance",
  "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionByHash", "eth_getTransactionReceipt",
  "eth_getTransactionCount", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_feeHistory", "eth_estimateGas", "net_version",
]);
const MAX_BODY = 256 * 1024;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function relay(request: Request, net: string): Promise<Response> {
  const upstream = UPSTREAM[net];
  if (!upstream) return json({ error: "unknown network" }, 404);
  if (request.method !== "POST") return json({ error: "POST a JSON-RPC request" }, 405);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: "request too large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "not JSON" }, 400);
  }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 100) return json({ error: "1 to 100 calls per request" }, 400);
  for (const c of calls) {
    const m = (c as { method?: unknown })?.method;
    if (typeof m !== "string" || !READS.has(m)) return json({ error: `method not relayed: ${String(m)}` }, 403);
  }
  const r = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: text });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
