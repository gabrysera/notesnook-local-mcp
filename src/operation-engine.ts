import {validateOperationPlan,operationKinds} from './operation-contract.js';
import type {HistoryCore} from './core-contract.js';
import {atStage,recordFailure,sanitizedError,diagnosticId,diagnosticSummary} from './diagnostics.js';
const TABLE='bridge_operation_receipts';
export const PLAN_PREFIXES=operationKinds.map(kind=>kind+':');
// Durable SQL receipts share the actual note transaction, unlike storage.enc.
// Encrypted by the existing bridge SQLite key; never synchronized as notes.
export class OperationEngine {
 constructor(private core:HistoryCore){}
 private async ready(){await this.core.records.initializeJournal(async()=>{await this.core.db.sql().schema.createTable(TABLE).ifNotExists().addColumn('id','text',(c:any)=>c.primaryKey()).addColumn('planKey','text',(c:any)=>c.notNull()).addColumn('unit','text',(c:any)=>c.notNull()).addColumn('payload','text',(c:any)=>c.notNull()).addColumn('committedAt','integer',(c:any)=>c.notNull()).execute();});}
 async begin(key:string,plan:any,confirmed:boolean){
  validateOperationPlan(key,plan);
  if(!confirmed)throw new Error('Explicit confirmation required');
  if(!plan||plan.status!=='preview'||Date.now()-plan.createdAt>1800000)throw new Error('Plan expired, consumed or unavailable');
  await this.ready();plan.engine={version:1,phase:'executing',startedAt:Date.now()};plan.status='executing';await this.save(key,plan);
 }
 async save(key:string,plan:any){try{await atStage('SAVE_OPERATION_RECORD',()=>this.core.storage.write(key,plan));}catch(e){throw new Error('Operation record could not be saved; inspect operation status before retrying.',{cause:e});}}
 async unit<T>(key:string,unit:string,write:()=>Promise<T>):Promise<T>{
  const intent=await this.core.storage.read(key);if(!intent?.engine||intent.status!=='executing')throw new Error('Plan expired, consumed or unavailable');
  return atStage('WRITE_LOCAL_DATABASE',()=>this.core.atomic(async()=>{
   const id=key+':'+unit,existing=await this.core.db.sql().selectFrom(TABLE).select('id').where('id','=',id).executeTakeFirst();
   if(existing)throw new Error('Operation unit already committed; inspect operation status before retrying');
   const result=await write();
   await this.core.db.sql().insertInto(TABLE).values({id,planKey:key,unit,payload:JSON.stringify(result),committedAt:Date.now()}).execute();
   return result;
  }));
 }
 async receipts(key:string){try{return (await this.core.db.sql().selectFrom(TABLE).selectAll().where('planKey','=',key).orderBy('committedAt').orderBy('unit').execute()).map((r:any)=>({...r,result:JSON.parse(r.payload)}));}catch(e){throw new Error('Operation receipt journal is unavailable; local review required',{cause:e});}}
 async reconcile(key:string,plan:any,restore:(receipts:any[])=>Promise<void>){
  if(!plan?.engine||!['executing','failed'].includes(plan.status))return;
  const receipts=await this.receipts(key);await restore(receipts);
  plan.status=receipts.length?'consumed':'failed';plan.engine.phase=receipts.length?'reconciled-local':'no-local-commit';plan.engine.reconciledAt=Date.now();await this.save(key,plan);
 }
 async finish(key:string,plan:any,sync:()=>Promise<void>,offline:boolean){
  plan.status='consumed';plan.engine={...plan.engine,phase:'local-complete'};await this.save(key,plan);
  let synced=false;delete plan.lastSyncFailure;try{await atStage('SYNC_AFTER_WRITE',sync);synced=!offline;}catch(e){recordFailure(e,'SYNC_AFTER_WRITE');const failure=diagnosticSummary();plan.lastSyncFailure={stage:'SYNC_AFTER_WRITE',...(failure&&['OFFICIAL_SYNC','SYNC_AFTER_WRITE'].includes(failure.stage)?{type:failure.type,code:failure.code}:sanitizedError(e)),requestId:diagnosticId(),time:new Date().toISOString()};}
  plan.syncCompleted=synced;plan.engine.phase=synced?'synced':'sync-pending';await this.save(key,plan);return synced;
 }
 async inspect(id:string){
  for(const prefix of PLAN_PREFIXES){const key=prefix+id,p=await this.core.storage.read(key);if(!p)continue;
   const receipts=p.engine?await this.receipts(key):[];
   return {planId:id,kind:prefix.slice(0,-1),status:p.status,enginePhase:p.engine?.phase||(p.status==='preview'?'preview':'legacy'),receiptTrackingAvailable:!!p.engine,localCommittedUnits:p.engine?receipts.map((r:any)=>r.unit):null,syncCompleted:p.syncCompleted===true,lastSyncFailure:p.lastSyncFailure||null,syncState:prefix==='storage-cleanup:'?'not-applicable':p.syncCompleted===undefined?'not-recorded':p.syncCompleted?'confirmed':'pending',reconciliationRequired:!!p.engine&&['executing','failed'].includes(p.status),legacyOutcomeUnknown:!p.engine&&['executing','failed'].includes(p.status),policy:'Status does not retry writes or overwrite later changes. Use a fresh recovery preview for committed units.'};
  }throw new Error('Plan expired, consumed or unavailable');
 }
}
