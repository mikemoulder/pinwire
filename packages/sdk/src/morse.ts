// Walrus side of Pinwire, through the Morse SDK: publications, the identity/closings/
// receipts collections, revision history, PublisherCaps.
import { SuiGrpcClient } from "@mysten/sui/grpc";
import type { Signer } from "@mysten/sui/cryptography";
import {
  addEntryFromBytes,
  createCollection,
  createPublication,
  DefaultWalrusWriteAdapter,
  HttpAggregatorReadAdapter,
  issuePublisherCap,
  KeypairAdapter,
  morseConfig,
  publishDirect,
  revokePublisherCap,
  RpcPublicationReader,
  StorageMode,
  toOwnerCapId,
  toPublicationId,
  toPublisherCapId,
  toSuiAddress,
  type Entry,
  type NetworkConfig,
  type Revision,
} from "@arcadiasystems/morse-sdk";
import { sha256Hex } from "./instructions.js";

export type SuiNetwork = "testnet" | "mainnet";

export const COLLECTIONS = {
  identity: "identity",
  closings: "closings",
  receipts: "receipts",
} as const;

export interface MorseCtx {
  network: SuiNetwork;
  config: NetworkConfig;
  client: SuiGrpcClient;
  reader: RpcPublicationReader;
  blobs: HttpAggregatorReadAdapter;
}

/**
 * Public Sui fullnodes rate-limit bursts of reads (a verify() makes dozens). A refused or
 * dropped read used to abort the whole verification, or worse, end it early with checks
 * missing. These two objects only read, so any failed call is retried with backoff; only
 * after the last attempt does the error reach verify(), which then fails closed.
 */
export function retryReads<T extends object>(target: T, delaysMs = [250, 750, 2000]): T {
  return new Proxy(target, {
    get(obj, key, recv) {
      const v = Reflect.get(obj, key, recv);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        let first: unknown;
        try {
          first = v.apply(obj, args);
        } catch (e) {
          first = Promise.reject(e);
        }
        // any thenable, not only native promises: some SDK calls return their own promise types
        if (!first || typeof (first as PromiseLike<unknown>).then !== "function") return first;
        return Promise.resolve(first).catch(async (err: unknown) => {
          let last = err;
          for (const ms of delaysMs) {
            await new Promise((r) => setTimeout(r, ms * (0.75 + Math.random() / 2)));
            try {
              return await v.apply(obj, args);
            } catch (e) {
              last = e;
            }
          }
          throw last;
        });
      };
    },
  });
}

export function morseContext(network: SuiNetwork = "testnet", rpcUrl?: string): MorseCtx {
  const config = morseConfig({ network, ...(rpcUrl ? { rpcUrl } : {}) });
  const client = new SuiGrpcClient({ network, baseUrl: config.rpcUrl });
  return {
    network,
    config,
    client,
    reader: retryReads(RpcPublicationReader.fromMorseConfig(config, client)),
    // Aggregator reads work in the browser; integrity is checked against the on-chain blob.
    blobs: retryReads(HttpAggregatorReadAdapter.fromMorseConfig(config, client)),
  };
}

export function aggregatorUrl(ctx: MorseCtx, blobId: string) {
  return `${ctx.config.walrusEndpoints.aggregator}/v1/blobs/${blobId}`;
}

export function suiExplorerTx(ctx: MorseCtx, digest: string) {
  return `https://suiscan.xyz/${ctx.network}/tx/${digest}`;
}

export function suiExplorerObject(ctx: MorseCtx, id: string) {
  return `https://suiscan.xyz/${ctx.network}/object/${id}`;
}

// ── publisher (title company) ────────────────────────────────────────────────

export interface PublisherSession {
  ctx: MorseCtx;
  signer: Signer;
  address: string;
  adapter: KeypairAdapter;
  walrus: DefaultWalrusWriteAdapter;
}

