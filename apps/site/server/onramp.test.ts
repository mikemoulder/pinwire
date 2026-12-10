// The on-ramp session route's refusals, run without a real Circle key.
// Run: node --import tsx --test server/onramp.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { onrampSession } from "./onramp.ts";

const BUYER = "0x4768de836114a63F6E7D3A69aaFe3FaeEE4f292a";
const req = (body: unknown, origin: string | null = "https://pinwire.pages.dev", method = "POST") =>
  new Request("https://pinwire.pages.dev/api/onramp/session", {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
const KEY = { CIRCLE_ONRAMP_API_KEY: "TEST_API_KEY:00000000:fake" };
const status = async (r: Promise<Response>) => {
  const x = await r;
  return [x.status, (await x.json()).error];
};

test("no key: the route says card top-ups are off", async () => {
  assert.deepEqual(await status(onrampSession(req({ destinationAddress: BUYER }), {})), [503, "not-configured"]);
});

test("another site cannot mint sessions on our key", async () => {
  assert.deepEqual(await status(onrampSession(req({ destinationAddress: BUYER }, "https://pinwire-pay.example"), KEY)), [403, "origin"]);
  assert.deepEqual(await status(onrampSession(req({ destinationAddress: BUYER }, null), KEY)), [403, "origin"]);
});

test("the destination must be one well-formed address", async () => {
  for (const d of [undefined, "", "0x1234", `${BUYER} `, [BUYER], "brindlemoor.eth"])
    assert.deepEqual(await status(onrampSession(req({ destinationAddress: d }), KEY)), [400, "destinationAddress"]);
});

test("only POST", async () => {
  assert.deepEqual(await status(onrampSession(req(null, "https://pinwire.pages.dev", "GET"), KEY)), [405, "method"]);
});

test("Circle refusing the key surfaces as a 502, not a crash", async () => {
  const real = globalThis.fetch;
  let called = "";
  globalThis.fetch = (async (url: string | URL | Request) => {
    called = String(url instanceof Request ? url.url : url);
    return new Response(JSON.stringify({ code: 401, message: "Invalid credentials." }), { status: 401, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await status(onrampSession(req({ destinationAddress: BUYER }), KEY)), [502, "circle"]);
    assert.match(called, /^https:\/\/api-test\.circle\.com\//); // sandbox unless told otherwise
  } finally {
    globalThis.fetch = real;
  }
});
