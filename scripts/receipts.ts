// Receipts watcher: every payment PinnedPay records on Arc gets a receipt on Walrus, which
// Pinwire Verify checks back against the Arc journal line it names.
//   npm run receipts              one pass over every file in the company's publication
//   npm run receipts -- --watch   keep going, a pass every few seconds
// Publishes with the owner's PublisherCap (the office machine holds it).
import { usdc } from "@pinwire/sdk";
import { pinwire, sui, loadDep } from "./env.js";

const d = loadDep();
const p = pinwire();
const session = p.publisher(sui.owner);
const watch = process.argv.includes("--watch");
const every = Number(process.env.RECEIPTS_EVERY_MS ?? 5000);

async function pass() {
  const issued = await p.issueReceipts(session, {
    company: d.companySlug!,
    publicationId: d.publicationId!,
    publisherCapId: d.ownerPublisherCapId!,
    onReceipt: (r, ms) =>
      console.log(`${new Date().toISOString()} receipt ${r.fileNo} line ${r.journalIndex}: ${usdc.format(BigInt(r.amount))} USDC, tx ${r.txHash} -> Walrus in ${ms} ms`),
  });
  return issued.length;
}

if (!watch) {
  const n = await pass();
  console.log(n ? `issued ${n} receipt${n > 1 ? "s" : ""}` : "every payment already has its receipt");
} else {
  console.log(`watching ${d.companySlug} every ${every} ms`);
  for (;;) {
    try {
      await pass();
    } catch (e) {
      console.error(`${new Date().toISOString()} pass failed: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, every));
  }
}
