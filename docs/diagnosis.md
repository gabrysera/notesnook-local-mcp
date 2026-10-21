# Diagnostics

From the source checkout run `sh diagnose.sh`. From an installed package run `sh diagnose.sh` in the plugin directory. Default checks cover package identity, system prerequisites, host configuration, profile file metadata and runtime storage without opening an account or unlocking the keyring.

Add `--verify-connection` to start a fresh MCP connection and request tools/list and notes_status. This maintains runtime snapshots and diagnostic logs but does not sign in or synchronize. It does not update an already open chat.

Use `--json` for a report that omits local paths, credentials and raw logs. Inspect before sharing. Installation uses a separate `install.sh --check|--install|--verify --report` entry point.

For INSTALL_MARKETPLACE_CONFLICT preserve the registered source and use its existing upgrade flow. For INSTALL_CACHE_MISMATCH compare the complete delivery and host cache. For PROFILE_BUSY or an unknown lock, close legitimate owners and inspect locally; do not delete unknown locks. For incomplete restores, keep the failed directory and retry into a new nonexistent destination.

Successful diagnostics do not prove keyring unlock, account login, scope, official sync, arbitrary client rendering or cross-machine key migration.
