import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rmdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import * as sourceCore from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import {OperationEngine as SourceEngine} from '../src/operation-engine.js';
import {RecordMaintenance as SourceMaintenance} from '../src/record-maintenance.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=async(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const {openCore,Storage}=bundle?await load('core'):sourceCore;
const Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const OperationEngine:typeof SourceEngine=bundle?(await load('operation-engine')).OperationEngine:SourceEngine;
const RecordMaintenance:typeof SourceMaintenance=bundle?(await load('record-maintenance')).RecordMaintenance:SourceMaintenance;
const pass='isolated history migration passphrase';
const plan=(status='preview',days=10)=>({id:randomUUID(),status,createdAt:Date.now()-days*86400000,items:[],privateFixture:'SYNTHETIC_PRIVATE_HISTORY_SENTINEL'});
async function fixture(fn:(core:any,b:any)=>Promise<void>){const core=await openCore(pass,await mkdtemp(path.join(tmpdir(),'nn-history-')));try{await fn(core,new Bridge(core,true));}finally{await core.close();}}
async function seedLegacy(core:any,entries:any[]){
 // Only disposable fixture tables are removed to emulate a pre-upgrade profile.
 for(const table of ['bridge_operation_assets','bridge_operation_records','bridge_operation_store_meta'])await core.db.sql().schema.dropTable(table).execute();
 core.storage.records=undefined;for(const [key,value]of entries)core.storage.values[key]=value;await core.storage.save();
}
test('record updates leave storage.enc unchanged, persist in encrypted SQL and return detached objects',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-history-scale-'));let core=await openCore(pass,dir);
 try{
  await core.storage.write('bridge-config',{fixture:true});const before=await readFile(path.join(dir,'storage.enc'));
  for(let i=0;i<150;i++){const p={...plan(),payload:'Synthetic record '.repeat(400)};await core.storage.write('plan:'+p.id,p);}
  assert.deepEqual(await readFile(path.join(dir,'storage.enc')),before);assert.equal(Object.keys(core.storage.values).filter(k=>k.startsWith('plan:')).length,0);
  const keys=(await core.storage.getAllKeys()).filter(k=>k.startsWith('plan:'));assert.equal(keys.length,150);const p=await core.storage.read(keys[0]);p.status='changed-in-memory';assert.equal((await core.storage.read(keys[0])).status,'preview');
  const stats=await core.records.statistics();assert.equal(stats.records,150);assert(stats.logicalRecordBytes>500000);const first=await core.storage.read(keys[0]);
  await core.close();core=await openCore(pass,dir);assert.deepEqual(await core.storage.read(keys[0]),first);assert(!Object.keys(core.storage.unseal(await readFile(path.join(dir,'storage.enc')))).some(k=>k.startsWith('plan:')));
  for(const file of await readdir(dir))if(file.includes('.sqlite')||file==='storage.enc')assert(!(await readFile(path.join(dir,file))).includes(Buffer.from('SYNTHETIC_PRIVATE_HISTORY_SENTINEL')));
 }finally{await core.close();}
});
test('all legacy record kinds migrate once, file compacts, old committed note plan still recovers',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-history-legacy-'));let core=await openCore(pass,dir),b=new Bridge(core,true);let saved:any,id:string,preview:any;
 try{
  const book=await core.db.notebooks.add({title:'Allowed'});id=await core.db.notes.add({title:'Before'});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});preview=await b.preview([{id,title:'After'}]);await b.apply(preview.planId,true);saved=await core.storage.read('plan:'+preview.planId);
  const entries=[['plan:'+preview.planId,saved],...['create-plan:','create-undo:','notebook-plan:','notebook-trash:'].map(prefix=>{const p=plan();return [prefix+p.id,p];})];await seedLegacy(core,entries);await core.close();
  core=await openCore(pass,dir);b=new Bridge(core,true);assert.equal((await core.records.keys()).length,5);assert.deepEqual(await core.storage.read('plan:'+preview.planId),saved);assert(!Object.keys(core.storage.values).some(k=>k.startsWith('plan:')));
  const undo=await b.recoveryPreview(preview.planId);await b.apply(undo.planId,true);assert.equal((await b.read(id)).note.title,'Before');await core.close();core=await openCore(pass,dir);assert.equal((await core.records.keys()).length,6);
 }finally{await core.close();}
});
test('file compaction failure keeps both copies; reopening completes migration without overwriting newer SQL state',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-history-interrupt-'));let core=await openCore(pass,dir);const p=plan(),key='plan:'+p.id;await seedLegacy(core,[[key,p]]);await core.close();
 const save=Storage.prototype.save;
 Storage.prototype.save=function(){if(this.dir===dir&&!Object.hasOwn(this.values,key))return Promise.reject(new Error('Injected compaction failure'));return save.call(this);};
 try{await assert.rejects(openCore(pass,dir),(e:any)=>e.code==='OPERATION_MIGRATION_COMPACTION_FAILED');}finally{Storage.prototype.save=save;}
 core=await openCore(pass,dir);
 try{assert.deepEqual(await core.storage.read(key),p);const advanced={...p,status:'consumed'};await core.storage.write(key,advanced);
  // Emulate a pre-compaction legacy copy surviving a crash. SQL is authoritative for this exact migration hash.
  core.storage.values[key]=p;await core.storage.save();await core.close();core=await openCore(pass,dir);assert.equal((await core.storage.read(key)).status,'consumed');assert(!Object.hasOwn(core.storage.values,key));
 }finally{await core.close();}
});
test('legacy conflicts roll back the whole copy and retain legacy file data',async()=>fixture(async(core)=>{
 const existing=plan(),key='plan:'+existing.id;await core.storage.write(key,existing);const fresh=plan(),legacy={values:{['plan:'+fresh.id]:fresh,[key]:{...existing,status:'different'}},save:async()=>{throw new Error('Must not compact');}};
 await assert.rejects(core.records.migrate(legacy),(e:any)=>e.code==='OPERATION_LEGACY_CONFLICT');assert.equal(await core.storage.read('plan:'+fresh.id),undefined);assert(Object.hasOwn(legacy.values,key));assert.equal((await core.storage.read(key)).status,'preview');
}));
test('corrupt payload or metadata never silently falls back; missing schema/index fails closed',async()=>fixture(async(core)=>{
 const p=plan(),key='plan:'+p.id;await core.storage.write(key,p);await core.db.sql().updateTable('bridge_operation_records').set({status:'consumed'}).where('key','=',key).execute();await assert.rejects(core.storage.read(key),(e:any)=>e.code==='OPERATION_RECORD_CORRUPT');
 await core.storage.write(key,p);await core.db.sql().deleteFrom('bridge_operation_assets').where('recordKey','=',key).execute();await assert.rejects(core.storage.operationAssetIds(),(e:any)=>e.code==='OPERATION_ASSET_INDEX_CORRUPT');
 await core.db.sql().schema.dropTable('bridge_operation_assets').execute();await assert.rejects(core.records.ready(),(e:any)=>e.code==='OPERATION_STORE_UNAVAILABLE');
}));
test('cleanup previews retain executed/recovery/unknown records, require confirmation and recheck candidates',async()=>fixture(async(core,b)=>{
 const engine=new OperationEngine(core),intent=plan('preview',0);await engine.begin('plan:'+intent.id,intent,true);
 const eligible=plan(),consumed=plan('consumed'),failed=plan('failed'),executing=plan('executing'),recent=plan('preview',0),withReceipt=plan(),withEvidence={...plan(),lastAttempt:{notebookWritesStarted:true}};
 for(const p of [eligible,consumed,failed,executing,recent,withReceipt,withEvidence])await core.storage.write('plan:'+p.id,p);
 await core.db.sql().insertInto('bridge_operation_receipts').values({id:'fixture-receipt',planKey:'plan:'+withReceipt.id,unit:'dummy',payload:'{}',committedAt:Date.now()}).execute();
 const notesBefore=await core.db.notes.all.items(),preview=await b.storageCleanupPreview(7,100);assert.equal(preview.candidates.length,1);assert.equal(preview.candidates[0].recordId,eligible.id);assert.equal(preview.receiptJournalVerified,true);
 await assert.rejects(b.storageCleanupApply(preview.planId,false));assert(await core.storage.read('plan:'+eligible.id));const done=await b.storageCleanupApply(preview.planId,true);assert.equal(done.deletedRecords,1);assert.equal(done.notesModified,0);assert.equal(await core.storage.read('plan:'+eligible.id),undefined);assert.deepEqual(await core.db.notes.all.items(),notesBefore);
 for(const p of [consumed,failed,executing,recent,withReceipt,withEvidence])assert(await core.storage.read('plan:'+p.id));assert.equal((await b.operationStatus(preview.planId)).status,'consumed');await assert.rejects(b.storageCleanupApply(preview.planId,true));
 const next=plan();await core.storage.write('plan:'+next.id,next);const stale=await b.storageCleanupPreview(7,100);await core.storage.write('plan:'+next.id,{...next,status:'executing'});await assert.rejects(b.storageCleanupApply(stale.planId,true),(e:any)=>e.code==='CLEANUP_CANDIDATE_CHANGED');
}));
test('cleanup failure rolls back deleted rows and asset index; missing journal protects records',async()=>fixture(async(core,b)=>{
 const p=plan();await core.storage.write('plan:'+p.id,p);let preview=await b.storageCleanupPreview(7,100);assert.equal(preview.candidates.length,0);assert.equal(preview.receiptJournalVerified,false);
 const intent=plan('preview',0);await new OperationEngine(core).begin('plan:'+intent.id,intent,true);const second=plan();await core.storage.write('plan:'+second.id,second);preview=await b.storageCleanupPreview(7,100);const remove=core.records.remove.bind(core.records);let calls=0;
 core.records.remove=async(key:string)=>{await remove(key);if(++calls===1)throw new Error('Injected cleanup failure');};await assert.rejects(b.storageCleanupApply(preview.planId,true));core.records.remove=remove;
 assert(await core.storage.read('plan:'+p.id));assert(await core.storage.read('plan:'+second.id));assert((await core.storage.operationAssetIds()).includes(p.id));assert.equal((await b.operationStatus(preview.planId)).localCommittedUnits.length,0);
}));
test('mixed setting/record batches and implicit history reset are refused without partial changes',async()=>fixture(async(core)=>{
 const p=plan();await assert.rejects(core.storage.writeMulti([['account-setting','keep'],['plan:'+p.id,p]]),(e:any)=>e.code==='OPERATION_STORE_MIXED_BATCH');assert.equal(await core.storage.read('account-setting'),undefined);
 await core.storage.writeMulti([['plan:'+p.id,p]]);await assert.rejects(core.storage.clear(),(e:any)=>e.code==='OPERATION_HISTORY_RESET_REQUIRED');assert(await core.storage.read('plan:'+p.id));
}));

