import {validateOperationPlan,operationKinds} from './operation-contract.js';
import type {SqlHost,Atomic} from './core-contract.js';
import {sql} from './official-core.js';
import {createHash} from 'node:crypto';
import {EditorError} from './editor-error.js';

export const RECORD_PREFIXES=operationKinds.map(kind=>kind+':');
export const RECORD_TABLE='bridge_operation_records',ASSET_TABLE='bridge_operation_assets',META_TABLE='bridge_operation_store_meta';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
export const isOperationKey=(key:string)=>RECORD_PREFIXES.some(p=>key.startsWith(p)&&key.length>p.length);
function fail(code:string,message:string):never{throw new EditorError(code,message);}
export function referencedAssets(value:any){
 const ids=new Set<string>(),stack=[value];while(stack.length){const item=stack.pop();if(!item||typeof item!=='object')continue;
  if(typeof item.id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item.id))ids.add(item.id);
  stack.push(...Object.values(item));
 }return [...ids];
}
function evidence(plan:any){
 // Unknown or interrupted outcomes are retained. Recovery plans may already carry after-images.
 return !!(plan.engine||plan.after||plan.afterRevision||plan.results||plan.lastAttempt?.notebookWritesStarted||plan.items?.some((i:any)=>i.after));
}
function rowFor(key:string,plan:any,legacyHash:string|null=null){
 if(!isOperationKey(key)||!plan||typeof plan!=='object'||Array.isArray(plan))fail('OPERATION_RECORD_INVALID','Operation record is invalid');
 validateOperationPlan(key,plan);
 const payload=JSON.stringify(plan);return {key,kind:key.slice(0,key.indexOf(':')),status:['preview','consumed','executing','failed','invalidated'].includes(plan.status)?plan.status:'unknown',createdAt:Number.isSafeInteger(plan.createdAt)?plan.createdAt:0,updatedAt:Date.now(),bytes:Buffer.byteLength(payload),payload,payloadHash:hash(payload),assetCount:referencedAssets(plan).length,assetHash:hash(JSON.stringify(referencedAssets(plan).sort())),legacyHash,executionEvidence:evidence(plan)?1:0};
}
export class OperationStore{
 constructor(public db:SqlHost,private atomic:Atomic){}
 async ready(){
  const names=(await this.db.sql().selectFrom('sqlite_master').select('name').where('type','=','table').where('name','in',[RECORD_TABLE,ASSET_TABLE,META_TABLE]).execute()).map((r:any)=>r.name);
  if(names.length&&names.length!==3)fail('OPERATION_STORE_UNAVAILABLE','Operation record tables are incomplete; local review required');
  if(!names.length)await this.atomic(async()=>{
   const schema=this.db.sql().schema;
   await schema.createTable(RECORD_TABLE).addColumn('key','text',c=>c.primaryKey()).addColumn('kind','text',c=>c.notNull()).addColumn('status','text',c=>c.notNull()).addColumn('createdAt','integer',c=>c.notNull()).addColumn('updatedAt','integer',c=>c.notNull()).addColumn('bytes','integer',c=>c.notNull()).addColumn('payload','text',c=>c.notNull()).addColumn('payloadHash','text',c=>c.notNull()).addColumn('assetCount','integer',c=>c.notNull()).addColumn('assetHash','text',c=>c.notNull()).addColumn('legacyHash','text').addColumn('executionEvidence','integer',c=>c.notNull()).execute();
   await schema.createIndex('bridge_records_retention').on(RECORD_TABLE).columns(['status','executionEvidence','createdAt']).execute();
   await schema.createTable(ASSET_TABLE).addColumn('recordKey','text',c=>c.notNull()).addColumn('assetId','text',c=>c.notNull()).addPrimaryKeyConstraint('bridge_asset_reference_pk',['recordKey','assetId']).execute();
   await schema.createTable(META_TABLE).addColumn('version','integer',c=>c.primaryKey()).execute();await this.db.sql().insertInto(META_TABLE).values({version:1}).execute();
  });
  // Upgrade local history metadata without inferring receipt coverage for old rows.
  const columns=await sql`pragma table_info(bridge_operation_records)`.execute(this.db.sql());
  if(!columns.rows.some((c:any)=>c.name==='receiptCovered'))await this.db.sql().schema.alterTable(RECORD_TABLE).addColumn('receiptCovered','integer',c=>c.notNull().defaultTo(0)).execute();
  const metaColumns=await sql`pragma table_info(bridge_operation_store_meta)`.execute(this.db.sql());
  if(!metaColumns.rows.some((c:any)=>c.name==='journalObserved'))await this.db.sql().schema.alterTable(META_TABLE).addColumn('journalObserved','integer',c=>c.notNull().defaultTo(0)).execute();
  const version=await this.db.sql().selectFrom(META_TABLE).selectAll().execute();if(version.length!==1||version[0].version!==1)fail('OPERATION_STORE_VERSION_UNSUPPORTED','Operation record schema version is unsupported');
 }
 async keys(){return (await this.db.sql().selectFrom(RECORD_TABLE).select('key').orderBy('key').execute()).map((r:any)=>r.key as string);}
 async raw(key:string){return this.db.sql().selectFrom(RECORD_TABLE).selectAll().where('key','=',key).executeTakeFirst();}
 decode(row:any){
  try{if(hash(row.payload)!==row.payloadHash||Buffer.byteLength(row.payload)!==row.bytes)throw new Error();const plan=JSON.parse(row.payload);if(!plan||typeof plan!=='object'||Array.isArray(plan))throw new Error();const expected=rowFor(row.key,plan);for(const field of ['kind','status','createdAt','executionEvidence','assetCount','assetHash'])if(row[field]!==expected[field])throw new Error();return plan;}
  catch{fail('OPERATION_RECORD_CORRUPT','Encrypted operation record failed integrity validation; local review required');}
 }
 async read(key:string){const row=await this.raw(key);return row?this.decode(row):undefined;}
 private async indexAssets(key:string,plan:any){
  await this.db.sql().deleteFrom(ASSET_TABLE).where('recordKey','=',key).execute();
  for(const assetId of referencedAssets(plan))await this.db.sql().insertInto(ASSET_TABLE).values({recordKey:key,assetId}).execute();
 }
 async write(key:string,plan:any){
  const row={...rowFor(key,plan),receiptCovered:(await this.journalState()).state==='available'?1:0};await this.atomic(async()=>{
   const {legacyHash,receiptCovered,...update}=row;
   await this.db.sql().insertInto(RECORD_TABLE).values(row).onConflict(c=>c.column('key').doUpdateSet(update)).execute();
   await this.indexAssets(key,plan);
  });
 }
 async writeMany(entries:any[]){return this.atomic(async()=>{for(const [key,value]of entries)await this.write(key,value);});}
 async removeMany(keys:string[]){return this.atomic(async()=>{for(const key of keys)await this.remove(key);});}
 async remove(key:string){await this.atomic(async()=>{await this.db.sql().deleteFrom(ASSET_TABLE).where('recordKey','=',key).execute();await this.db.sql().deleteFrom(RECORD_TABLE).where('key','=',key).execute();});}
 async assetIds(){
  const records=await this.db.sql().selectFrom(RECORD_TABLE).select(['key','assetCount','assetHash']).execute(),refs=await this.db.sql().selectFrom(ASSET_TABLE).selectAll().orderBy('assetId').execute(),grouped=new Map<string,string[]>();
  for(const ref of refs){const list=grouped.get(ref.recordKey)||[];list.push(ref.assetId);grouped.set(ref.recordKey,list);}
  for(const record of records){const ids=grouped.get(record.key)||[];if(ids.length!==record.assetCount||hash(JSON.stringify(ids))!==record.assetHash)fail('OPERATION_ASSET_INDEX_CORRUPT','Operation asset index failed validation; cleanup refused');grouped.delete(record.key);}
  if(grouped.size)fail('OPERATION_ASSET_INDEX_CORRUPT','Operation asset index failed validation; cleanup refused');return [...new Set(refs.map((r:any)=>r.assetId as string))];
 }

