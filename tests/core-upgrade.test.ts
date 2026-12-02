import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {projectRoot} from '../scripts/project-runtime.mjs';
import {backupProfile,restoreProfile,verifyProfileBackup} from '../src/profile-backup.js';
const previous=process.env.NOTESNOOK_TEST_PREVIOUS_PACKAGE;
const current=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE?path.join(process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,'runtime'):projectRoot;
for(const kind of ['notes','trash','trash-preview'])test('previous-core migration preserves '+kind+' through recovery, restart and backup restoration',{skip:!previous},async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'nn-cross-core-')),profile=path.join(root,'profile'),manifest=path.join(root,'fixture.json');
 const run=(runtime:string,mode:string,dir=profile)=>{
  const r=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs',fileURLToPath(new URL('./fixtures/core-migration.ts',import.meta.url)),runtime,mode,dir,manifest,kind],{cwd:projectRoot,env:{...process.env,NODE_ENV:'test'},encoding:'utf8',timeout:30000});
  assert.equal(r.status,0,mode+': '+r.stderr);assert.match(r.stdout,/passed/);
 };
 run(path.join(previous!,'runtime'),'create');
 const backup=path.join(root,'backup');await backupProfile(profile,backup);await verifyProfileBackup(backup);
 run(current,'migrate');run(current,'reopen');
 const restored=path.join(root,'restored');await restoreProfile(backup,restored);run(path.join(previous!,'runtime'),'baseline',restored);
});
