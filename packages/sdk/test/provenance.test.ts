// readHistory() and publishProvenance() with a fake Sui indexer and a fake Morse reader: the
// cap that signed a revision decides, not the caps its author happens to hold today.
// Run: npm test -w @pinwire/sdk
import { test } from "node:test";
import assert from "node:assert/strict";
import { readHistory, publishProvenance, type MorseCtx } from "../src/index.js";

const PUB = "0x50ebc2dc79385a32ad0c68470c7f44b954ffeb303667b6ec3ab36bab331d7070";
const STAFF = "0x3bcd672735ac1515e7a8374f619be9f30188e791b6b4a2265be2423f1c00be81";
const OLD_CAP = "0xe050ece4246f0f73f2a137bcd6aff57cd96a563aaf6ff2d174e93b89d284bf79"; // revoked
const NEW_CAP = "0xe37a529fc8ea2f1522a151a2df7baf820df1d4467558c701b2f9c4822ac33bf3"; // reissued, active
const BLOB_OLD = "0x45f2994da5c3249fd957992629405cc979d6ec7d625739b3f8074f35501e8af9";
const BLOB_NEW = "0x0000000000000000000000000000000000000000000000000000000000000b02";

const PKG = "0x8270feb7375eee355e64fdb69c50abb6b5f9393a722883c1cf45f8e26048810a";
const obj = (address: string, type: string) => ({ object: { address, asMoveObject: { contents: { type: { repr: type } } } } });
/** The three transactions a Morse publish leaves on its blob: register, certify, publish. */
const blobTxs = (blob: string, cap: string, at: string) => ({
  nodes: [
    { digest: "reg", sender: { address: STAFF }, effects: { timestamp: at }, kind: { inputs: { nodes: [obj("0x99", "0x2::coin::Coin<0x1::wal::WAL>")] }, commands: { nodes: [{ function: { name: "register_blob", module: { name: "system" } } }] } } },
    { digest: "cert", sender: { address: STAFF }, effects: { timestamp: at }, kind: { inputs: { nodes: [obj(blob, "0x3::blob::Blob")] }, commands: { nodes: [{ function: { name: "certify_blob", module: { name: "system" } } }] } } },
    {
      digest: `pub-${blob.slice(-3)}`,
      sender: { address: STAFF },
      effects: { timestamp: at },
      kind: {
        inputs: { nodes: [{}, obj(cap, `${PKG}::publication::PublisherCap`), obj(blob, "0x3::blob::Blob")] },
        // the indexer returns non-MoveCall commands (here a SplitCoins) as empty objects
        commands: { nodes: [{}, { function: { name: "publish_collection_entry_direct", module: { name: "publication" } } }] },
      },
    },
  ],
});

function fakeCtx(): MorseCtx {
  return {
    network: "testnet",
    reader: {
      isPublisherCapRevoked: async (_p: unknown, cap: string) => cap === OLD_CAP,
      // the staff address holds both: the revoked cap and the one reissued after it
      listPublisherCapsOwnedBy: async () => ({ results: [{ id: OLD_CAP, publicationId: PUB }, { id: NEW_CAP, publicationId: PUB }] }),
    },
    blobs: { readBlobRef: async () => new TextEncoder().encode('{"payTo":"0xabc"}') },
  } as unknown as MorseCtx;
}

const entry = {
  publicHead: 1,
  revisions: [
    { id: 0, author: STAFF, blobRef: { kind: "blob", blobObjectId: BLOB_OLD } },
    { id: 1, author: STAFF, blobRef: { kind: "blob", blobObjectId: BLOB_NEW } },
  ],
} as never;

function withIndexer(handler: (query: string) => Response | Promise<Response>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => handler(JSON.parse(String(init?.body)).query)) as typeof fetch;
  return () => (globalThis.fetch = real);
}

