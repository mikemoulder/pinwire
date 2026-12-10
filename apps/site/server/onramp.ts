// The card on-ramp's one server step: mint a short-lived Circle Onramp Kit session for the
// buyer's own wallet. Shared by the Cloudflare Pages Function (production) and the Vite dev
// server. The Circle API key lives only here, in the host's secret store or the local .env.
//
// Rules, all fail-closed:
// - Without a key the route answers 503 "not-configured" and Verify says card top-ups are off.
// - The request must come from a page on our own host (Origin check), so other sites cannot
//   mint sessions on our key.
// - The destination must be a well-formed address; the session is pinned to it, and Verify only
//   ever sends the connected buyer wallet (funding never goes to the payee).
// - The widget is limited to USDC on Arc.
import { createOnrampServerKit } from "@circle-fin/onramp-kit/server";

export interface OnrampEnv {
  CIRCLE_ONRAMP_API_KEY?: string;
  /** "sandbox" (default) or "production" */
  ONRAMP_ENV?: string;
  /** bare hostname the widget iframe is embedded on, e.g. pinwire.pages.dev */
  ONRAMP_REFERRER?: string;
  /** the asset filter's chain id for Arc (Onramp Kit docs: "arc") */
  ONRAMP_ARC_CHAIN?: string;
  /** the chain Circle delivers to; it defaults to Ethereum when omitted */
  ONRAMP_DEST_CHAIN?: string;
}

const SANDBOX = { baseUrl: "https://api-test.circle.com", widgetBaseUrl: "https://onramp-sandbox.arc.io" };
const PRODUCTION = { baseUrl: "https://api.circle.com", widgetBaseUrl: "https://onramp.arc.io" };

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onrampSession(request: Request, env: OnrampEnv): Promise<Response> {
  if (request.method !== "POST") return reply(405, { error: "method" });
  if (!env.CIRCLE_ONRAMP_API_KEY) return reply(503, { error: "not-configured" });
  const host = new URL(request.url).host;
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== host) return reply(403, { error: "origin" });
  let body: { destinationAddress?: unknown; amount?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(400, { error: "body" });
  }
  const to = typeof body.destinationAddress === "string" ? body.destinationAddress : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) return reply(400, { error: "destinationAddress" });

  const net = env.ONRAMP_ENV === "production" ? PRODUCTION : SANDBOX;
  try {
    const kit = createOnrampServerKit({
      apiKey: env.CIRCLE_ONRAMP_API_KEY,
      ...net,
      referrerDomain: env.ONRAMP_REFERRER ?? new URL(request.url).hostname,
    });
    // destinationChain must be named: Circle defaults it to Ethereum, and the asset filter alone
    // only pre-selects the widget's token row
    const amount = typeof body.amount === "string" && /^\d{1,7}(\.\d{1,2})?$/.test(body.amount) ? body.amount : undefined;
    const session = await kit.createSession({
      appUserId: `buyer-${to.toLowerCase()}`,
      destinationAddress: to,
      destinationChain: env.ONRAMP_DEST_CHAIN ?? "Arc",
      ...(amount ? { amount, currency: "USD" } : {}),
      assets: { pairs: [{ token: "USDC", chain: env.ONRAMP_ARC_CHAIN ?? "arc" }] },
    } as Parameters<typeof kit.createSession>[0]);
    return reply(200, { session, widgetBaseUrl: net.widgetBaseUrl, sandbox: net === SANDBOX });
  } catch (e) {
    return reply(502, { error: "circle", detail: (e as Error).message.split("\n")[0] });
  }
}
