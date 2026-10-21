#!/bin/sh
set -eu
cd "$(dirname "$0")"
export NODE_ENV=production
exec ./tooling/node_modules/node/bin/node node_modules/tsx/dist/cli.mjs src/setup.ts
