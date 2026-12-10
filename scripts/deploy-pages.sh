#!/usr/bin/env bash
# Builds both sites and deploys them to Cloudflare Pages.
#   pinwire      apps/site/dist         landing, docs, /verify
#   brindlemoor  apps/brindlemoor/dist  company site, /closing, /console (read only when hosted)
# Auth: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .env, or a prior `wrangler login`.
# Usage: npm run deploy:pages            (creates the two Pages projects on first run)
# --force (first run only) creates classic Pages (static, *.pages.dev) instead of the Workers delegation wrangler now defaults to.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
WRANGLER=${WRANGLER:-"npx wrangler@4"}

(cd apps/site && npx tsc -p . && npm run build)
(cd apps/brindlemoor && npx tsc -p . && npx vite build)

# wrangler inspects the working directory and refuses the workspace root, so run it in each app.
for p in pinwire:apps/site brindlemoor:apps/brindlemoor; do
  name=${p%%:*}; app=${p#*:}
  ( cd "$app"
    $WRANGLER pages project list 2>/dev/null | grep -qw "$name" || $WRANGLER pages project create "$name" --production-branch main --force
    $WRANGLER pages deploy dist --project-name "$name" --branch main --commit-dirty=true )
done
