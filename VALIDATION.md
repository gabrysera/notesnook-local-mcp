# Candidate validation — 2026-10-21

Candidate version: 0.1.46. Exact source, package and build identity are in SOURCE_RELEASE.json. Prepared for public experimental testing.

- The release gate passed type checks, JavaScript/Python syntax checks and the TypeScript regression suite: source mode 331 passed, 6 conditional skips; package mode 334 passed, 3 conditional skips. No test failed.
- A regression verifies that packages built from group-writable checkout files survive ordinary GNU tar extraction under umask 022 while retaining the full package integrity digest. Changed permissions are still rejected.
- The exported binary archive is extracted and verified by the exporter. The actual final archive also passed 58/58 isolated installation, reinstallation, diagnostics and real Codex new-connection checks with 19 tools, using a temporary host configuration and an unopened account profile. These checks did not log in, access the keyring or synchronize notes.
- The English setup was visually checked at desktop and 390-pixel narrow viewports with synthetic notebook data. There was no horizontal overflow or clipped action text. Empty selection, status refresh preserving the draft, empty search and the unsaved-close warning were checked. Screenshots show synthetic data, not real account verification.
- Pattern-based disclosure checks cover selected source files and the bundled runtime. Local profiles, credentials, previous Git history, private service deployment and personal note materials are excluded. Third-party example/parser-marker matches are reviewed separately; this is not a security audit.
- The dependency inventory records 278 runtime components, declared licenses and source provenance. Supplemental notices are provided for upstream packages that omit license text. The official Node source checksum was checked against its distribution checksum list; no signature verification is claimed.

Not verified here: a fresh dependency download/build from a new machine, real account first login/MFA, real online sync reliability, arbitrary real-client rendering, cross-machine key migration, every Linux distribution or host version. No independent legal or security audit was performed. Existing private installations were not activated or upgraded by this preparation.
