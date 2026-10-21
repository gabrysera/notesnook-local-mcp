# Changelog

## 0.1.46 — public release candidate

- English setup page, sign-in flow, recovery hints, diagnostics, plugin presentation and documentation.
- English script names and portable installer references.
- Public source packaging, dependency provenance, privacy documentation and release review materials.
- Separate public source snapshot; no private deployment, personal note data or previous local Git history.

Based on the private 0.1.45 implementation plus its reviewed workspace maintenance fixes. This is a new build and must be verified separately. It is experimental and has not been independently security audited.

- Canonical package permissions prevent ordinary extraction from invalidating the full integrity digest; tampered permissions still fail verification.
