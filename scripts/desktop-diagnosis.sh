#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -x ./runtime/tooling/node_modules/node/bin/node ]; then
  echo 'Cannot start diagnostics: bundled Node is missing or not executable. Check the complete package.' >&2
  exit 1
fi
exec ./runtime/tooling/node_modules/node/bin/node --no-global-search-paths ./desktop-diagnosis.mjs "$@"
