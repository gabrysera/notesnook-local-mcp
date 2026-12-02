# 0.1.47 — experimental sync and core compatibility update

This Linux x64 English prerelease updates the official Notesnook core pin to desktop v3.4.14 (`642b3cc091378db0073e1e8222aa109d7c840247`). It includes rejected-upload pending-state and absent-expiry merge fixes, public scoped transaction support, legacy-compatible recovery fingerprints and exact core artifact checks.

**Regression, installation and live-account tests were not rerun for this English release, at the maintainer's request.** Build and archive integrity checks identify the distributed bytes; they do not establish sync reliability. See [validation](../VALIDATION.md).

Back up an existing encrypted bridge profile before first opening it with this core. Preserve its Secret Service key. Database migrations are not undone by program rollback; see [upgrade notes](upgrade-0.1.47.md). Historical failed uploads are not assumed to have retransmitted.

The plugin retains its English interface and 19-tool contract. It remains unofficial and experimental. Read README.md, PRIVACY.md and third-party notices. Credentials are entered locally; note content returned through tools is shared with the chosen AI service.

Use the matching binary, checksum, bridge source and pinned upstream source/provenance artifacts. Other platforms and host versions remain unverified.
