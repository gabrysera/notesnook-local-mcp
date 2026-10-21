import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {toolCatalog,fullTools,readonlyTools} from '../src/tool-catalog.mjs';
import {makeMcp} from '../src/mcp.js';
import {createPrivateConnection} from '../scripts/private-connection.mjs';
import {createPrivateReadonlyMcp} from '../scripts/private-readonly-mcp.mjs';
import {newOperationPlan,validateOperationPlan} from '../src/operation-contract.js';
import {diagnosticRequest,atStage} from '../src/diagnostics.js';
import {portableSchema} from '../scripts/private-tool-contract.mjs';
import {sourceIdentity} from '../scripts/build-identity.mjs';
import {openCore} from '../src/core.js';

test('actual local and private tool catalogs agree; full mode preserves actual body schemas',async()=>{
 const local=makeMcp({} as any),upstream=new Client({name:'catalog-source',version:'1'}),[lt,ut]=InMemoryTransport.createLinkedPair();
 await local.connect(lt);await upstream.connect(ut);
 const relay=await createPrivateConnection(upstream,{mode:'full'}),client=new Client({name:'catalog-client',version:'1'}),[rt,ct]=InMemoryTransport.createLinkedPair();
 try{
  await relay.connect(rt);await client.connect(ct);
  const direct=(await upstream.listTools()).tools,remote=(await client.listTools()).tools;
  assert.deepEqual(direct.map(t=>t.name),toolCatalog.map(t=>t.name));assert.deepEqual(remote.map(t=>t.name),fullTools);assert.equal(new Set(fullTools).size,19);assert.equal(readonlyTools.length,6);
  const before:any=direct.find(t=>t.name==='notes_preview'),after:any=remote.find(t=>t.name==='notes_preview');
  assert.deepEqual(after.inputSchema,portableSchema(before.inputSchema));assert(after.description.length<=1024);
  for(const name of ['notes_apply','notes_create_apply','notes_notebooks_apply'])assert(!remote.find(t=>t.name===name)!.description!.includes('Human confirmation is required for a batch'));
 }finally{await client.close();await relay.close();await upstream.close();await local.close();}
});
test('connection rejects invalid or ambiguous modes before discovering upstream tools',async()=>{
 const upstream={listTools:async()=>{throw Error('must not discover');}};
 await assert.rejects(createPrivateConnection(upstream,{mode:'unknown'}),/INVALID_CONNECTION_MODE/);
 await assert.rejects(createPrivateReadonlyMcp(upstream,{fullAccess:true,metadataWrites:true}),/AMBIGUOUS_CONNECTION_MODE/);
 await assert.rejects(createPrivateReadonlyMcp(upstream,{mode:'full'}),/AMBIGUOUS_CONNECTION_MODE/);
});
test('versioned persisted plans reject malformed/cross-kind/future data while legacy records remain readable',async()=>{
 const core=await openCore('isolated versioned operation contract',await mkdtemp(path.join(tmpdir(),'nn-contract-')));
 try{
  const plan=newOperationPlan('create-undo',{id:'synthetic',createdAt:Date.now(),status:'preview',noteId:'note',fingerprint:'a'.repeat(64)});
  await core.storage.write('create-undo:synthetic',plan);assert.deepEqual(await core.storage.read('create-undo:synthetic'),plan);
  for(const invalid of [{...plan,recordVersion:2},{...plan,createdAt:'bad'},{...plan,operationKind:'plan'}])await assert.rejects(core.storage.write('create-undo:invalid',invalid),/unsupported/);
  assert.throws(()=>validateOperationPlan('plan:synthetic',plan),/unsupported/);
  const legacy={status:'consumed',createdAt:Date.now(),oldShape:true};await core.storage.write('plan:legacy',legacy);assert.deepEqual(await core.storage.read('plan:legacy'),legacy);
  // A syntactically valid write with a later corrupted row must fail closed on read too.
  const {createHash}=await import('node:crypto');const bad=JSON.stringify({...plan,recordVersion:99});
  await core.db.sql().updateTable('bridge_operation_records').set({payload:bad,payloadHash:createHash('sha256').update(bad).digest('hex'),bytes:Buffer.byteLength(bad)}).where('key','=','create-undo:synthetic').execute();
  await assert.rejects(core.storage.read('create-undo:synthetic'),/integrity/);
 }finally{await core.close();}
});
test('stage timing aggregates bounded counts without retaining arguments or note data',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-timing-'));
 await diagnosticRequest(dir,'synthetic',async()=>{await atStage('OFFICIAL_SYNC',async()=>{await atStage('READ_CONTENT',async()=>'PRIVATE_NOTE');});await atStage('OFFICIAL_SYNC',async()=>{});});
 const text=await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8'),row=JSON.parse(text);
 assert.equal(row.stageTimings.OFFICIAL_SYNC.count,2);assert.equal(row.stageTimings.READ_CONTENT.count,1);assert(row.stageTimings.OFFICIAL_SYNC.durationMs>=0);assert(!text.includes('PRIVATE_NOTE'));assert(row.timingMeaning.includes('overlap'));
});
test('build identity changes with source and excludes account data',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-build-id-'));
 for(const folder of ['src','scripts','plugin-source','patches','tests','docs','.local'])await mkdir(path.join(dir,folder));
 for(const file of ['package.json','package-lock.json','docs/linux-install.md','src/synthetic.ts'])await writeFile(path.join(dir,file),'fixture');
 const first=await sourceIdentity(dir);await writeFile(path.join(dir,'.local/private-account'),'PRIVATE_CREDENTIAL');assert.deepEqual(await sourceIdentity(dir),first);
 await writeFile(path.join(dir,'src/synthetic.ts'),'changed');assert.notEqual((await sourceIdentity(dir)).sourceDigest,first.sourceDigest);
});

