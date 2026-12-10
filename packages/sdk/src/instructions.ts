// The payment-instructions document, and the one canonical byte encoding that is both
// stored on Walrus and fingerprinted on Arc. Publisher and verifier must agree on bytes,
// so the verifier never re-encodes: it hashes exactly what it downloaded.

export interface Instructions {
  /** schema tag, bumped on breaking changes */
  schema: "pinwire/instructions@1";
  company: string;          // registry slug, e.g. "brindlemoor"
  fileNo: string;           // closing / invoice number
  property?: string;
  payer?: string;           // who is expected to pay, display only
  amountDue: string;        // decimal USDC string, e.g. "70000.00"
  currency: "USDC";
  chain: "arc-testnet" | "arc-mainnet";
  payContract: `0x${string}`; // the company's PinnedPay contract (where the payer sends)
  payTo: `0x${string}`;       // final recipient enforced by PinnedPay
  validUntil?: string;      // ISO date
  note?: string;
  issuedAt: string;         // ISO timestamp
}

/** Deterministic JSON: keys sorted at every level, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export function encodeInstructions(i: Instructions): Uint8Array {
  return new TextEncoder().encode(canonicalJson(i));
}

export function decodeInstructions(bytes: Uint8Array): Instructions {
  return JSON.parse(new TextDecoder().decode(bytes)) as Instructions;
}

/** sha256 → 0x-prefixed hex, works in Node 20+ and browsers (WebCrypto). */
export async function sha256Hex(bytes: Uint8Array): Promise<`0x${string}`> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return `0x${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ── reading a pasted email ───────────────────────────────────────────────────

export interface EmailFindings {
  addresses: `0x${string}`[];   // every EVM address mentioned
  fileNos: string[];            // things that look like file numbers
  amounts: string[];            // dollar amounts mentioned
  urgencyFlags: string[];       // classic pressure phrases
  bankDetails: boolean;         // mentions routing/account numbers (off-chain redirect attempt)
}

const URGENCY = [
  /updated (wire|payment|wiring) instructions/i,
  /new (bank|account|wallet|address)/i,
  /(urgent|immediately|asap|today only|right away)/i,
  /do not call/i,
  /(changed|change) (our|the) (bank|account|wallet|address)/i,
  /audit/i,
];

export function scanEmail(text: string): EmailFindings {
  const addresses = [...new Set((text.match(/0x[a-fA-F0-9]{40}/g) ?? []).map((a) => a as `0x${string}`))];
  const fileNos = [...new Set(text.match(/\b[A-Z]{2,5}-\d{4}-\d{2,6}\b/g) ?? [])];
  const amounts = [...new Set(text.match(/\$\s?[\d,]+(?:\.\d{2})?/g) ?? [])];
  const urgencyFlags = URGENCY.filter((r) => r.test(text)).map((r) => text.match(r)![0]);
  const bankDetails = /(routing|aba|iban|swift|account (number|no\.?|#))/i.test(text);
  return { addresses, fileNos, amounts, urgencyFlags, bankDetails };
}
