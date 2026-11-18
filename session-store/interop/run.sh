#!/usr/bin/env bash
# Optional: runs the Python interoperability suites using the settings from
# interop/setup.sh. The paid cross-language smoke runs only with
# RUN_CLAUDE_SMOKE=1 and an approved ANTHROPIC_API_KEY already in the
# environment.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f interop/.local/test.env ] || { echo "Run bash interop/setup.sh first" >&2; exit 1; }

step() { echo; echo "=== $*"; }

set -a
# shellcheck source=/dev/null
. interop/.local/test.env
set +a

step "Typecheck"
npx tsc -p interop
step "Released Python adapter's own suite, against the same MongoDB"
(cd "$SESSION_STORE_PYTHON_REFERENCE" && MONGODB_URI=$SESSION_STORE_MONGODB_URL .venv/bin/pytest -q -p no:cacheprovider)
step "Cross-language interoperability suite"
npx vitest run --config interop/vitest.config.ts interop/interop.test.ts
if [ "${RUN_CLAUDE_SMOKE:-}" = "1" ]; then
  [ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "Paid smoke needs an approved ANTHROPIC_API_KEY" >&2; exit 1; }
  step "Paid smoke: Python -> TypeScript -> Python resume"
  npx vitest run --config interop/vitest.config.ts interop/smoke.test.ts
else
  step "Paid smoke skipped (set RUN_CLAUDE_SMOKE=1 and ANTHROPIC_API_KEY to run it)"
fi
echo
echo "All selected interoperability suites passed."
