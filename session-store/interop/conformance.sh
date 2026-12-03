#!/usr/bin/env bash
# Local only: fetches Anthropic's conformance suite at a pinned commit (never
# committed; all rights reserved by Anthropic) and runs it against the store.
set -euo pipefail
cd "$(dirname "$0")/../.."

COMMIT=0e9214d
FILE=examples/session-stores/shared/conformance.ts
OUT=session-store/interop/.local/upstream/conformance.ts

if [ ! -s "$OUT" ]; then
  mkdir -p "$(dirname "$OUT")"
  gh api "repos/anthropics/claude-agent-sdk-typescript/contents/$FILE?ref=$COMMIT" --jq .content | base64 -d > "$OUT"
fi
if [ -z "${SESSION_STORE_MONGODB_URL:-}" ] && [ -f tmp/test.env ]; then
  set -a; . tmp/test.env; set +a
fi
[ -n "${SESSION_STORE_MONGODB_URL:-}" ] || { echo "Run npm run setup:local first" >&2; exit 1; }
npx vitest run --config session-store/interop/conformance.vitest.config.ts "$@"
