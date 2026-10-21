#!/bin/sh
set -eu
cd "$(dirname "$0")/runtime"
exec ./tooling/node_modules/node/bin/node node_modules/tsx/dist/cli.mjs src/profile-maintenance.ts "$@"