 async migrate(storage:any){
  const keys=Object.keys(storage.values).filter(isOperationKey);if(!keys.length)return {copied:0};
  await this.atomic(async()=>{
   for(const key of keys){const plan=storage.values[key],row=rowFor(key,plan,hash(JSON.stringify(plan))),existing=await this.raw(key);
    if(existing){this.decode(existing);if(existing.legacyHash!==row.payloadHash)fail('OPERATION_LEGACY_CONFLICT','Legacy and SQL operation records conflict; neither copy was removed');}
    else{await this.db.sql().insertInto(RECORD_TABLE).values(row).execute();await this.indexAssets(key,plan);}
   }
  });
  // SQL commit precedes file compaction. A crash at this boundary is idempotent.
  const originals=keys.map(k=>[k,storage.values[k]]);
  for(const key of keys){const row=await this.raw(key);if(!row||row.legacyHash!==hash(JSON.stringify(storage.values[key])))fail('OPERATION_MIGRATION_VERIFY_FAILED','Operation migration verification failed; legacy data retained');this.decode(row);}
  for(const key of keys)delete storage.values[key];
  try{await storage.save();}catch{for(const [key,value] of originals)storage.values[key]=value;fail('OPERATION_MIGRATION_COMPACTION_FAILED','SQL copy is safe but legacy file compaction failed; retry local opening without resetting data');}
  return {copied:keys.length};
 }
 async receiptJournalAvailable(){return !!await this.db.sql().selectFrom('sqlite_master').select('name').where('type','=','table').where('name','=','bridge_operation_receipts').executeTakeFirst();}
 async journalState(){
  const present=await this.receiptJournalAvailable();
  const meta=await this.db.sql().selectFrom(META_TABLE).select('journalObserved').executeTakeFirst();
  if(present){
   if(!meta?.journalObserved)await this.db.sql().updateTable(META_TABLE).set({journalObserved:1}).execute();
   return {state:'available',legacyOutcomeVerified:false};
  }
  let evidence=!!meta?.journalObserved;
  if(!evidence)for(const row of await this.db.sql().selectFrom(RECORD_TABLE).select('payload').execute()){try{if(JSON.parse(row.payload)?.engine){evidence=true;break;}}catch{evidence=true;break;}}
  return {state:evidence?'missing':'not-initialized-or-legacy-unknown',legacyOutcomeVerified:false};
 }
 async initializeJournal(create:()=>Promise<void>){
  return this.atomic(async()=>{
   const journal=await this.journalState();
   if(journal.state==='missing')fail('RECEIPT_JOURNAL_MISSING','Previously tracked receipt journal is missing; execution refused');
   await create();await this.db.sql().updateTable(META_TABLE).set({journalObserved:1}).execute();
  });
 }
 async statistics(){
  const groups=await this.db.sql().selectFrom(RECORD_TABLE).select(['kind','status']).select(eb=>[eb.fn.countAll<number>().as('count'),eb.fn.sum<number>('bytes').as('logicalBytes')]).groupBy(['kind','status']).orderBy('kind').orderBy('status').execute();
  const journalState=await this.journalState(),journal=journalState.state==='available';const receipts=journal?await this.db.sql().selectFrom('bridge_operation_receipts').select(eb=>[eb.fn.countAll<number>().as('count'),sql<number>`coalesce(sum(length(cast(payload as blob))), 0)`.as('logicalBytes')]).executeTakeFirst():null;
  const previewCount=async(operator:'>'|'<=',cutoff:number)=>Number((await this.db.sql().selectFrom(RECORD_TABLE).select(eb=>eb.fn.countAll<number>().as('count')).where('status','=','preview').where('createdAt','>',0).where('createdAt',operator,cutoff).executeTakeFirst()).count);
  const cutoff=Date.now()-1800000,activePreviews=await previewCount('>',cutoff),expiredPreviews=await previewCount('<=',cutoff);
  return {receiptJournalState:journalState.state,legacyOutcomeVerified:false,activePreviews,expiredPreviews,groups:groups.map((g:any)=>({...g,count:Number(g.count),logicalBytes:Number(g.logicalBytes)||0})),records:groups.reduce((n:number,g:any)=>n+Number(g.count),0),logicalRecordBytes:groups.reduce((n:number,g:any)=>n+(Number(g.logicalBytes)||0),0),receiptJournalAvailable:journal,receiptCount:receipts?Number(receipts.count):null,logicalReceiptBytes:receipts?Number(receipts.logicalBytes):null};
 }
 async candidates(olderThan:number,limit:number){
  if(!await this.receiptJournalAvailable())return {records:[],journalVerified:false};
  const records=await this.db.sql().selectFrom('bridge_operation_records as r').select(['r.key','r.kind','r.status','r.createdAt','r.bytes','r.payloadHash']).where('r.status','=','preview').where('r.executionEvidence','=',0).where('r.receiptCovered','=',1).where('r.legacyHash','is',null).where('r.createdAt','>',0).where('r.createdAt','<=',olderThan).where((eb:any)=>eb.not(eb.exists(eb.selectFrom('bridge_operation_receipts as c').select('c.id').whereRef('c.planKey','=','r.key')))).orderBy('r.createdAt').orderBy('r.key').limit(limit).execute();return {records,journalVerified:true};
 }
 async verifyCandidate(candidate:any,olderThan:number){
  if(!await this.receiptJournalAvailable())fail('CLEANUP_JOURNAL_UNAVAILABLE','Receipt journal unavailable; cleanup refused');
  const row=await this.raw(candidate.key);if(!row||row.payloadHash!==candidate.payloadHash||row.status!=='preview'||row.executionEvidence||row.receiptCovered!==1||row.legacyHash!==null||row.createdAt<=0||row.createdAt>olderThan)fail('CLEANUP_CANDIDATE_CHANGED','Cleanup candidate changed; generate a new cleanup preview');
  const plan=this.decode(row);if(evidence(plan))fail('CLEANUP_RECOVERY_PROTECTED','Execution or recovery evidence prevents cleanup');
  const receipt=await this.db.sql().selectFrom('bridge_operation_receipts').select('id').where('planKey','=',row.key).executeTakeFirst();if(receipt)fail('CLEANUP_RECOVERY_PROTECTED','Execution or recovery evidence prevents cleanup');
 }
}