export function publisherSession(ctx: MorseCtx, signer: Signer): PublisherSession {
  const uploadRelay =
    ctx.network === "mainnet"
      ? { uploadRelay: { host: "https://upload-relay.mainnet.walrus.space", sendTip: { max: 10_000_000 } } }
      : {};
  return {
    ctx,
    signer,
    address: signer.toSuiAddress(),
    adapter: new KeypairAdapter(signer, ctx.client),
    walrus: DefaultWalrusWriteAdapter.fromConfig({ network: ctx.network, suiClient: ctx.client, ...uploadRelay } as never, signer),
  };
}

export interface CompanyPublication {
  publicationId: string;
  ownerCapId: string;
  publisherCapId: string; // the owner's own PublisherCap
  slug: string;
}

/** Create the company publication and its three collections. */
export async function createCompanyPublication(s: PublisherSession, name: string, slug: string): Promise<CompanyPublication> {
  const pub = await createPublication(s.adapter, s.ctx.config, { name, slug });
  for (const c of Object.values(COLLECTIONS)) {
    await createCollection(s.adapter, s.ctx.config, {
      publicationId: pub.publicationId,
      publisherCapId: pub.publisherCapId,
      name: c,
      storageMode: StorageMode.Blob,
    });
  }
  return { publicationId: pub.publicationId, ownerCapId: pub.ownerCapId, publisherCapId: pub.publisherCapId, slug };
}

export async function issueStaffCap(s: PublisherSession, publicationId: string, ownerCapId: string, holder: string) {
  const r = await issuePublisherCap(s.adapter, s.ctx.config, {
    publicationId: toPublicationId(publicationId),
    ownerCapId: toOwnerCapId(ownerCapId),
    holder: toSuiAddress(holder),
  });
  return { publisherCapId: r.publisherCapId as string, digest: r.digest };
}

export async function revokeStaffCap(s: PublisherSession, publicationId: string, ownerCapId: string, publisherCapId: string) {
  const r = await revokePublisherCap(s.adapter, s.ctx.config, {
    publicationId: toPublicationId(publicationId),
    ownerCapId: toOwnerCapId(ownerCapId),
    publisherCapId: toPublisherCapId(publisherCapId),
  });
  return { digest: r.digest };
}

export interface PublishResult {
  entryId: number;
  revisionId: number;
  blobId: string;
  blobObjectId: string;
  digest: string;
  docHash: `0x${string}`;
}

/**
 * Publish a JSON document as an entry. A new name creates entry + revision 0; an existing
 * name appends a public revision (upload blob, then publish_direct).
 */
export async function publishDocument(
  s: PublisherSession,
  args: { publicationId: string; publisherCapId: string; collection: string; name: string; bytes: Uint8Array; epochs?: number },
): Promise<PublishResult> {
  const docHash = await sha256Hex(args.bytes);
  const epochs = args.epochs ?? (s.ctx.network === "mainnet" ? 2 : 5);
  const existing = await findEntry(s.ctx, args.publicationId, args.collection, args.name);
  const publicationId = toPublicationId(args.publicationId);
  const publisherCapId = toPublisherCapId(args.publisherCapId);

  if (!existing) {
    const r = await addEntryFromBytes(s.adapter, s.ctx.config, {
      walrus: s.walrus,
      publicationId,
      publisherCapId,
      collectionName: args.collection,
      name: args.name,
      bytes: args.bytes,
      contentType: "application/json",
      upload: { epochs, deletable: true },
    });
    return { entryId: r.entryId, revisionId: r.revisionId, blobId: r.blobId, blobObjectId: r.blobObjectId, digest: r.digest, docHash };
  }

  const up = await s.walrus.uploadBlob(args.bytes, { epochs, deletable: true });
  const r = await publishDirect(s.adapter, s.ctx.config, {
    publicationId,
    publisherCapId,
    collectionName: args.collection,
    entryId: existing.id,
    blobObjectId: up.blobObjectId,
    contentType: "application/json",
  });
  return { entryId: existing.id, revisionId: r.revisionId, blobId: up.blobId, blobObjectId: up.blobObjectId, digest: r.digest, docHash };
}

// ── reader (anyone) ──────────────────────────────────────────────────────────

