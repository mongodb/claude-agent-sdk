#!/usr/bin/env bash
# Optional: prepares the released Python adapter for the interoperability
# suites and writes their settings to session-store/interop/.local/test.env (no secrets).
# Everything this installs or creates stays in session-store/interop/.local.
#
#   MongoDB   SESSION_STORE_MONGODB_URL if set; else the URL in tmp/test.env
#             from npm run setup:local.
#   Python    SESSION_STORE_PYTHON_REFERENCE if set (must already be at the
#             pinned commit and have a .venv; never modified); else a clone
#             in session-store/interop/.local/python-reference at the pinned commit, with
#             the locked runtime packages and pytest only.
set -euo pipefail
cd "$(dirname "$0")/../.."

PIN=55cd88ae94ca89608d263fdbde6aabdd8c064a0f
REPO=https://github.com/mongodb-developer/claude-agent-sdk-mongodb-session-store.git

fail() { echo "session-store/interop/setup: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "missing $1 ($2)"; }

need git "Git"
need uv "https://docs.astral.sh/uv/"
need mongosh "MongoDB Shell"
[ -d node_modules ] || fail "run npm run setup:local (or npm ci) first"

url=${SESSION_STORE_MONGODB_URL:-}
if [ -z "$url" ] && [ -f tmp/test.env ]; then
  url=$(sed -n 's/^SESSION_STORE_MONGODB_URL=//p' tmp/test.env)
fi
[ -n "$url" ] || fail "set SESSION_STORE_MONGODB_URL or run npm run setup:local first"
mongosh --quiet "$url" --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1 ||
  fail "MongoDB is not reachable at $url"

mkdir -p session-store/interop/.local
ref=${SESSION_STORE_PYTHON_REFERENCE:-}
if [ -n "$ref" ]; then
  [ "$(git -C "$ref" rev-parse HEAD)" = "$PIN" ] ||
    fail "$ref is not at the pinned Python adapter commit $PIN"
  [ -x "$ref/.venv/bin/python" ] || fail "$ref has no .venv; run 'uv sync --frozen' there"
else
  ref=$PWD/session-store/interop/.local/python-reference
  if [ ! -d "$ref/.git" ]; then
    echo "Cloning the released Python adapter"
    git clone --quiet "$REPO" "$ref"
  fi
  if [ "$(git -C "$ref" rev-parse HEAD)" != "$PIN" ]; then
    git -C "$ref" fetch --quiet origin
    git -C "$ref" checkout --quiet "$PIN"
  fi
  # The locked runtime packages plus pytest; the adapter's lint, type-check,
  # coverage and git-hook tools (and their dependencies) are not needed here.
  # A virtualenv records absolute paths in its launchers, so one moved with
  # this folder is broken while still looking up to date; recreate it.
  if [ -d "$ref/.venv" ] && ! "$ref/.venv/bin/pytest" --version >/dev/null 2>&1; then
    echo "Recreating the Python environment (it was moved)"
    uv venv --quiet --clear --directory "$ref" .venv
  fi
  echo "Syncing the Python adapter environment"
  skip=(ruff mypy ast-serialize librt mypy-extensions pathspec pytest-cov coverage
    pre-commit cfgv identify nodeenv pyyaml virtualenv distlib filelock
    platformdirs python-discovery)
  (cd "$ref" && uv sync --frozen --quiet "${skip[@]/#/--no-install-package=}")
fi
python="$ref/.venv/bin/python"

cat > session-store/interop/.local/test.env <<EOF
SESSION_STORE_MONGODB_URL=$url
SESSION_STORE_PYTHON=$python
SESSION_STORE_PYTHON_REFERENCE=$ref
EOF

echo
echo "Ready. Settings written to session-store/interop/.local/test.env:"
cat session-store/interop/.local/test.env
echo "Python SDK/adapter: $("$python" -I -c 'import claude_agent_sdk as s; print(s.__version__)') / $(git -C "$ref" rev-parse --short HEAD)"
echo
echo "Run the interoperability suites with: bash session-store/interop/run.sh"
