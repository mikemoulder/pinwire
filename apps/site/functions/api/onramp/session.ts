// Cloudflare Pages Function: POST /api/onramp/session. Set the key with
//   wrangler pages secret put CIRCLE_ONRAMP_API_KEY --project-name pinwire
import { onrampSession, type OnrampEnv } from "../../../server/onramp";

export const onRequest = (ctx: { request: Request; env: OnrampEnv }) => onrampSession(ctx.request, ctx.env);
