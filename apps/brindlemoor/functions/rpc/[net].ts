// Cloudflare Pages Function: POST /rpc/arc-testnet | /rpc/arc-mainnet, read-only (apps/site/server/rpc-relay.ts)
import { relay } from "../../../site/server/rpc-relay";

export const onRequest = (ctx: { request: Request; params: { net: string } }) => relay(ctx.request, ctx.params.net);
