import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openCore } from '../src/core.js';

test('official sync connection dependency construction, without login or network', async () => {
  const core = await openCore('isolated sync dependency passphrase', await mkdtemp(path.join(tmpdir(), 'nn-sync-deps-')));
  try { await (core.db.syncer.sync as any).createConnection({ type: 'fetch' }); }
  finally { await core.close(); }
});

test('packaged sync connection includes forced npm dependencies with builtin-like names', { skip: !process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE }, async () => {
  const bundle = process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
  const code = `import {openCore} from './runtime/src/core.ts'; import {mkdtemp} from 'node:fs/promises'; import {tmpdir} from 'node:os'; import path from 'node:path'; const c=await openCore('isolated packaged sync dependency test',await mkdtemp(path.join(tmpdir(),'nn-pack-sync-deps-'))); try {await c.db.syncer.sync.createConnection({type:'fetch'}); console.log('ISOLATED_SYNC_CONSTRUCTION_PASSED');}finally{await c.close();} process.exit();`;
  const { stdout } = await promisify(execFile)(path.join(bundle, 'runtime/tooling/node_modules/node/bin/node'), ['--no-global-search-paths', '--import', './runtime/node_modules/tsx/dist/loader.mjs', '--input-type=module', '-e', code], { cwd: bundle, timeout: 30000 });
  assert.match(stdout, /ISOLATED_SYNC_CONSTRUCTION_PASSED/);
});
