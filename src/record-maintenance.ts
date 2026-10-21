import {newOperationPlan} from './operation-contract.js';
import type {HistoryCore} from './core-contract.js';
import {randomUUID,createHash} from 'node:crypto';
import {readdir,lstat} from 'node:fs/promises';
import path from 'node:path';
import {OperationEngine} from './operation-engine.js';
import {EditorError} from './editor-error.js';
const fail=(code:string,message:string):never=>{throw new EditorError(code,message);};
export class RecordMaintenance{
 constructor(private core:HistoryCore){}
 private store(){if(!this.core.records)fail('OPERATION_STORE_UNAVAILABLE','SQL operation store is not available');return this.core.records;}
 async status(){
  const stats=await this.store().statistics(),files={legacyStorageBytes:0,databaseBytes:0,imageRecoveryBytes:0,imageRecoveryFiles:0};
  for(const name of await readdir(this.core.dir)){
   if(name==='storage.enc'||/\.sqlite(?:-(?:wal|shm|journal))?$/.test(name)){const st=await lstat(path.join(this.core.dir,name));if(st.isFile()){if(name==='storage.enc')files.legacyStorageBytes=st.size;else files.databaseBytes+=st.size;}}
  }
  try{for(const name of await readdir(path.join(this.core.dir,'editor-assets'))){if(!/^[a-f0-9-]{36}\.enc$/.test(name))continue;const st=await lstat(path.join(this.core.dir,'editor-assets',name));if(st.isFile()){files.imageRecoveryBytes+=st.size;files.imageRecoveryFiles++;}}}catch(e:any){if(e.code!=='ENOENT')throw e;}
  return {...stats,...files,totalLogicalHistoryBytes:stats.logicalReceiptBytes===null?null:stats.logicalRecordBytes+stats.logicalReceiptBytes,storageVersion:1,recordBackend:'encrypted-sqlite',policy:{expiredUnexecutedPreviews:'manual cleanup preview, default age at least 7 days',committedRecoveryRecords:'retain; not automatically deleted',executingFailedOrUnknown:'retain for reconciliation',receiptJournal:'never removed by preview cleanup',imageAssets:'reference-protected; old unreferenced files use the existing 7-day collection policy'},sizeMeaning:'logicalRecordBytes counts JSON payload bytes; databaseBytes includes notes and SQLite overhead. Deleting rows frees reusable pages, not necessarily filesystem bytes.'};
 }
 async preview(minAgeDays=7,limit=100){
  if(!Number.isInteger(minAgeDays)||minAgeDays<1||minAgeDays>3650||!Number.isInteger(limit)||limit<1||limit>1000)fail('CLEANUP_POLICY_INVALID','Cleanup age or batch limit is invalid');
  const cutoff=Date.now()-minAgeDays*86400000,result=await this.store().candidates(cutoff,limit+1),records=result.records.slice(0,limit);
  const p=newOperationPlan('storage-cleanup',{id:randomUUID(),kind:'storage-cleanup',status:'preview',createdAt:Date.now(),cutoff,minAgeDays,candidates:records});
  await this.core.storage.write('storage-cleanup:'+p.id,p);
  return {planId:p.id,expiresInMinutes:30,minAgeDays,candidates:records.map((r:any)=>({recordId:/^[a-f0-9-]{36}$/.test(r.key.split(':')[1])?r.key.split(':')[1]:createHash('sha256').update(r.key).digest('hex').slice(0,16),kind:r.kind,createdAt:r.createdAt,logicalBytes:r.bytes})),estimatedLogicalBytes:records.reduce((n:number,r:any)=>n+r.bytes,0),hasMore:result.records.length>limit,receiptJournalVerified:result.journalVerified,policy:'Only expired, unexecuted previews without receipts are candidates. No notes, committed recovery records, receipts or image files are deleted by this plan. Removing preview references may make exclusive orphan images eligible for later 7-day collection. Physical database size need not shrink.'};
 }
 async apply(id:string,confirmed:boolean){
  if(!confirmed)fail('CLEANUP_CONFIRMATION_REQUIRED','Explicit cleanup confirmation required');
  const key='storage-cleanup:'+id,p=await this.core.storage.read(key);
  if(!p||p.status!=='preview'||Date.now()-p.createdAt>1800000)fail('CLEANUP_PLAN_UNAVAILABLE','Cleanup plan expired, consumed or unavailable');
  if(!p.candidates.length)fail('CLEANUP_PLAN_EMPTY','Cleanup preview has no eligible records');
  const engine=new OperationEngine(this.core),store=this.store();
  // Revalidate before consuming; repeat inside the deletion transaction.
  for(const candidate of p.candidates)await store.verifyCandidate(candidate,p.cutoff);
  await engine.begin(key,p,true);
  return engine.unit(key,'local-history-cleanup',async()=>{
   for(const candidate of p.candidates)await store.verifyCandidate(candidate,p.cutoff);
   for(const candidate of p.candidates)await store.remove(candidate.key);
   const result={planId:id,deletedRecords:p.candidates.length,logicalBytes:p.candidates.reduce((n:number,r:any)=>n+r.bytes,0),notesModified:0,imageFilesDeleted:0,remoteSync:'not-applicable',storageReclaimed:'pages reusable; physical shrink not guaranteed'};
   p.status='consumed';p.engine.phase='local-maintenance-complete';p.result=result;await this.core.storage.write(key,p);
   return result;
  });
 }
}