export async function findEntry(ctx: MorseCtx, publicationId: string, collection: string, name: string): Promise<Entry | null> {
  return rescan(async () => {
    for await (const e of ctx.reader.scanEntries(toPublicationId(publicationId), collection)) {
      if (e.name === name) return e;
    }
    return null;
  }, null);
}

/** Names of every entry in a collection (e.g. every file number under closings). */
export async function listEntryNames(ctx: MorseCtx, publicationId: string, collection: string): Promise<string[]> {
  return rescan(async () => {
    const names: string[] = [];
    for await (const e of ctx.reader.scanEntries(toPublicationId(publicationId), collection)) names.push(e.name);
    return names;
  }, []);
}

/**
 * scanEntries() is an async generator, so retryReads() cannot wrap it: a refused page read
 * surfaced as a thrown "getObject failed" on the invoice lookup (found in the live eval). The
 * whole scan is repeated instead. NotFoundError is an answer, not a failure.
 */
async function rescan<T>(scan: () => Promise<T>, notFound: T, delaysMs = [250, 750, 2000]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await scan();
    } catch (err) {
      if ((err as Error).name === "NotFoundError") return notFound;
      if (i >= delaysMs.length) throw err;
      await new Promise((r) => setTimeout(r, delaysMs[i] * (0.75 + Math.random() / 2)));
    }
  }
}

export interface RevisionView {
  id: number;
  author: string;
  isPublicHead: boolean;
  blobObjectId: string | null;
  bytes: Uint8Array;
  docHash: `0x${string}`;
  json: unknown;
  /** the PublisherCap that signed this revision, read from its publish transaction */
  publisherCapId: string | null;
  /** when Sui executed the publish transaction */
  publishedAt: Date | null;
  publishTx: string | null;
  /**
   * true/false = the cap behind this revision is revoked / active; null = the author holds no
   * cap for this publication. When the publish transaction cannot be found, the author's
   * address decides, failing closed if any cap it holds was ever revoked.
   */
  authorCapRevoked: boolean | null;
  /** "transaction": the exact cap was identified; "address": fell back to the author's caps */
  capSource: "transaction" | "address";
}

export interface Provenance {
  publisherCapId: string;
  sender: string;
  publishedAt: Date;
  digest: string;
}

const GRAPHQL: Record<SuiNetwork, string> = {
  testnet: "https://graphql.testnet.sui.io/graphql",
  mainnet: "https://graphql.mainnet.sui.io/graphql",
};

/**
 * Which PublisherCap published each revision. Morse stores only the sender address on a
 * revision, and an address can hold a revoked cap and a fresh one at once (after the owner
 * revokes a staff key and reissues). The blob object is an input of exactly one Morse publish
 * call, alongside the cap, so its transaction history names the cap. One GraphQL request
 * covers every revision of the entry.
 */
export async function publishProvenance(ctx: MorseCtx, blobObjectIds: string[], fetchImpl: typeof fetch = fetch): Promise<Map<string, Provenance>> {
  const out = new Map<string, Provenance>();
  const ids = [...new Set(blobObjectIds)].filter((id) => /^0x[0-9a-fA-F]{1,64}$/.test(id));
  if (ids.length === 0) return out;
  const field = (id: string, i: number) =>
    `b${i}: transactions(first: 20, filter: { affectedObject: "${id}" }) { nodes { digest sender { address } effects { timestamp } kind { ... on ProgrammableTransaction { inputs { nodes { ... on OwnedOrImmutable { object { address asMoveObject { contents { type { repr } } } } } } } commands { nodes { ... on MoveCallCommand { function { name module { name } } } } } } } } }`;
  const res = await fetchImpl(GRAPHQL[ctx.network], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: `{ ${ids.map(field).join(" ")} }` }),
  });
  if (!res.ok) throw new Error(`Sui GraphQL ${res.status}`);
  const body = (await res.json()) as { data?: Record<string, { nodes: GqlTx[] } | null> };
  ids.forEach((id, i) => {
    for (const tx of body.data?.[`b${i}`]?.nodes ?? []) {
      // non-MoveCall commands (SplitCoins, TransferObjects) come back as empty objects
      const calls = (tx.kind?.commands?.nodes ?? []).flatMap((c) => (c?.function ? [`${c.function.module.name}::${c.function.name}`] : []));
      // a revision of an existing entry is a publish_* call; a new entry (revision 0) is created
      // by add_entry_to_collection, in the same transaction that certifies its blob
      if (!calls.some((c) => /^publication::(publish|add_entry)/.test(c))) continue;
      const cap = (tx.kind?.inputs?.nodes ?? []).find((n) => n?.object?.asMoveObject?.contents.type.repr.endsWith("::publication::PublisherCap"));
      if (!cap?.object) continue;
      out.set(id, { publisherCapId: cap.object.address, sender: tx.sender.address, publishedAt: new Date(tx.effects.timestamp), digest: tx.digest });
      break;
    }
  });
  return out;
}

