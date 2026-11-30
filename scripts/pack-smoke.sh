#!/usr/bin/env bash
# Installs a packed tarball and its peers into an empty consumer project and
# checks that it imports (ESM and require), typechecks and ships the right files.
#   scripts/pack-smoke.sh path/to/mongodb-claude-agent-sdk-X.Y.Z.tgz
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
tarball=$(realpath "${1:?usage: pack-smoke.sh <tarball>}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "Checking the tarball's file list"
files=$(tar -tzf "$tarball")
for required in package/package.json package/README.md package/LICENSE \
  package/dist/session-store/src/index.js package/dist/session-store/src/index.d.ts; do
  grep -qx "$required" <<<"$files" || { echo "missing $required" >&2; exit 1; }
done
if grep -E '^package/(session-store|tests|docs|scripts|tmp|node_modules)/|\.test\.' <<<"$files"; then
  echo "tarball contains files that should not ship" >&2
  exit 1
fi

# Peers at the versions the repository tests against.
sdk=$(node -p "require('$repo/package.json').devDependencies['@anthropic-ai/claude-agent-sdk']")
driver=$(node -p "require('$repo/package.json').devDependencies.mongodb")

cd "$work"
npm init -y >/dev/null
npm pkg set type=module >/dev/null
npm install --no-audit --no-fund --ignore-scripts \
  "$tarball" "@anthropic-ai/claude-agent-sdk@$sdk" "mongodb@$driver" >/dev/null

echo "Importing as ESM"
node --input-type=module -e '
import { MongoDBSessionStore } from "@mongodb/claude-agent-sdk/session-store";
if (typeof MongoDBSessionStore !== "function") process.exit(1);
'
echo "Loading with require()"
node -e '
const m = require("@mongodb/claude-agent-sdk/session-store");
if (typeof m.MongoDBSessionStore !== "function") process.exit(1);
'

echo "Typechecking a consumer"
cat > consumer.ts <<'TS'
import { MongoClient } from "mongodb";
import {
  MongoDBSessionStore,
  type MongoDBSessionStoreOptions,
} from "@mongodb/claude-agent-sdk/session-store";

const options: MongoDBSessionStoreOptions = {
  client: new MongoClient("mongodb://127.0.0.1:27017"),
  dbName: "claude",
};
export const store = new MongoDBSessionStore(options);
TS
"$repo/node_modules/.bin/tsc" --noEmit --strict --skipLibCheck \
  --module nodenext --moduleResolution nodenext --target es2022 consumer.ts
echo "Packed-package smoke test passed"
