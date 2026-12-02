# Changelog

## 0.1.47 — experimental sync and core compatibility update

- Pin the official core to Notesnook desktop v3.4.14, commit `642b3cc091378db0073e1e8222aa109d7c840247`.
- Include upstream fixes that keep rejected uploads pending and handle absent expiry fields during merges.
- Use public scoped transactions, with commit-time cache/event effects and guards against a completed transaction being reused.
- Preserve compatibility with earlier encrypted notebook recovery fingerprints while adding versioned revision checks.
- Verify the exact official core artifact at build/startup and report core identity in status and installation checks.
- Document database migration, backup and program rollback limits.

No regression, installation or live-account tests were rerun for this English release, at the maintainer's request. Build and artifact-integrity checks are recorded separately. It remains an experimental prerelease.

## 0.1.46 — public release candidate

- English setup page, sign-in flow, recovery hints, diagnostics, plugin presentation and documentation.
- English script names and portable installer references.
- Public source packaging, dependency provenance, privacy documentation and release review materials.
- Separate public source snapshot; no private deployment, personal note data or previous local Git history.

Based on the private 0.1.45 implementation plus its reviewed workspace maintenance fixes. This is a new build and must be verified separately. It is experimental and has not been independently security audited.

- Canonical package permissions prevent ordinary extraction from invalidating the full integrity digest; tampered permissions still fail verification.
