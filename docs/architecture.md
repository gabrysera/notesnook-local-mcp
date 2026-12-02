# Architecture and trust boundaries

The host starts a local stdio MCP process through launch.mjs. A content-identified runtime snapshot isolates execution from source replacement. The bridge uses the official pinned Notesnook core plus a sodium interoperability patch. Its encrypted SQLite profile is separate from the official desktop application.

The manually started loopback setup server handles local sign-in and scope selection. An independent random key is stored in the system Secret Service. Credentials must never be supplied through MCP or chat. Scope authorizes tool access, not selective account synchronization; see PRIVACY.md.

Tool descriptions and schemas live in src/tool-catalog.mjs and src/tool-definitions.ts. Notes and images are untrusted data. Each ordinary synced note must pass local authorization and editability checks. Structured edits preserve supported marks and references and reject ambiguous or protected structures. Arbitrary HTML writes are not exposed.

Changes use previews bound to current content and single-use plans. Apply checks scope and fingerprints, uses local transactions where supported, records results and retains encrypted recovery material. Local commit, official synchronization and client rendering are separate outcomes. Query operation status after an interruption; do not replay a consumed plan. Recovery is conditional and must itself be previewed.

Immutable releases carry source and package digests. Installation checks full package contents, expected launch configuration and a newly started tool connection. Profile locks, unknown-lock refusals, backup markers and interrupted-upgrade journals preserve evidence rather than guessing or deleting it.

Public source is inspectable; these mechanisms have not been independently security audited. Host compromise, malicious clients, dependency compromise, unexpected upstream changes and AI mistakes remain relevant limits.

The core adapter pins and checks the exact CommonJS artifact, then uses the public scoped transaction API. An async-local facade routes retained bridge references to the active transaction; commit-time effects remain owned by the official core. Notebook recovery records carry a revision version and retain legacy fingerprint interpretation.
