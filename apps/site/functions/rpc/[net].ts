// Cloudflare Pages Function: POST /rpc/arc-testnet | /rpc/arc-mainnet, read-only (server/rpc-relay.ts)
import { relay } from "../../server/rpc-relay";

export const onRequest = (ctx: { request: Request; params: { net: string } }) => relay(ctx.request, ctx.params.net);