interface GqlTx {
  digest: string;
  sender: { address: string };
  effects: { timestamp: string };
  kind?: {
    inputs?: { nodes: ({ object?: { address: string; asMoveObject?: { contents: { type: { repr: string } } } } } | null)[] };
    commands?: { nodes: ({ function?: { name: string; module: { name: string } } } | null)[] };
  };
}

/**
 * Every revision of an entry, oldest first, with content, fingerprint and provenance. Blobs are
 * read in parallel with one provenance request, and each cap's status is looked up once.
 */
export async function readHistory(ctx: MorseCtx, publicationId: string, entry: Entry): Promise<RevisionView[]> {
  const blobIds = entry.revisions.map((r) => (r.blobRef.kind === "blob" ? (r.blobRef.blobObjectId as string) : null));
  const provenance = retryReads({ go: () => publishProvenance(ctx, blobIds.filter((x): x is string => !!x)) })
    .go()
    .catch(() => new Map<string, Provenance>());
  const memo = new Map<string, Promise<boolean | null>>();
  const once = (key: string, f: () => Promise<boolean | null>) => {
    if (!memo.has(key)) memo.set(key, f());
    return memo.get(key)!;
  };
  return Promise.all(
    entry.revisions.map(async (rev, i): Promise<RevisionView> => {
      const author = rev.author as string;
      const blobObjectId = blobIds[i];
      const [bytes, prov] = await Promise.all([ctx.blobs.readBlobRef(rev.blobRef), provenance]);
      const p = blobObjectId ? prov.get(blobObjectId) : undefined;
      const exact = p && sameSui(p.sender, author) ? p : undefined;
      const authorCapRevoked = exact
        ? await once(`cap:${exact.publisherCapId}`, () => ctx.reader.isPublisherCapRevoked(toPublicationId(publicationId), exact.publisherCapId as never))
        : await once(`addr:${author}`, () => authorRevoked(ctx, publicationId, author));
      let json: unknown = null;
      try {
        json = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        /* non-JSON revision */
      }
      return {
        id: rev.id,
        author,
        isPublicHead: entry.publicHead === rev.id,
        blobObjectId,
        bytes,
        docHash: await sha256Hex(bytes),
        json,
        publisherCapId: exact?.publisherCapId ?? null,
        publishedAt: exact?.publishedAt ?? null,
        publishTx: exact?.digest ?? null,
        authorCapRevoked,
        capSource: exact ? "transaction" : "address",
      };
    }),
  );
}

const sameSui = (a: string, b: string) => BigInt(a) === BigInt(b);

/**
 * Fallback when the publish transaction is unknown: true if any cap this address holds for the
 * publication was revoked (it cannot be shown that a revision came from the fresh one), false if
 * it holds only active caps, null if it holds none.
 */
async function authorRevoked(ctx: MorseCtx, publicationId: string, author: string): Promise<boolean | null> {
  const page = await ctx.reader.listPublisherCapsOwnedBy(toSuiAddress(author), { limit: 50 });
  const caps = page.results.filter((c) => (c.publicationId as string) === publicationId);
  if (caps.length === 0) return null;
  const revoked = await Promise.all(caps.map((c) => ctx.reader.isPublisherCapRevoked(toPublicationId(publicationId), c.id)));
  return revoked.some(Boolean);
}

export type { Entry, Revision };