test("publishProvenance picks the publish call and its PublisherCap, one request for all blobs", async () => {
  let requests = 0;
  const fake = (async (_u: unknown, init?: RequestInit) => {
    requests++;
    const q = JSON.parse(String(init?.body)).query as string;
    assert.match(q, /b0: transactions.*b1: transactions/s);
    return Response.json({ data: { b0: blobTxs(BLOB_OLD, OLD_CAP, "2026-12-10T19:37:38.634Z"), b1: blobTxs(BLOB_NEW, NEW_CAP, "2026-12-10T20:00:00Z") } });
  }) as typeof fetch;
  const m = await publishProvenance(fakeCtx(), [BLOB_OLD, BLOB_NEW], fake);
  assert.equal(requests, 1);
  assert.equal(m.get(BLOB_OLD)?.publisherCapId, OLD_CAP);
  assert.equal(m.get(BLOB_OLD)?.digest, "pub-af9");
  assert.equal(m.get(BLOB_OLD)?.publishedAt.toISOString(), "2026-12-10T19:37:38.634Z");
  assert.equal(m.get(BLOB_NEW)?.publisherCapId, NEW_CAP);
});

test("a revision signed with a revoked cap fails even though its author was issued a new one", async () => {
  const restore = withIndexer(() =>
    Response.json({ data: { b0: blobTxs(BLOB_OLD, OLD_CAP, "2026-12-10T19:37:38Z"), b1: blobTxs(BLOB_NEW, NEW_CAP, "2026-12-10T20:00:00Z") } }),
  );
  try {
    const [r0, r1] = await readHistory(fakeCtx(), PUB, entry);
    assert.deepEqual([r0.capSource, r0.publisherCapId, r0.authorCapRevoked], ["transaction", OLD_CAP, true]);
    assert.deepEqual([r1.capSource, r1.publisherCapId, r1.authorCapRevoked], ["transaction", NEW_CAP, false]);
    assert.equal(r1.isPublicHead, true);
  } finally {
    restore();
  }
});

test("if the indexer is down, an author with any revoked cap fails closed", async () => {
  const restore = withIndexer(() => new Response("unavailable", { status: 503 }));
  try {
    const revs = await readHistory(fakeCtx(), PUB, entry);
    for (const r of revs) assert.deepEqual([r.capSource, r.publisherCapId, r.authorCapRevoked], ["address", null, true]);
  } finally {
    restore();
  }
});

test("a publish transaction sent by someone other than the revision's author is ignored", async () => {
  const forged = blobTxs(BLOB_OLD, NEW_CAP, "2026-12-10T19:37:38Z");
  forged.nodes[2].sender.address = "0x0000000000000000000000000000000000000000000000000000000000000bad";
  const restore = withIndexer(() => Response.json({ data: { b0: forged, b1: blobTxs(BLOB_NEW, NEW_CAP, "2026-12-10T20:00:00Z") } }));
  try {
    const [r0] = await readHistory(fakeCtx(), PUB, entry);
    assert.equal(r0.capSource, "address");
    assert.equal(r0.authorCapRevoked, true);
  } finally {
    restore();
  }
});

test("a new entry's first revision is traced to its cap too (add_entry_to_collection)", async () => {
  // found live: a fresh invoice is created by certify_blob + add_entry_to_collection in one
  // transaction, and was failing closed because only publish_* calls were recognised
  const blob = "0x0000000000000000000000000000000000000000000000000000000000000c03";
  const at = "2026-12-11T07:50:00Z";
  const restore = withIndexer(() =>
    Response.json({
      data: {
        b0: {
          nodes: [
            { digest: "reg", sender: { address: STAFF }, effects: { timestamp: at }, kind: { inputs: { nodes: [] }, commands: { nodes: [{ function: { name: "register_blob", module: { name: "system" } } }] } } },
            {
              digest: "new-entry",
              sender: { address: STAFF },
              effects: { timestamp: at },
              kind: {
                inputs: { nodes: [obj(blob, "0x3::blob::Blob"), obj(NEW_CAP, `${PKG}::publication::PublisherCap`)] },
                commands: { nodes: [{ function: { name: "certify_blob", module: { name: "system" } } }, { function: { name: "add_entry_to_collection", module: { name: "publication" } } }] },
              },
            },
          ],
        },
      },
    }),
  );
  try {
    const prov = await publishProvenance(fakeCtx(), [blob]);
    assert.equal(prov.get(blob)?.publisherCapId, NEW_CAP);
    assert.equal(prov.get(blob)?.digest, "new-entry");
  } finally {
    restore();
  }
});
