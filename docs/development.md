# Development and reproducibility

Development preparation is separate from account setup. It downloads dependencies and executes upstream builds; use a dedicated checkout and review the scripts first. Requires Linux x64, system Node 18+, npm, Git, Python3, make, a C++ compiler and flock.

```sh
sh scripts/setup.sh --check
sh scripts/setup.sh --prepare
npm run verify
```

Check is offline and does not open an account or the keyring. It checks tools, pins and an in-memory encrypted SQLite load. `runtimeReady` is not account readiness. Preparation uses the fixed Node 22.20.0, application lockfile, official repository revision, upstream lockfile and the pinned sodium patch. The exact values are in `scripts/dependency-pins.mjs`.

Preparation refuses unknown existing source revisions or modifications rather than resetting them. A known build may produce generated upstream changes that later block preparation: keep that working copy and investigate in a fresh checkout instead of discarding files.

The project launcher selects its bundled Node ABI before testing. Do not rebuild encrypted SQLite against an unrelated system Node. `npm run verify` runs type checks, TypeScript regressions, JavaScript syntax checks and applicable Python tests. Tests use synthetic temporary data. Tests with explicit environment prerequisites are skipped when those are absent.

## Build, verify and export

`npm run release` verifies source, builds into a new artifacts directory, runs package-mode tests, checks source stability, and writes RELEASE.json and DELIVERY.json. It does not activate or install the candidate. Do not edit source during release. SOURCE_CHANGED_DURING_BUILD requires a fresh build.

`npm run export -- /absolute/path/RELEASE.json` exports a verified delivery, extracts it again and checks identity. It replaces local release paths with portable relative metadata. Use the printed checksum and export receipt. Never identify a package by version alone: compare buildId, sourceDigest and packageDigest.

`npm run activate -- /absolute/path/RELEASE.json` changes the source used for installation; it is a separate local action. Review existing registration, retain the activation record and previous package, and use the documented rollback flow if needed. It is not part of preparation.

Private service deployment scripts, account data and original local reports are deliberately absent. Optional protocol adapter modules are present for isolated contract tests but no tunnel client or hosted service is distributed.
