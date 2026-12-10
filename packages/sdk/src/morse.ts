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

export function morseContext(network: SuiNetwork = "testnet", rpcUrl?: string): MorseCtx {
  const config = morseConfig({ network, ...(rpcUrl ? { rpcUrl } : {}) });
  const client = new SuiGrpcClient({ network, baseUrl: config.rpcUrl });
  return {
    network,
    config,
    client,
    reader: RpcPublicationReader.fromMorseConfig(config, client),
    // Aggregator reads work in the browser; integrity is checked against the on-chain blob.
    blobs: HttpAggregatorReadAdapter.fromMorseConfig(config, client),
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
  try {
    for await (const e of ctx.reader.scanEntries(toPublicationId(publicationId), collection)) {
      if (e.name === name) return e;
    }
  } catch (err) {
    if ((err as Error).name === "NotFoundError") return null;
    throw err;
  }
  return null;
}

/** Names of every entry in a collection (e.g. every file number under closings). */
export async function listEntryNames(ctx: MorseCtx, publicationId: string, collection: string): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const e of ctx.reader.scanEntries(toPublicationId(publicationId), collection)) names.push(e.name);
  } catch (err) {
    if ((err as Error).name !== "NotFoundError") throw err;
  }
  return names;
}

export interface RevisionView {
  id: number;
  author: string;
  isPublicHead: boolean;
  blobObjectId: string | null;
  bytes: Uint8Array;
  docHash: `0x${string}`;
  json: unknown;
  authorCapRevoked: boolean | null; // null = author holds no cap for this publication
}

/**
 * Every revision of an entry, oldest first, with content and fingerprint. Blobs are read in
 * parallel (a file with eight revisions costs one Walrus round trip, not eight), and each
 * author's PublisherCap status is looked up once.
 */
export async function readHistory(ctx: MorseCtx, publicationId: string, entry: Entry): Promise<RevisionView[]> {
  const caps = new Map<string, Promise<boolean | null>>();
  const capOf = (author: string) => {
    if (!caps.has(author)) caps.set(author, authorRevoked(ctx, publicationId, author));
    return caps.get(author)!;
  };
  return Promise.all(
    entry.revisions.map(async (rev): Promise<RevisionView> => {
      const author = rev.author as string;
      const [bytes, authorCapRevoked] = await Promise.all([ctx.blobs.readBlobRef(rev.blobRef), capOf(author)]);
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
        blobObjectId: rev.blobRef.kind === "blob" ? (rev.blobRef.blobObjectId as string) : null,
        bytes,
        docHash: await sha256Hex(bytes),
        json,
        authorCapRevoked,
      };
    }),
  );
}

/** true/false = the author's PublisherCap for this publication is revoked / active. */
async function authorRevoked(ctx: MorseCtx, publicationId: string, author: string): Promise<boolean | null> {
  const page = await ctx.reader.listPublisherCapsOwnedBy(toSuiAddress(author), { limit: 50 });
  const caps = page.results.filter((c) => (c.publicationId as string) === publicationId);
  if (caps.length === 0) return null;
  for (const c of caps) {
    if (!(await ctx.reader.isPublisherCapRevoked(toPublicationId(publicationId), c.id))) return false;
  }
  return true;
}

export type { Entry, Revision };