test('process death after SQL migration commit is idempotent and preserves every legacy record',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-history-process-migration-'));let core=await openCore(pass,dir);const p=plan(),key='plan:'+p.id;await seedLegacy(core,[[key,p]]);await core.close();
 const child=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs',fileURLToPath(new URL('./fixtures/record-migration-crash.ts',import.meta.url)),dir,key],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:{...process.env,NODE_ENV:'test'},timeout:15000});assert.equal(child.status,75);
 // Production lock acquisition verifies and recovers the exited disposable child's identity.
 core=await openCore(pass,dir);
 try{assert.deepEqual(await core.storage.read(key),p);assert.equal((await core.records.keys()).length,1);assert(!Object.hasOwn(core.storage.values,key));}finally{await core.close();}
});
for(const mode of ['mid-delete','after-commit'])test('cleanup process exit '+mode+' never leaves a partially removed history',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-history-process-cleanup-'));let core=await openCore(pass,dir);const a=plan(),b=plan();let cleanup:any;
 try{const intent=plan('preview',0);await new OperationEngine(core).begin('plan:'+intent.id,intent,true);await core.storage.write('plan:'+a.id,a);await core.storage.write('plan:'+b.id,b);cleanup=await new RecordMaintenance(core).preview(7,100);}finally{await core.close();}
 const child=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs',fileURLToPath(new URL('./fixtures/history-cleanup-crash.ts',import.meta.url)),dir,cleanup.planId,mode],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:{...process.env,NODE_ENV:'test'},timeout:15000});assert.equal(child.status,mode==='mid-delete'?76:77);core=await openCore(pass,dir);
 try{const status=await new OperationEngine(core).inspect(cleanup.planId);assert.equal(status.localCommittedUnits.length,mode==='mid-delete'?0:1);assert.equal(status.status,mode==='mid-delete'?'executing':'consumed');for(const p of [a,b])assert.equal(!!await core.storage.read('plan:'+p.id),mode==='mid-delete');}finally{await core.close();}
});

