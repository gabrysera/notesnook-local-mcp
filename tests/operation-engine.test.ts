import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openCore as sourceOpenCore} from '../src/core.js';
import {pathToFileURL} from 'node:url';
import {OperationEngine as SourceEngine} from '../src/operation-engine.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const openCore:typeof sourceOpenCore=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/core.ts')).href)).openCore:sourceOpenCore;
const OperationEngine:typeof SourceEngine=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/operation-engine.ts')).href)).OperationEngine:SourceEngine;
test('actual SQLite rollback covers official nested writes, tags, notebook links and eager caches',async()=>{
 const core=await openCore('isolated atomic rollback passphrase',await mkdtemp(path.join(tmpdir(),'nn-atomic-'))),db=core.db;
 try{
  const a=await db.notebooks.add({title:'A'}),b=await db.notebooks.add({title:'B'}),id=await db.notes.add({title:'Original'});await db.notes.addToNotebook(a,id);
  await assert.rejects(core.atomic(async()=>{await db.notes.add({id,title:'Changed'});await db.notes.removeFromNotebook(a,id);await db.notes.addToNotebook(b,id);await db.notes.archive(true,id);await db.notes.moveToTrash(id);throw new Error('Injected failure');}),/Injected failure/);
  assert.equal((await db.notes.note(id)).title,'Original');assert.equal(await db.notes.exists(id),true);assert.equal(db.trash.cache.notes.includes(id),false);assert.equal(db.notes.cache.archived.includes(id),false);
  assert.deepEqual((await db.relations.to({id,type:'note'},'notebook').get()).map((r:any)=>r.fromId),[a]);
 }finally{await core.close();}
});
test('SQL receipt and local change commit together; interrupted file state can be reconciled without replay',async()=>{
 const core=await openCore('isolated durable receipt passphrase',await mkdtemp(path.join(tmpdir(),'nn-receipt-'))),db=core.db,engine=new OperationEngine(core);
 try{
  const id=await db.notes.add({title:'Original'}),p={id:'test',status:'preview',createdAt:Date.now()};await engine.begin('plan:test',p,true);
  await engine.unit('plan:test',id,async()=>{await db.notes.add({id,title:'Committed'});return {title:'Committed'};});
  // Simulate loss of post-commit file update, leaving durable executing intent.
  const disk=structuredClone(await core.storage.read('plan:test'));assert.equal(disk.status,'executing');assert.equal((await engine.inspect('test')).reconciliationRequired,true);
  await engine.reconcile('plan:test',disk,async rs=>{assert.equal(rs.length,1);assert.equal(rs[0].result.title,'Committed');});assert.equal(disk.status,'consumed');
  await assert.rejects(engine.unit('plan:test',id,async()=>{await db.notes.add({id,title:'Duplicate'});return {};}),/already committed|consumed/);assert.equal((await db.notes.note(id)).title,'Committed');
 }finally{await core.close();}
});