test('verified activation retains old package, rejects tampering and rolls back without deleting either build',async()=>{
 const {activateRelease,rollbackActivation}=await import('../scripts/activate-desktop.mjs'),{packageIdentity}=await import('../scripts/build-identity.mjs');
 const root=await mkdtemp(path.join(tmpdir(),'nn-activation-'));
 for(const folder of ['src','scripts','plugin-source','patches','tests','docs'])await mkdir(path.join(root,folder));
 for(const file of ['package.json','package-lock.json','docs/linux-install.md'])await writeFile(path.join(root,file),'fixture');
 const source=await sourceIdentity(root),candidate=path.join(root,'candidate'),active=path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local');
 await mkdir(candidate);await mkdir(active,{recursive:true});await writeFile(path.join(active,'old-marker'),'old');
 const build={buildId:'synthetic-build',sourceDigest:source.sourceDigest};await writeFile(path.join(candidate,'BUILD.json'),JSON.stringify(build));await writeFile(path.join(candidate,'payload'),'new');
 const record={...build,state:'verified',package:candidate,packageDigest:await packageIdentity(candidate)},file=path.join(root,'RELEASE.json');await writeFile(file,JSON.stringify(record));
 await writeFile(path.join(candidate,'payload'),'tampered');await assert.rejects(activateRelease(file,{root}),/VERIFICATION_MISMATCH/);assert.equal(await readFile(path.join(active,'old-marker'),'utf8'),'old');
 await writeFile(path.join(candidate,'payload'),'new');const result=await activateRelease(file,{root});assert.equal(await readFile(path.join(active,'payload'),'utf8'),'new');assert.equal(await readFile(path.join(result.backup!,'old-marker'),'utf8'),'old');
 const restored=await rollbackActivation(result.activationRecord,{root});assert.equal(restored.state,'rolled-back');assert.equal(await readFile(path.join(active,'old-marker'),'utf8'),'old');assert.equal(await readFile(path.join(restored.replacedBuild,'payload'),'utf8'),'new');
});
