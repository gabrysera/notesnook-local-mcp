# Privacy and data flow

This is a local bridge, not an offline AI service.

1. A manually started setup server listens on `127.0.0.1`. A per-session access token, exact origin checks and host checks protect its API. The URL contains a local access token: do not share it. The page loads local assets and closes after 15 minutes of inactivity.
2. Account credentials are entered on this computer and used by the official Notesnook core to authenticate against official services. The bridge is designed not to return credentials, verification codes or unlock keys to MCP tools or chat. The authenticated encrypted profile holds session material needed by the core.
3. Notes synchronize into a separate encrypted bridge profile. The official desktop application's database is not accessed. The standard Linux profile is `$XDG_DATA_HOME/notesnook-desktop-plugin/profile`, or `~/.local/share/notesnook-desktop-plugin/profile` if XDG_DATA_HOME is unset. An explicit absolute `NOTESNOOK_PROFILE_DIR` overrides it.
4. The random local encryption key is held by the system Secret Service/keyring. A terminal passphrase flow is also available. Do not assume an encrypted backup can be unlocked on a different computer: it still needs the original key or local passphrase.
5. Locally saved authorization limits bridge note access. Parent and child notebooks are authorized separately. Unfiled authorization includes future ordinary synced notes outside notebooks. Notebook management is a separate local permission.
6. **Note text, metadata and supported images returned by MCP tools are shared with the AI provider and conversation host you choose.** Their retention and processing terms apply. Tool authorization is not permission to disclose other notes. Consider what you allow the assistant to read.
7. The bridge has no product analytics or automatic diagnostic upload. Official services and your chosen host/provider have their own network behavior. Local diagnostics and encrypted recovery records are retained for operation and recovery. Installation `--report` and diagnostic `--json` omit paths and raw responses; inspect any report before sharing it.

Scope selection limits tool reads and writes. It is **not** selective synchronization: the official core may synchronize other account data into the encrypted bridge profile. Use a separate test account if notebook authorization alone does not meet your isolation needs.

The installer does not set up a public tunnel, remote OAuth server or background service. Do not expose the local setup server publicly. Open source and encryption do not constitute an independent audit or a guarantee against compromised hosts, malicious dependencies, model errors or data loss.
