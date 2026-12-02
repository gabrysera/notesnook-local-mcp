# Notesnook Local MCP Bridge 0.1.47

Unofficial experimental Linux x64 Codex desktop plugin. This is a local MCP bridge, not an extension installed inside Notesnook.

Keep this complete directory at a permanent location. Read [INSTALL.md](INSTALL.md) and [PRIVACY.md](PRIVACY.md) first. Start with an isolated test account.

```sh
sh ./install.sh --check
sh ./install.sh --install
sh ./install.sh --verify
```

Run each step only after the previous one succeeds. The installer prints the installed setup-local.sh path. Enter credentials locally and select notebook access. Credentials and unlock keys must never be entered in chat. Note content returned by tools goes to the AI provider you choose.

The source release contains the full documentation, GPL license and build instructions. [Third-party notices](THIRD_PARTY_NOTICES.md) describe matching source material. Package details are in DELIVERY.json, RELEASE.json and plugins/notesnook-desktop-local/BUILD.json.

Verify 0.1.47, the expected build ID and 19 tools in a new connection. Installation checks do not prove account login, MFA, official sync stability, arbitrary client rendering or key migration. The package has not received an independent security audit.

For local diagnostics run sh plugins/notesnook-desktop-local/diagnose.sh --json. Additional backup and limitation documents are in that plugin directory. Reports are never uploaded automatically. Preserve existing profiles, keys, locks and recovery records.

## 0.1.47 validation and migration notice

This English prerelease was built without rerunning regression, installation or live-account tests. Artifact integrity checks do not prove sync reliability. Existing profiles require a pre-upgrade backup: the newer core includes database migrations, and program rollback does not undo them. See the source release [upgrade notes](https://github.com/shenzhui007/notesnook-local-mcp/blob/v0.1.47/docs/upgrade-0.1.47.md) and [validation record](https://github.com/shenzhui007/notesnook-local-mcp/blob/v0.1.47/VALIDATION.md).