import {Bridge as SourceBridge} from '../src/bridge.js';
const Bridge:typeof SourceBridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:SourceBridge;
import {spawnSync} from 'node:child_process';
import {rmdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
test('per-note failure rolls back title and tag changes and still permits other confirmed batch units',async()=>{
 const core=await openCore('isolated batch rollback passphrase',await mkdtemp(path.join(tmpdir(),'nn-batch-'))),b=new Bridge(core,true),db=core.db;
 try{
  const book=await db.notebooks.add({title:'A'}),one=await db.notes.add({title:'One'}),two=await db.notes.add({title:'Two'});await db.notes.addToNotebook(book,one,two);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  const p=await b.preview([{id:one,title:'Changed',tags:['Injected']},{id:two,title:'Success'}]);const add=db.tags.add.bind(db.tags);db.tags.add=async()=>{throw new Error('Injected tag failure');};
  const r=await b.apply(p.planId,true);db.tags.add=add;assert.equal(r.results[0].status,'rolled-back');assert.equal(r.results[0].fingerprint,undefined);assert.equal(r.results[1].status,'saved-locally');assert.equal(r.results[1].fingerprint,(await b.read(two)).fingerprint);assert.equal(r.results[1].fingerprintScope,'local-commit');assert.equal((await db.notes.note(one)).title,'One');assert.equal((await db.notes.note(two)).title,'Success');
  const undo=await b.recoveryPreview(p.planId);assert.equal(undo.changes.length,1);const restored=await b.apply(undo.planId,true);assert.equal(restored.results[0].status,'saved-locally');assert.equal(restored.results[0].fingerprint,(await b.read(two)).fingerprint);assert.notEqual(restored.results[0].fingerprint,r.results[1].fingerprint);assert.equal((await db.notes.note(two)).title,'Two');
 }finally{await core.close();}
});
for(const mode of ['mid-transaction','after-commit'])test('actual process exit '+mode+' is classified from atomic receipts without replay',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-process-crash-'));let core=await openCore('isolated crash passphrase',dir),b=new Bridge(core,true);let id:string,planId:string;
 try{
  const book=await core.db.notebooks.add({title:'A'});id=await core.db.notes.add({title:'Original'});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});planId=(await b.preview([{id,title:'Committed'}])).planId;
 }finally{await core.close();}
 const child=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs',fileURLToPath(new URL('./fixtures/operation-crash.ts',import.meta.url)),dir,planId,mode],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:{...process.env,NODE_ENV:'test'},timeout:15000});
 assert.equal(child.status,mode==='mid-transaction'?74:73);
 // Reopen through production identity verification; no test removes the lock.

 core=await openCore('isolated crash passphrase',dir);b=new Bridge(core,true);
 try{
  const status=await b.operationStatus(planId);assert.equal(status.status,'executing');assert.equal(status.localCommittedUnits.length,mode==='after-commit'?1:0);await assert.rejects(b.apply(planId,true),/consumed/);
  if(mode==='after-commit'){
   assert.equal((await b.read(id)).note.title,'Committed');const undo=await b.recoveryPreview(planId);await b.apply(undo.planId,true);assert.equal((await b.read(id)).note.title,'Original');
  }else{assert.equal((await b.read(id)).note.title,'Original');await assert.rejects(b.recoveryPreview(planId),/unavailable/);assert.equal((await b.operationStatus(planId)).enginePhase,'no-local-commit');}
 }finally{await core.close();}
});

test('notebook SQL commit with failed authorization file write reconciles once, never over changed authorization',async()=>{
 const core=await openCore('isolated scope reconciliation passphrase',await mkdtemp(path.join(tmpdir(),'nn-auth-receipt-'))),b=new Bridge(core,true);
 try{
  const root=await core.db.notebooks.add({title:'Root'});await core.storage.write('bridge-config',{testOnly:true,notebookIds:[root],loginSyncPassedAt:Date.now(),allowNotebookManagement:true});
  for(const scopeChanged of [false,true]){
   const p=await b.notebooksPreview([{action:'create',title:'Created'}]),id=p.changes[0].id,write=core.storage.write.bind(core.storage);let injected=false;
   core.storage.write=async(key:string,value:any)=>{if(key==='bridge-config'&&!injected){injected=true;throw new Error('Injected disk failure');}return write(key,value);};
   const result=await b.notebooksApply(p.planId,true);core.storage.write=write;assert.equal(result.syncCompleted,false);assert.equal((await b.operationStatus(p.planId)).localCommittedUnits.length,1);assert(!((await b.config()).notebookIds.includes(id)));
   if(scopeChanged){await core.storage.write('bridge-config',{...await b.config(),allowUnfiled:true});await assert.rejects(b.notebooksRecoveryPreview(p.planId),/Authorization changed/);assert(!((await b.config()).notebookIds.includes(id)));}
   else{const undo=await b.notebooksRecoveryPreview(p.planId);assert((await b.config()).notebookIds.includes(id));await b.notebooksApply(undo.planId,true);assert(!(await b.config()).notebookIds.includes(id));}
  }
 }finally{await core.close();}
});
test('creation and notebook trash reconcile committed receipts after losing final file completion',async()=>{
 const core=await openCore('isolated completion reconciliation passphrase',await mkdtemp(path.join(tmpdir(),'nn-completion-'))),b=new Bridge(core,true);
 try{
  const root=await core.db.notebooks.add({title:'Root'});await core.storage.write('bridge-config',{testOnly:true,notebookIds:[root],loginSyncPassedAt:Date.now(),allowNotebookManagement:true});
  const p=await b.createPreview({title:'Created',text:'Keep',notebookIds:[root]}),write=core.storage.write.bind(core.storage);let intent:any;
  core.storage.write=async(k:string,v:any)=>{if(k==='create-plan:'+p.planId){if(v.status==='executing')intent=structuredClone(v);if(v.status==='consumed')throw new Error('Injected completion failure');}return write(k,v);};
  await assert.rejects(b.createApply(p.planId,true));core.storage.write=write;await write('create-plan:'+p.planId,intent);
  const undo=await b.createRecoveryPreview(p.planId);await b.createApply(undo.planId,true);await assert.rejects(b.read(p.noteId));
  const trash=await b.notebooksPreview([{action:'trash',id:root}]);intent=null;
  core.storage.write=async(k:string,v:any)=>{if(k==='notebook-trash:'+trash.planId){if(v.status==='executing')intent=structuredClone(v);if(v.status==='consumed')throw new Error('Injected completion failure');}return write(k,v);};
  await assert.rejects(b.notebooksApply(trash.planId,true));core.storage.write=write;await write('notebook-trash:'+trash.planId,intent);
  const restore=await b.notebooksRecoveryPreview(trash.planId);await b.notebooksApply(restore.planId,true);assert((await b.notebooks()).some((n:any)=>n.id===root));
 }finally{await core.close();}
});

