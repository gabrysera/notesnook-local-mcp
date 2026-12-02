# Release validation — 2026-12-02

Version: 0.1.47, experimental prerelease. Exact identity is recorded in SOURCE_RELEASE.json.

## This English release

- Regression suites, type-check suites, installation/new-connection acceptance and real-account/online-sync tests were **not rerun**, at the maintainer's request. No pass counts from another build are claimed for this English artifact.
- Preparation includes the production build, exact pinned-core digest check, package/source identity generation, full delivery checksum verification and archive extraction/integrity inspection. These establish artifact identity, not functional correctness.
- Public files are selected from the previous English public repository. Only the sync/core compatibility changes and related regression sources are merged. Personal profiles, credentials, private tunnel deployment/configuration, local reports, prior private Git history and personal note materials are excluded.
- The English interface and existing 19-tool contract are retained. Regression sources are included for users who choose to run them. Normal `npm run release` continues to run its standard test gates; this maintainer-prepared artifact uses a build-only publication process.
- The source and binary release include pinned upstream source, the sodium patch, dependency inventories, notices and source provenance. Pattern scanning and inventory inspection are not an independent legal or security audit.

## Earlier evidence and limits

The underlying sync/transaction changes had prior isolated verification in the private implementation. That evidence does not validate this separately merged English build, live Notesnook account sync, client rendering or key migration. The 0.1.46 release has its own historical validation record at its Git tag.

Not verified for 0.1.47: fresh-machine dependency preparation, first login/MFA, real cloud synchronization and retransmission of earlier failed uploads, arbitrary client rendering, profile migration/rollback acceptance, cross-machine key migration, or all host/OS versions. Linux x64 remains the only targeted binary platform. No independent security audit has been performed.
