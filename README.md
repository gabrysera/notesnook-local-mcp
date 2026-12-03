# Notesnook local access

Experimental Linux x64 integration for **trusted local scripts** (including scripts written by Codex CLI). Based on the upstream Notesnook Local MCP Bridge, but this branch has no MCP protocol, tool registry, plugin distribution or AI dependency. The original fork branches remain available. GPL-3.0-or-later.

## Install and verify
Requires Linux x64, Node 18+ for bootstrap, npm, Git, Python 3, make, C++ compiler, flock and an available Linux Secret Service (e.g. GNOME Keyring). Review the source and pinned dependencies before executing. Run locally:

```sh
sh scripts/setup.sh --check
sh scripts/setup.sh --prepare
npm run verify
```

Preparation builds the pinned official Notesnook core (8.1.3, commit 642b3cc091378db0073e1e8222aa109d7c840247) and Node 22.20.0. Never rebuild native modules with a different Node ABI. No account is opened during these tests.

## Sign in once
First use a separate test account; this fork is unaudited and live sync has not been verified. Run:

```sh
sh setup-local.sh
```

Enter the email, password and MFA code yourself in the local browser page. Sync, choose a notebook selection and save it. Close the setup page. The existing encrypted profile and keyring format are retained, so an existing compatible profile can be reused; no reset or plaintext key storage. See [profile backups](docs/profile-backup.md). Default profile: `~/.local/share/notesnook-desktop-plugin/profile` (or XDG_DATA_HOME). Set an absolute NOTESNOOK_PROFILE_DIR before both setup and scripts to use a separate profile. Never disclose credentials or the local setup URL.

```sh
npm run status
```

This checks local sign-in and saved scope; it is not proof of live sync.

## Use directly from code
Create a TypeScript script in the ignored `local-scripts/` directory. For example, `local-scripts/list.ts`:

```ts
import {withNotesnook} from '../src/local-access.js';

await withNotesnook(async ({db, scope, sync, assertNotebook}) => {
  await sync();
  for (const id of scope.notebookIds) {
    assertNotebook(id);
    const notes = await db.relations.from({id,type:'notebook'},'note')
      .selector.fields(['id','title','dateCreated']).items();
    console.log(notes.map(n=>({id:n.id,title:n.title,dateCreated:n.dateCreated})));
  }
});
```

```sh
npm run run -- local-scripts/list.ts
```

The helper unlocks the encrypted local profile through the system keyring, validates sign-in and saved scope, provides the official core and closes it even on failure. Sync is explicit; scripts should call it before inspecting data and again after explicitly approved writes. Use official collection APIs and atomic transactions for writes; never directly mutate official application SQLite files. The inherited encrypted operation-store compatibility layer is retained, not an MCP runtime.

## Codex
Run `codex` inside the checkout and ask it to inspect AGENTS.md, write a local script and execute it using the pinned runtime. No MCP configuration is needed.

**Security boundary:** this intentionally exposes the raw core to trusted code. The notebook selection and assertNotebook helper are advisory for scripts, not enforced account permissions. Raw access can read or change any synced account data. Notesnook synchronization can download account-wide data. Codex may also access other local files if permitted; scripts and output may be sent to an AI provider. Ask for minimal fields, inspect a preview and approve writes yourself. Never print or upload keys, tokens, database files or private notes. Use an independent backup and a test account before production data.
