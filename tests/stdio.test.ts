import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, access, readFile, cp, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes,randomUUID,scryptSync } from 'node:crypto';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openCore,Storage } from '../src/core.js';
import { rememberProfile, keyringSettings, keyringRequest } from '../src/keyring.js';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
function connection(dir: string, bundle?: string) {
  const command = bundle ? path.join(bundle, 'runtime/tooling/node_modules/node/bin/node') : process.execPath;
  const args = bundle ? [path.join(bundle, 'launch.mjs')] : [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'src/stdio.ts')];
  const env = { ...process.env, NODE_ENV: 'test', NOTESNOOK_PROFILE_DIR: dir, NOTESNOOK_ISOLATED_OFFLINE: '1', NOTESNOOK_RUNTIME_ROOT:path.join(dir,'runtime-cache-test') };
  // Match a desktop host that omits session-bus environment variables.
  delete env['DBUS_SESSION_BUS_ADDRESS'];
  delete env['XDG_RUNTIME_DIR'];
  const transport = new StdioClientTransport({ command, args, cwd: bundle || root, stderr: 'pipe', env });
  const client = new Client({ name: 'isolated-desktop-test', version: '1' });
  return { client, transport };
}
test('stdio discovers nineteen tools without HTTP or terminal prompts and refuses an unconfigured profile', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nn-stdio-empty-'));
  const { client, transport } = connection(dir);
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, 19);
    assert(tools.every(t => (t._meta as any)?.securitySchemes?.[0]?.type === 'noauth'));
    const refused = await client.callTool({ name: 'notes_notebooks', arguments: {} });
    assert.equal(refused.isError, true);
    assert.match((refused.content as any)[0].text, /Desktop setup required/);
    await assert.rejects(access(path.join(dir, 'salt')));
    const row=JSON.parse((await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8')).trim());assert.equal(row.stage,'CHECK_LOCAL_PROFILE');assert.equal(row.failures[0].code,'ENOENT');assert((refused.content as any).some((c:any)=>c.text?.includes(row.requestId)));
    assert(!JSON.stringify(row).includes(dir));
    const status=await client.callTool({name:'notes_status',arguments:{}});assert.equal(status.isError,undefined);const info=JSON.parse((status.content as any)[0].text);assert.equal(info.localProfileExists,false);assert.equal(info.accountSession,'not-checked');await assert.rejects(access(path.join(dir,'salt')));
  } finally { await client.close(); }
});

