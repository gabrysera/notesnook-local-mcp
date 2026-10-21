# Known limitations and verification boundaries

- Experimental Linux x64 delivery. The installer targets compatible Codex desktop plugin CLI support. Other hosts, operating systems and Linux distributions require separate verification.
- No independent security audit. Open source, encryption, passing tests and matching checksums do not establish security or publisher identity.
- Local processing still sends returned note content to the chosen AI provider and uses official account/sync services. Notebook authorization does not restrict which account data the official core synchronizes into the encrypted bridge profile.
- Controlled rich-text editing covers supported structures only. Arbitrary HTML, all complex documents and all attachment formats are not supported.
- Lock and scope refusals are intentional. Do not remove unknown locks or expand scope to work around them.
- A new connection check does not refresh existing chats, verify credentials, MFA, online sync reliability, arbitrary actual-client rendering or cross-machine key migration.
- Encrypted backups need the original unlock material. Recovery operations are conditional and do not replace independent backups.
- This repository does not distribute or configure a hosted ChatGPT connector, tunnel or remote OAuth service.
- Upstream account and sync behavior can change. A pinned core revision is provenance, not a promise of indefinite compatibility.

See VALIDATION.md for the exact candidate results and skipped checks.
