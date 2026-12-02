# Upgrade to 0.1.47

This experimental release pins Notesnook core 8.1.3 to desktop v3.4.14 commit `642b3cc091378db0073e1e8222aa109d7c840247`. The package version alone does not identify an upstream core revision; status and BUILD.json now include its commit and artifact digest.

## Back up before opening an existing bridge profile

Stop clients using the bridge profile and create and verify an encrypted profile backup with the [profile maintenance workflow](profile-backup.md). Preserve the original profile and its Secret Service key. The backup does not export that key and cannot by itself move the account to another computer.

The new core includes database migrations. Replacing the program with an earlier version does not undo a database migration. If earlier data is needed, restore the pre-upgrade backup into a new directory using the documented recovery workflow. Preserve the current profile and any later changes. Do not delete migration records to force a downgrade.

Keep the existing registered plugin source and use its documented upgrade workflow (`upgrade.sh --help` in a source checkout). A conflicting marketplace registration is a reason to inspect the existing installation; do not delete it or bypass profile locks. For a first installation follow [the installer guide](linux-delivery.md).

## Synchronization and recovery

Rejected uploads now retain their pending state, and missing expiry fields no longer cause the affected merge exception. This does not prove that historical failed uploads have been retransmitted. Check operation receipts, official sync outcomes and actual client contents separately. Do not repeat a consumed plan after a sync error; inspect `notes_operation_status` first.

The bridge uses the official public transaction API. Local edits and encrypted operation records share the transaction; events and cache updates follow commit. Earlier notebook recovery records remain supported through versioned fingerprints.

The separately merged English release was built without rerunning regression or live-account tests. See [validation](../VALIDATION.md) before deciding whether to upgrade. Keep 0.1.46 and your backup available.
