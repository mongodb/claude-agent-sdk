#!/usr/bin/env bash
# Stops the disposable mongod that setup-local.sh started, if any. Its data
# stays in tmp/mongodb until you delete that directory.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f tmp/mongod.pid ] && kill -0 "$(cat tmp/mongod.pid)" 2>/dev/null; then
  kill "$(cat tmp/mongod.pid)"
  echo "Stopped the disposable mongod"
else
  echo "No disposable mongod is running"
fi
