#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -x ./runtime/tooling/node_modules/node/bin/node ]; then
  echo 'Preflight failed: bundled Node is missing or not executable. Check package integrity.' >&2
  exit 1
fi
exec ./runtime/tooling/node_modules/node/bin/node ./desktop-preflight.mjs