test('failure writing the SQL commit receipt rolls back the data write too',async()=>{
 const core=await openCore('isolated receipt failure passphrase',await mkdtemp(path.join(tmpdir(),'nn-receipt-failure-'))),e=new OperationEngine(core);
 try{
  const id=await core.db.notes.add({title:'Before'}),p={id:'receipt-failure',status:'preview',createdAt:Date.now()};await e.begin('plan:receipt-failure',p,true);
  await assert.rejects(e.unit('plan:receipt-failure',id,async()=>{await core.db.notes.add({id,title:'Must roll back'});await core.db.sql().schema.dropTable('bridge_operation_receipts').execute();return {};}));
  assert.equal((await core.db.notes.note(id)).title,'Before');assert.equal((await e.receipts('plan:receipt-failure')).length,0);
 }finally{await core.close();}
});
test('legacy completed plans recover normally while legacy executing plans remain unknown',async()=>{
 const core=await openCore('isolated legacy recovery passphrase',await mkdtemp(path.join(tmpdir(),'nn-legacy-'))),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'A'}),id=await core.db.notes.add({title:'Before'});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  const p=await b.preview([{id,title:'After'}]);await b.apply(p.planId,true);const saved=await core.storage.read('plan:'+p.planId);delete saved.engine;await core.storage.write('plan:'+p.planId,saved);
  const undo=await b.recoveryPreview(p.planId);await b.apply(undo.planId,true);assert.equal((await b.read(id)).note.title,'Before');
  saved.status='executing';await core.storage.write('plan:'+p.planId,saved);assert.equal((await b.operationStatus(p.planId)).legacyOutcomeUnknown,true);await assert.rejects(b.recoveryPreview(p.planId),/unavailable/);
 }finally{await core.close();}
});

test('notebook subtree trash rollback rebuilds caches and preserves full hierarchy',async()=>{
 const core=await openCore('isolated subtree rollback passphrase',await mkdtemp(path.join(tmpdir(),'nn-subtree-rollback-'))),db=core.db;
 try{
  const root=await db.notebooks.add({title:'Root'}),child=await db.notebooks.add({title:'Child'});await db.relations.add({id:root,type:'notebook'},{id:child,type:'notebook'});
  await assert.rejects(core.atomic(async()=>{await db.notebooks.moveToTrash(root);throw new Error('Injected subtree failure');}),/Injected subtree/);
  assert.equal(await db.notebooks.exists(root),true);assert.equal(await db.notebooks.exists(child),true);assert.equal(await db.notebooks.parentId(child),root);assert.equal(db.trash.cache.notebooks.length,0);
 }finally{await core.close();}
});

test('missing receipt table is not silently recreated or classified as no commit',async()=>{
 const core=await openCore('isolated missing receipt passphrase',await mkdtemp(path.join(tmpdir(),'nn-missing-journal-'))),e=new OperationEngine(core);
 try{
  const p={id:'missing',status:'preview',createdAt:Date.now()};await e.begin('plan:missing',p,true);await core.db.sql().schema.dropTable('bridge_operation_receipts').execute();
  await assert.rejects(e.inspect('missing'),/journal is unavailable/);assert.equal((await core.storage.read('plan:missing')).status,'executing');
 }finally{await core.close();}
});
test('closing an already closed core cannot release or rewrite a subsequent session',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-close-owner-')),pass='isolated close ownership passphrase',first=await openCore(pass,dir);
 await first.close();const second=await openCore(pass,dir);
 try{await second.storage.write('close-fixture','new');await first.close();await assert.rejects(openCore(pass,dir),(e:any)=>e.code==='PROFILE_BUSY');assert.equal(await second.storage.read('close-fixture'),'new');}finally{await second.close();}
});