test('stdio real system keyring + official core isolated read, write, recovery and clean shutdown', { skip: process.env.NOTESNOOK_TEST_SYSTEM_KEYRING !== '1' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nn-stdio-live-keyring-'));
  const secret = randomBytes(32).toString('base64url');
  // Build the synthetic baseline with the oldest core, then migrate forward.
  // Never reopen a newly migrated profile with the previous program version.
  const previous=process.env.NOTESNOOK_TEST_PREVIOUS_PACKAGE;
  const baselineOpen=previous?(await import(pathToFileURL(path.join(previous,'runtime/src/core.ts')).href)).openCore:openCore;
  const core = await baselineOpen(secret, dir);
  let id: string, book: string;
  try {
    book = await core.db.notebooks.add({ title: 'Isolated desktop scope' });
    id = await core.db.notes.add({ title: 'Desktop dummy', content: { type: 'tiptap', data: '<p>Desktop isolated text.</p>' } });
    await core.db.notes.addToNotebook(book, id);
    await core.storage.write('bridge-config', { testOnly: true, notebookIds: [book], loginSyncPassedAt: Date.now() });
  } finally { await core.close(); }
  await rememberProfile(dir, secret);
  const connections = [...(previous ? [previous] : []),undefined, ...(process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE ? [process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE] : [])];
  try {
    for (const originalBundle of connections) {
      const legacyId=randomUUID(),legacyKey='plan:'+legacyId,localKey=scryptSync(secret,await readFile(path.join(dir,'salt')),32),legacyStorage=new Storage(dir,localKey);await legacyStorage.load();legacyStorage.values[legacyKey]={id:legacyId,status:'preview',createdAt:Date.now()-10*86400000,items:[]};await legacyStorage.save();localKey.fill(0);
      let bundle=originalBundle;
      if(bundle&&process.env.NOTESNOOK_TEST_UPGRADE==='1'){bundle=path.join(dir,'disposable-install');await cp(originalBundle,bundle,{recursive:true});}
      const { client, transport } = connection(dir, bundle);
      try {
        await client.connect(transport);
        assert.equal((await client.listTools()).tools.length, 19);
        if(originalBundle){const expected=JSON.parse(await readFile(path.join(originalBundle,'plugin.json'),'utf8')).version;const status=await client.callTool({name:'notes_status',arguments:{}});assert.equal(JSON.parse((status.content as any)[0].text).pluginVersion,expected);}
        // Keep a second MCP session alive against the same isolated profile.
        // Neither idle session may monopolize the encrypted database.
        const second = connection(dir, bundle);
        try {
          await second.client.connect(second.transport);
          if(bundle&&process.env.NOTESNOOK_TEST_UPGRADE==='1'){await rm(bundle,{recursive:true});const status=await client.callTool({name:'notes_status',arguments:{}});const info=JSON.parse((status.content as any)[0].text);assert.equal(info.runtimeMode,'persistent-snapshot');assert.equal(info.sourcePackageAvailable,false);assert.equal(info.updateDetected,true);}
          const firstRead = await client.callTool({ name: 'notes_notebooks', arguments: {} });
          assert.equal(firstRead.isError, undefined);
          await assert.rejects(access(path.join(dir, 'process.lock')));
          const both = await Promise.all([
            client.callTool({ name: 'notes_read', arguments: { id } }),
            second.client.callTool({ name: 'notes_read', arguments: { id } })
          ]);
          assert(both.every(r => !r.isError), JSON.stringify(both));
          await assert.rejects(access(path.join(dir, 'process.lock')));
          // A refused operation must also release the profile.
          const refused = await second.client.callTool({ name: 'notes_read', arguments: { id: 'nonexistent-isolated-note' } });
          assert.equal(refused.isError, true);
          await assert.rejects(access(path.join(dir, 'process.lock')));
        } finally { await second.client.close(); }
        const call = async (name: string, args: any) => {
          const result = await client.callTool({ name, arguments: args });
          assert.equal(result.isError, undefined, JSON.stringify(result.content));
          return JSON.parse((result.content as any)[0].text);
        };
        assert.equal((await call('notes_notebooks', {}))[0].id, book);
        assert.equal((await call('notes_search', {}))[0].id, id);
        assert.equal((await call('notes_read', { id })).note.title, 'Desktop dummy');
        const readWithBlocks=await call('notes_read',{id,includeBlocks:true});assert(readWithBlocks.blockInventory.blocks.length);assert.equal(readWithBlocks.blockInventory.fingerprint,readWithBlocks.fingerprint);
        const blockInventory=await call('notes_blocks',{id,expectedFingerprint:readWithBlocks.fingerprint});assert(blockInventory.blocks.length);assert(blockInventory.readConsistency.includes('remote sync not run'));
        const initialBody=(await call('notes_read',{id})).content.data;
        const bodyPreview=await call('notes_preview',{changes:[{id,richText:{expectedFingerprint:blockInventory.fingerprint,blockEdits:[{action:'replace',blockId:blockInventory.blocks[0].blockId,blocks:[{type:'paragraph',runs:[{text:'Desktop structured replacement',bold:true}]}]}]}}]});
        assert.equal((await call('notes_apply',{planId:bodyPreview.planId,confirmed:true})).results[0].status,'saved-locally');
        assert((await call('notes_read',{id})).content.data.includes('<strong>Desktop structured replacement</strong>'));
        const bodyUndo=await call('notes_recovery_preview',{planId:bodyPreview.planId});await call('notes_apply',{planId:bodyUndo.planId,confirmed:true});assert.equal((await call('notes_read',{id})).content.data,initialBody);
        const preview = await call('notes_preview', { changes: [{ id, title: 'Desktop renamed' }] });
        const saved = await call('notes_apply', { planId: preview.planId, confirmed: true });
        assert.equal(saved.syncCompleted, false);
        assert.equal(saved.results[0].status, 'saved-locally');
        const operation=await call('notes_operation_status',{planId:preview.planId});assert.equal(operation.receiptTrackingAvailable,true);assert(operation.localCommittedUnits.includes(id));assert.equal(operation.enginePhase,'sync-pending');
        const recovery = await call('notes_recovery_preview', { planId: preview.planId });
        await call('notes_apply', { planId: recovery.planId, confirmed: true });
        assert.equal((await call('notes_read', { id })).note.title, 'Desktop dummy');
        const richCreate=await call('notes_create_preview',{title:'Isolated rich note',notebookIds:[book],document:{blocks:[{type:'heading',level:2,runs:[{text:'Rich title'}]},{type:'paragraph',runs:[{text:'Link',link:{href:'https://example.test'}},{tex:'x_1'}]},{type:'formula',tex:'x^2'},{type:'bulletList',items:[{runs:[{text:'Item'}]}]},{type:'table',rows:[{cells:[{runs:[{text:'Cell'}]}]}]}]}});
        const created=await call('notes_create_apply',{planId:richCreate.planId,confirmed:true});assert.equal(created.status,'saved-locally');
        const createdRead=await call('notes_read',{id:created.id,includeBlocks:true});assert.equal(createdRead.content.data,richCreate.after.body);
        const formula=createdRead.blockInventory.blocks.find((r:any)=>r.kind==='formula'&&r.type==='div');
        const formulaPlan=await call('notes_preview',{changes:[{id:created.id,richText:{expectedFingerprint:createdRead.fingerprint,blockEdits:[{action:'formulaUpdate',blockId:formula.blockId,tex:'x^3'}]}}]});assert.equal((await call('notes_apply',{planId:formulaPlan.planId,confirmed:true})).results[0].status,'saved-locally');
        const formulaUndo=await call('notes_recovery_preview',{planId:formulaPlan.planId});assert.equal((await call('notes_apply',{planId:formulaUndo.planId,confirmed:true})).results[0].status,'saved-locally');
        const history=await call('notes_storage_status',{});assert.equal(history.recordBackend,'encrypted-sqlite');assert(history.expiredPreviews>=1);assert.equal((await call('notes_operation_status',{planId:legacyId})).status,'preview');
        const cleanup=await call('notes_storage_cleanup_preview',{minAgeDays:7});assert(!cleanup.candidates.some((c:any)=>c.recordId===legacyId));assert.equal(cleanup.candidates.length,0);assert.equal((await call('notes_operation_status',{planId:legacyId})).status,'preview');assert.equal((await call('notes_read',{id})).note.title,'Desktop dummy');assert.equal((await call('notes_operation_status',{planId:preview.planId})).status,'consumed');
        // A create-undo correctly refuses after any later modification, even a content undo.
        const untouched=await call('notes_create_preview',{title:'Untouched rich note',notebookIds:[book],document:{blocks:[{type:'formula',tex:'a^2'}]}});await call('notes_create_apply',{planId:untouched.planId,confirmed:true});const undoCreated=await call('notes_create_recovery_preview',{planId:untouched.planId});assert.equal((await call('notes_create_apply',{planId:undoCreated.planId,confirmed:true})).status,'trashed');
      } finally { await client.close(); }
      for (let n = 0; n < 30; n++) {
        try { await access(path.join(dir, 'process.lock')); await sleep(100); }
        catch { break; }
      }
      await assert.rejects(access(path.join(dir, 'process.lock')));
    }
  } finally {
    const settings = await keyringSettings(dir);
    await keyringRequest({ action: 'clear', profile: settings.profile });
    await rm(path.join(dir,'runtime-cache-test'),{recursive:true,force:true});
  }
});

