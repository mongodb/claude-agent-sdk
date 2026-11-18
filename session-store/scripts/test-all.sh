#!/usr/bin/env bash
# Runs the TypeScript package's test matrix using the settings from
# setup-local.sh. The paid smoke runs only with RUN_CLAUDE_SMOKE=1 and an
# approved ANTHROPIC_API_KEY already in the environment. The optional Python
# interoperability suites are not part of this run; see interop/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f tmp/test.env ] || { echo "Run npm run setup:local first" >&2; exit 1; }

step() { echo; echo "=== $*"; }

# Before loading tmp/test.env, so npm test runs only the model-free unit suites.
step "Typecheck, format and unit tests"
env -u SESSION_STORE_MONGODB_URL -u RUN_CLAUDE_SMOKE npm run --silent check
step "Build"
npm run --silent build

set -a
# shellcheck source=/dev/null
. tmp/test.env
set +a
step "Live MongoDB suite"
npm run --silent test:live
if [ "${RUN_CLAUDE_SMOKE:-}" = "1" ]; then
  step "Paid smoke: fresh-process TypeScript resume"
  npm run --silent smoke:mongodb
else
  step "Paid smoke skipped (set RUN_CLAUDE_SMOKE=1 and ANTHROPIC_API_KEY to run it)"
fi
echo
echo "All selected suites passed."
