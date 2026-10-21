#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -x ./tooling/node_modules/node/bin/node ]; then
  exec ./tooling/node_modules/node/bin/node scripts/diagnose-desktop.mjs "$@"
fi
exec node scripts/diagnose-desktop.mjs "$@"