import {makeMcp as sourceMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const makeMcp:typeof sourceMcp=bundle?(await load('mcp')).makeMcp:sourceMcp;
test('MCP storage tools return aggregate sizes and an executable cleanup preview without note content',async()=>fixture(async(core,b)=>{
 const p=plan(),intent=plan('preview',0);await new OperationEngine(core).begin('plan:'+intent.id,intent,true);await core.storage.write('plan:'+p.id,p);
 const unicodeReceipt=JSON.stringify({fixture:'合成凭据'});await core.db.sql().insertInto('bridge_operation_receipts').values({id:'unicode-size',planKey:'plan:'+intent.id,unit:'fixture',payload:unicodeReceipt,committedAt:Date.now()}).execute();
 const server=makeMcp(b),client=new Client({name:'storage-test',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
 try{const tools=(await client.listTools()).tools;assert.equal(tools.length,19);assert(tools.some(t=>t.name==='notes_storage_cleanup_preview'));
  const result=await client.callTool({name:'notes_storage_status',arguments:{}});assert(!result.isError);const stats=JSON.parse((result.content as any)[0].text);assert.equal(stats.recordBackend,'encrypted-sqlite');assert.equal(stats.records,2);assert.equal(stats.expiredPreviews,1);assert.equal(stats.logicalReceiptBytes,Buffer.byteLength(unicodeReceipt));assert(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_HISTORY_SENTINEL'));
  const preview=await client.callTool({name:'notes_storage_cleanup_preview',arguments:{minAgeDays:7}});assert(!preview.isError);const value=JSON.parse((preview.content as any)[0].text);assert.equal(value.candidates.length,1);assert(await core.storage.read('plan:'+p.id));
  const applied=await client.callTool({name:'notes_storage_cleanup_apply',arguments:{planId:value.planId,confirmed:true}});assert(!applied.isError);assert.equal(JSON.parse((applied.content as any)[0].text).notesModified,0);assert.equal(await core.storage.read('plan:'+p.id),undefined);
 }finally{await client.close();await server.close();}
}));

test('cleanup expiry, missing receipt journal and a newly committed receipt all refuse deletion',async()=>fixture(async(core,b)=>{
 const intent=plan('preview',0);await new OperationEngine(core).begin('plan:'+intent.id,intent,true);const p=plan();await core.storage.write('plan:'+p.id,p);
 let preview=await b.storageCleanupPreview(7,100),saved=await core.storage.read('storage-cleanup:'+preview.planId);saved.createdAt=Date.now()-1800001;await core.storage.write('storage-cleanup:'+preview.planId,saved);await assert.rejects(b.storageCleanupApply(preview.planId,true),(e:any)=>e.code==='CLEANUP_PLAN_UNAVAILABLE');assert(await core.storage.read('plan:'+p.id));
 preview=await b.storageCleanupPreview(7,100);await core.db.sql().insertInto('bridge_operation_receipts').values({id:'late-receipt',planKey:'plan:'+p.id,unit:'dummy',payload:'{}',committedAt:Date.now()}).execute();await assert.rejects(b.storageCleanupApply(preview.planId,true),(e:any)=>e.code==='CLEANUP_RECOVERY_PROTECTED');assert(await core.storage.read('plan:'+p.id));
 await core.db.sql().schema.dropTable('bridge_operation_receipts').execute();await assert.rejects(b.storageCleanupApply(preview.planId,true),(e:any)=>e.code==='CLEANUP_JOURNAL_UNAVAILABLE');assert(await core.storage.read('plan:'+p.id));
}));

 test('journal initialization never certifies old previews; missing observed journal blocks execution',async()=>fixture(async(core,b)=>{
 const old=plan();await core.storage.write('plan:'+old.id,old);
 assert.equal((await b.storageStatus()).receiptJournalState,'not-initialized-or-legacy-unknown');
 const intent=plan('preview',0);await new OperationEngine(core).begin('plan:'+intent.id,intent,true);
 const fresh=plan();await core.storage.write('plan:'+fresh.id,fresh);
 const preview=await b.storageCleanupPreview(7,100);assert.deepEqual(preview.candidates.map((c:any)=>c.recordId),[fresh.id]);
 // Updating an old record must not retroactively establish journal coverage.
 await core.storage.write('plan:'+old.id,{...old,fixtureUpdate:true});assert.equal((await b.storageCleanupPreview(7,100)).candidates.length,1);
 await core.db.sql().schema.dropTable('bridge_operation_receipts').execute();
 assert.equal((await b.storageStatus()).receiptJournalState,'missing');
 const next=plan('preview',0);await assert.rejects(new OperationEngine(core).begin('plan:'+next.id,next,true),(e:any)=>e.code==='RECEIPT_JOURNAL_MISSING');
 assert.equal(await core.records.receiptJournalAvailable(),false);assert(await core.storage.read('plan:'+old.id));
}));
 test('legacy engine evidence prevents creating an empty replacement receipt journal',async()=>fixture(async(core)=>{
 const legacy={...plan('executing'),engine:{version:1,phase:'executing'}};await core.storage.write('plan:'+legacy.id,legacy);
 assert.equal((await core.records.journalState()).state,'missing');
 await assert.rejects(new OperationEngine(core).begin('plan:new',{status:'preview',createdAt:Date.now()},true),(e:any)=>e.code==='RECEIPT_JOURNAL_MISSING');
 assert.equal(await core.records.receiptJournalAvailable(),false);
}));
test('observed empty journal remains missing after restart and metadata upgrade protects existing previews',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-journal-upgrade-'));let core=await openCore(pass,dir);
 try{
  const p=plan();await core.storage.write('plan:'+p.id,p);
  // Emulate the exact 0.1.26 schema, before receipt coverage and observation fields.
  await core.db.sql().schema.alterTable('bridge_operation_records').dropColumn('receiptCovered').execute();
  await core.db.sql().schema.alterTable('bridge_operation_store_meta').dropColumn('journalObserved').execute();
  await core.close();core=await openCore(pass,dir);assert.deepEqual(await core.storage.read('plan:'+p.id),p);
  await core.records.initializeJournal(async()=>{await core.db.sql().schema.createTable('bridge_operation_receipts').addColumn('id','text',c=>c.primaryKey()).addColumn('planKey','text').addColumn('unit','text').addColumn('payload','text').addColumn('committedAt','integer').execute();});
  assert.equal((await core.records.candidates(Date.now(),100)).records.length,0);
  await core.db.sql().schema.dropTable('bridge_operation_receipts').execute();await core.close();core=await openCore(pass,dir);
  assert.equal((await core.records.statistics()).receiptJournalState,'missing');
  await assert.rejects(core.records.initializeJournal(async()=>{throw new Error('Must not recreate');}),(e:any)=>e.code==='RECEIPT_JOURNAL_MISSING');
 }finally{await core.close();}
});
