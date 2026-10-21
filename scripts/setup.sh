#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "${1:-}" = '--help' ]; then
  echo 'Development: sh scripts/setup.sh --check [--json] for offline checks; --prepare downloads pinned dependencies and verifies.'
  echo 'Use setup-local.sh for account sign-in. This entry point does not sign in or read the keyring.'
  exit 0
fi
if ! command -v node >/dev/null 2>&1; then
  echo 'DEVELOPMENT_BOOTSTRAP_NODE_MISSING: Development preparation requires system Node 18+. The packaged plugin does not require system Node.' >&2
  exit 1
fi
if ! node -e 'if(Number(process.versions.node.split(".")[0])<18)process.exit(1)'; then
  echo 'DEVELOPMENT_BOOTSTRAP_NODE_UNSUPPORTED: Install system Node 18+ first.' >&2
  exit 1
fi
exec node scripts/developer-setup.mjs "$@"
