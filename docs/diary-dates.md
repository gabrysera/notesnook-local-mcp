# Diary creation-date normalization (experimental)
This fork adds an opt-in **metadata-only** local MCP surface. The normal server remains unchanged. After following the upstream development and local test-account setup instructions, set `NOTESNOOK_DIARY_ONLY=1` in the environment of the stdio MCP process (the same process that normally launches `src/stdio.ts`). Do not add this variable to a general-purpose server if you want its existing tools. The fork has no hosted connector.

The dedicated server lists just three tools: `diary_dates_preview`, `diary_dates_apply`, and `diary_dates_recovery_preview`. Only one locally authorized notebook named exactly `Diario` may match. Shared notes are skipped, as are locked, deleted, local-only, read-only and conflicted notes. It selects note metadata fields and never calls the content API. Official account sync still downloads account data into the encrypted local bridge profile.

1. Preview with an explicit IANA time zone, e.g. `Europe/Rome` or `Europe/Istanbul`.
2. Review every change. Exact ISO-style YYYY-MM-DD or Italian D/M/YYYY, D.M.YYYY and D-M-YYYY titles are recognized; invalid dates and extra text are skipped. Compare civil days in the specified zone, not UTC. New timestamps use local noon.
3. Apply the preview UUID with confirmed=true only after explicit human approval. Plans expire in 30 minutes. Rechecks scope, date, title and modification timestamp after sync. All selected writes and the encrypted recovery record commit atomically or roll back together. The pinned core collection update marks changes unsynced and updates dateModified; dateEdited, title and body are not intentionally changed.
4. If needed, preview recovery using the completed operation UUID and apply the new preview after review. Restores original timestamps only if the metadata has not subsequently changed. A sync failure after local commit does not imply rollback; do not blindly retry.

Run `npm run verify` after preparing the pinned core; first use a synthetic test account and make an independent backup. No live-account validation or production readiness is claimed.
