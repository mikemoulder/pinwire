// scanEmail(): what a pasted email is reduced to before it is compared with the pin.
// Run: npm test -w @pinwire/sdk
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanEmail } from "../src/index.js";

test("addresses on chains Pinwire never pays on are found", () => {
  const chains = (t: string) => scanEmail(t).otherChains.map((o) => o.chain);
  assert.deepEqual(chains("Send USDC on Solana to 7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV."), ["Solana"]);
  assert.deepEqual(chains("Send to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq please"), ["Bitcoin"]);
  assert.deepEqual(chains("USDT (TRC20): TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE"), ["Tron"]);
});

test("ordinary closing text is not mistaken for an address", () => {
  const genuine = [
    "Closing on 14 Elm Street (BT-2026-1185). Balance due $7.00.",
    "Fingerprint 0x89d16519fbafcc4f4285d49d6b083a542a0cb72426b63c411f3e39f217690a76",
    "Pay through 0xDb2B42D181EcB780DAd9847A150f315e67827c53 as agreed.",
    "Counterintelligenceandantiterrorismdepartmentsoftheworld are not involved.",
    "Reference ABCDEFGHJKLMNPQRSTUVWXYZabcdefghij (no digits).",
  ];
  for (const t of genuine) assert.deepEqual(scanEmail(t).otherChains, [], t);
});

test("EVM addresses are found in any letter case, once each", () => {
  const a = "0xDb2B42D181EcB780DAd9847A150f315e67827c53";
  assert.deepEqual(scanEmail(`${a} and ${a}`).addresses, [a]);
  assert.equal(scanEmail(a.toLowerCase()).addresses.length, 1);
});
