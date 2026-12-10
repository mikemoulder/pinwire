#!/usr/bin/env bash
# Builds both sites and deploys them to Cloudflare Pages.
#   pinwire      apps/site/dist         landing, docs, /verify
#   brindlemoor  apps/brindlemoor/dist  company site, /closing, /console (read only when hosted)
# Auth: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in .env, or a prior `wrangler login`.
# Usage: npm run deploy:pages            (creates the two Pages projects on first run)
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
WRANGLER=${WRANGLER:-"npx wrangler@4"}

(cd apps/site && npx tsc -p . && npm run build)
(cd apps/brindlemoor && npx tsc -p . && npx vite build)

for p in pinwire:apps/site/dist brindlemoor:apps/brindlemoor/dist; do
  name=${p%%:*}; dir=${p#*:}
  $WRANGLER pages project list 2>/dev/null | grep -qw "$name" || $WRANGLER pages project create "$name" --production-branch main
  $WRANGLER pages deploy "$dir" --project-name "$name" --branch main --commit-dirty=true
done
