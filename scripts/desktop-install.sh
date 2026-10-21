#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -x ./plugins/notesnook-desktop-local/runtime/tooling/node_modules/node/bin/node ]; then
  echo 'Cannot start the installer: bundled Node is missing or not executable. Obtain the complete delivery again.' >&2
  exit 1
fi
exec ./plugins/notesnook-desktop-local/runtime/tooling/node_modules/node/bin/node --no-global-search-paths ./install-desktop.mjs "$@"
