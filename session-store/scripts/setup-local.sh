#!/usr/bin/env bash
# Prepares the TypeScript package's live and smoke suites on this machine and
# writes their settings to tmp/test.env (no secrets). Needs only Node.js and
# MongoDB; the optional Python interoperability suites set up separately with
# bash interop/setup.sh.
#
#   MongoDB   SESSION_STORE_MONGODB_URL if set; else a server already on
#             127.0.0.1:27017; else a disposable mongod on 127.0.0.1:27018
#             with its data in tmp/mongodb (stop with npm run db:stop-local).
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "setup-local: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "missing $1 ($2)"; }
ping() { mongosh --quiet "$1" --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1; }

need node "Node.js 22 or later"
need mongosh "MongoDB Shell"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
  fail "Node.js 22 or later is required"
mkdir -p tmp

echo "Installing Node dependencies"
npm ci --silent

url=${SESSION_STORE_MONGODB_URL:-}
if [ -z "$url" ]; then
  if ping mongodb://127.0.0.1:27017; then
    url=mongodb://127.0.0.1:27017
  else
    need mongod "MongoDB Community Server"
    if ! ping mongodb://127.0.0.1:27018; then
      echo "Starting a disposable mongod on 127.0.0.1:27018"
      mkdir -p tmp/mongodb
      mongod --dbpath tmp/mongodb --port 27018 --bind_ip 127.0.0.1 --fork \
        --logpath "$PWD/tmp/mongod.log" --pidfilepath "$PWD/tmp/mongod.pid" >/dev/null
    fi
    url=mongodb://127.0.0.1:27018
  fi
fi
ping "$url" || fail "MongoDB is not reachable at $url"

echo "SESSION_STORE_MONGODB_URL=$url" > tmp/test.env

echo
echo "Ready. Settings written to tmp/test.env:"
cat tmp/test.env
echo "MongoDB:        $(mongosh --quiet "$url" --eval 'db.version()')"
echo "TypeScript SDK: $(node -p 'require("./node_modules/@anthropic-ai/claude-agent-sdk/package.json").version')"
echo
echo "Run every model-free suite with: npm run test:all"
