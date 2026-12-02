# Install the Linux x64 delivery

This archive contains a local Codex plugin, not an extension installed inside Notesnook. It is unofficial and experimental. Read PRIVACY.md in the source release before authorizing any notes.

## Requirements

Linux x64; a Codex desktop host with compatible local-plugin CLI support; `/usr/bin/python3`, libsecret-1 and `/usr/bin/flock`; a signed-in desktop session with an available unlocked Secret Service such as GNOME Keyring. On Debian/Kali the system packages include python3, libsecret-1-0 and util-linux. The package includes its own Node runtime and program dependencies.

Other distributions, all host versions, other MCP clients, Windows, macOS, phones and browser-only sessions have not been comprehensively validated.

## Check, install and verify

Download the archive and matching `.sha256` file. Run `sha256sum -c NAME.tar.gz.sha256` in their directory. A matching checksum verifies bytes, not publisher identity or safety.

Extract the complete archive to a permanent directory with `tar --no-same-owner --same-permissions -xzf NAME.tar.gz`. This preserves the exact permissions included in the integrity digest. Keep hidden files, the local catalog and `plugins/` intact. In its root, run each step only if the previous one succeeds:

```sh
sh ./install.sh --check
sh ./install.sh --install
sh ./install.sh --verify
```

Check performs preflight without registering a source or installing. Install registers a local plugin source and checks installed contents; it does not log in. Verify starts a new connection and requests only tool discovery and notes_status. Check `runtimeVerified: true`, version 0.1.47, the expected build ID, and 19 tools. None of these checks proves account access or online synchronization.

If the same marketplace name already points elsewhere, INSTALL_MARKETPLACE_CONFLICT preserves it. Use the original source's upgrade workflow; do not delete existing sources, caches, profiles or locks to force this package in. Do not move or delete the registered directory after installation.

## Local setup and first use

Run the installed `setup-local.sh` path printed by the installer. Enter credentials locally, synchronize, choose notebook access and save. Selecting a parent notebook does not select children. Unfiled access includes future ordinary synced notes outside notebooks. Notebook management is separately disabled by default.

Start with an isolated test account. In a new chat enable Notesnook Local MCP Bridge and check notes_status. Existing chats may need the plugin connection refreshed. Ask for a concrete preview before edits. After approval, apply once and check the operation receipt, official sync state and actual Notesnook client display separately.

An uncertain result is not permission to replay a consumed plan. Query notes_operation_status first. For undo, request a recovery preview and review it before applying.

## Diagnostic output

```sh
sh ./install.sh --check --report > ../install-check.json
sh ./install.sh --verify --report > ../connection-check.json
sh ./plugins/notesnook-desktop-local/diagnose.sh --json > ../diagnostics.json
```

Reports are local; nothing is uploaded automatically. Failure exit status may be 1 while a useful JSON report is still produced. `--json` and `--report` are mutually exclusive. Inspect reports before sharing. Keep report output outside the immutable delivery directory.

See the source release for backup, recovery, development and limitations documentation.

## 0.1.47 validation and migration notice

This English prerelease was built without rerunning regression, installation or live-account tests. Artifact integrity checks do not prove sync reliability. Existing profiles require a pre-upgrade backup: the newer core includes database migrations, and program rollback does not undo them. See the source release [upgrade notes](https://github.com/shenzhui007/notesnook-local-mcp/blob/v0.1.47/docs/upgrade-0.1.47.md) and [validation record](https://github.com/shenzhui007/notesnook-local-mcp/blob/v0.1.47/VALIDATION.md).
