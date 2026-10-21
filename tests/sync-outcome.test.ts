import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openCore as sourceOpenCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import {OperationEngine as SourceEngine} from '../src/operation-engine.js';
import * as sourceDiagnostics from '../src/diagnostics.js';
import {pathToFileURL} from 'node:url';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const openCore:typeof sourceOpenCore=bundle?(await load('core')).openCore:sourceOpenCore;
const Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const OperationEngine:typeof SourceEngine=bundle?(await load('operation-engine')).OperationEngine:SourceEngine;
const {diagnosticRequest,diagnosticSummary,sanitizedError}:typeof sourceDiagnostics=bundle?await load('diagnostics'):sourceDiagnostics;

test('sync false/throw always stops auto sync, restores logger and reports official stage',async()=>{
 for(const mode of ['false','throw']){
  let stops=0;const original=()=>{};
  const core:any={db:{user:{getUser:async()=>({})},syncer:{sync:{logger:{error:original},autoSync:{stop:()=>{stops++;}}}},sync:async()=>{if(mode==='throw')throw Object.assign(new Error('PRIVATE_TOKEN'),{code:'ECONNRESET'});return false;}}};
  const dir=await mkdtemp(path.join(tmpdir(),'nn-sync-stage-'));
  await diagnosticRequest(dir,'isolated',async()=>{
   await assert.rejects(new Bridge(core).sync());
   assert.equal(diagnosticSummary()?.stage,'OFFICIAL_SYNC');
   assert.equal(diagnosticSummary()?.code,mode==='false'?'OFFICIAL_SYNC_INCOMPLETE':'ECONNRESET');
  });
  assert.equal(stops,1);assert.equal(core.db.syncer.sync.logger.error,original);
  assert(!(await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8')).includes('PRIVATE_TOKEN'));
 }
});

test('post-commit sync failure is inspectable after reopen, never replays local write',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-sync-outcome-')),pass='isolated sync outcome passphrase';
 let core=await openCore(pass,dir);let id='';
 try{
  id=await core.db.notes.add({title:'Original'});const e=new OperationEngine(core),p={status:'preview',createdAt:Date.now()};
  await e.begin('plan:sync-outcome',p,true);
  await e.unit('plan:sync-outcome',id,async()=>{await core.db.notes.add({id,title:'Committed'});return {status:'saved-locally'};});
  await diagnosticRequest(dir,'isolated',async()=>{
   assert.equal(await e.finish('plan:sync-outcome',p,async()=>{throw Object.assign(new Error('PRIVATE_BODY_TOKEN_URL'),{cause:{code:'ECONNRESET'}});},false),false);
  });
  await core.close();core=await openCore(pass,dir);const reopened=new OperationEngine(core),status=await reopened.inspect('sync-outcome');
  assert.deepEqual(status.localCommittedUnits,[id]);assert.equal(status.status,'consumed');assert.equal(status.syncState,'pending');
  assert.equal(status.lastSyncFailure.code,'ECONNRESET');assert.equal(status.lastSyncFailure.stage,'SYNC_AFTER_WRITE');assert.match(status.lastSyncFailure.requestId,/^[a-f0-9-]{36}$/);
  assert(!JSON.stringify(status).includes('PRIVATE_'));assert(!(await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8')).includes('PRIVATE_'));
  await assert.rejects(reopened.begin('plan:sync-outcome',await core.storage.read('plan:sync-outcome'),true),/consumed/);
  assert.equal((await core.db.notes.note(id)).title,'Committed');
 }finally{await core.close();}
});

test('unknown sync error is not guessed from arbitrary numeric status fields',()=>{
 assert.equal(sanitizedError({status:401,message:'PRIVATE'}).code,'UNCLASSIFIED');
 assert.equal(sanitizedError(new Error('Sync did not complete')).code,'OFFICIAL_SYNC_INCOMPLETE');
});

test('production sync awaits auto-sync shutdown and preserves the primary failure when shutdown also fails',async()=>{
 for(const failed of [false,true]){
  let stopped=false;
  const primary=Object.assign(Error('PRIVATE_PRIMARY'),{code:'ECONNRESET'});
  const core:any={db:{user:{getUser:async()=>({})},sync:async()=>{if(failed)throw primary;return true;},syncer:{sync:{logger:{error:()=>{}},autoSync:{stop:async()=>{await Promise.resolve();stopped=true;if(failed)throw Error('PRIVATE_CLEANUP');}}}}}};
  if(failed)await assert.rejects(new Bridge(core).sync(),e=>e===primary);else await new Bridge(core).sync();
  assert.equal(stopped,true);
 }
});

test('read and apply pre-sync failure leave note unchanged and preview unconsumed',async()=>{
 const core=await openCore('isolated pre sync refusal passphrase',await mkdtemp(path.join(tmpdir(),'nn-sync-before-'))),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'Allowed'}),id=await core.db.notes.add({title:'Original'});await core.db.notes.addToNotebook(book,id);
  await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  const plan=await b.preview([{id,title:'Changed'}]);const sync=b.sync.bind(b);
  b.sync=async()=>{throw Object.assign(new Error('PRIVATE_NETWORK_RESPONSE'),{code:'ETIMEDOUT'});};
  await assert.rejects(b.read(id));await assert.rejects(b.apply(plan.planId,true));
  assert.equal((await core.db.notes.note(id)).title,'Original');
  const status=await b.operationStatus(plan.planId);assert.equal(status.status,'preview');assert.equal(status.syncState,'not-recorded');
  b.sync=sync;
 }finally{await core.close();}
});

test('write receipt keeps the committed fingerprint when post-write sync fails',async()=>{
 const core=await openCore('isolated fingerprint receipt passphrase',await mkdtemp(path.join(tmpdir(),'nn-fingerprint-'))),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'Allowed'}),id=await core.db.notes.add({title:'Original'});await core.db.notes.addToNotebook(book,id);
  await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  const plan=await b.preview([{id,title:'Changed'}]);let syncCalls=0;
  b.sync=async()=>{if(++syncCalls===2)throw Object.assign(new Error('Synthetic sync failure'),{code:'ECONNRESET'});};
  const result=await b.apply(plan.planId,true);
  assert.equal(result.syncCompleted,false);assert.equal(result.results[0].status,'saved-locally');
  assert.equal(result.results[0].fingerprint,(await b.snapshot(id)).fingerprint);assert.equal(result.results[0].fingerprintScope,'local-commit');
  await assert.rejects(b.apply(plan.planId,true),/consumed/);
 }finally{await core.close();}
});