test('installed launcher bootstraps an empty isolated Linux profile without global runtime or login', {skip:!process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE},async()=>{
 const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE!,dir=await mkdtemp(path.join(tmpdir(),'nn-installed-empty-'));
 const {client,transport}=connection(dir,bundle);
 try{
  await client.connect(transport);
  assert.equal((await client.listTools()).tools.length,19);
  const status=await client.callTool({name:'notes_status',arguments:{}});
  assert(!status.isError);const info=JSON.parse((status.content as any)[0].text);
  assert.equal(info.runtimeMode,'persistent-snapshot');assert.equal(info.localProfileExists,false);
  assert.equal(info.accountSession,'not-checked');assert.equal(info.sync,'not-run');
  const refused=await client.callTool({name:'notes_notebooks',arguments:{}});
  assert.equal(refused.isError,true);assert.match((refused.content as any)[0].text,/Desktop setup required/);
  for(const name of ['salt','storage.enc','process.lock'])await assert.rejects(access(path.join(dir,name)));
  const again=await client.callTool({name:'notes_status',arguments:{}});assert(!again.isError);
  assert.equal(JSON.parse((again.content as any)[0].text).localProfileExists,false);
  const detailed=await client.callTool({name:'notes_status',arguments:{includeRuntimeInventory:true}});
  assert(!detailed.isError);const detail=JSON.parse((detailed.content as any)[0].text);
  assert.equal(detail.runtimeStorage.inventory.cleanupPreview.executionSupported,false);
  assert.equal(detail.runtimeStorage.inventory.currentPointerVerified,true);
  assert.equal(detail.runtimeStorage.inventory.cleanupPreview.candidates.length,0);
  for(const name of ['salt','storage.enc','process.lock'])await assert.rejects(access(path.join(dir,name)));
  const pointer=JSON.parse(await readFile(path.join(dir,'runtime-cache-test/current.json'),'utf8'));
  assert.equal(pointer.version,info.pluginVersion);
 }finally{await client.close();await rm(path.join(dir,'runtime-cache-test'),{recursive:true,force:true});}
});
