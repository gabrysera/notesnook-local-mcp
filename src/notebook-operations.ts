import {newOperationPlan} from './operation-contract.js';
import {OperationEngine} from './operation-engine.js';
import {atStage,recordFailure} from './diagnostics.js';
import {createHash,randomUUID} from 'node:crypto';
import type {OperationContext} from './service-context.js';
import {notebookTree} from './notebook-tree.js';
export type NotebookChange = {action:'create';title:string;parentId?:string|null}|{action:'update';id:string;title?:string;parentId?:string|null};
type InternalChange = NotebookChange|{action:'trash-created';id:string};
const hash=(v:any)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const key=(id:string)=>`notebook-plan:${id}`;
export const notebookSyncBeforeExecutionError='Notebook sync failed before execution; no notebook changes were made. Plan remains unused.';
const failureCode=(e:any)=>{
 const message=typeof e?.message==='string'?e.message:'';
 if(/outside authorized scope|Enable notebook management/.test(message))return 'AUTHORIZATION_CHANGED';
 if(/no longer empty/.test(message))return 'CREATED_NOTEBOOK_NOT_EMPTY';
 if(/cycle/.test(message))return 'HIERARCHY_CYCLE';
 if(/ambiguous parents/.test(message))return 'AMBIGUOUS_PARENTS';
 if(/401|403|unauthorized|forbidden|token/i.test(message))return 'SYNC_AUTH_FAILED';
 if(/timeout|timed out|connect|network|fetch|Sync did not complete/i.test(message)||['ENOTFOUND','EAI_AGAIN','ECONNRESET','ETIMEDOUT','ECONNREFUSED'].includes(e?.code||e?.cause?.code))return 'SYNC_CONNECTION_FAILED';
 return 'UNCLASSIFIED';
};
export class NotebookOperations {
 constructor(private bridge:OperationContext){}
 private get core(){return this.bridge.core;}
 private async state(configOverride?:any){
  const config=configOverride||await this.bridge.config();
  if(config.allowNotebookManagement!==true)throw new Error('Enable notebook management in local settings first.');
  const all:any[]=(await this.core.db.notebooks.all.items()).filter((n:any)=>!n.deleted&&!n.dateDeleted);
  const rows=await Promise.all(all.map(async n=>{
   const links=await this.core.db.relations.to({id:n.id,type:'notebook'},'notebook').get();
   if(links.length>1)throw new Error('Notebook has ambiguous parents; inspect locally.');
   return {...n,parentId:links[0]?.fromId||null};
  }));
  const byId=new Map<string,any>(rows.map(n=>[n.id,n]));
  const revision=hash({rows:rows.map(n=>({id:n.id,title:n.title,parentId:n.parentId,dateEdited:n.dateEdited,dateModified:n.dateModified})).sort((a,b)=>a.id.localeCompare(b.id)),authorized:[...new Set<string>(config.notebookIds)].sort(),management:true});
  return {config,rows,byId,revision};
 }
 private allowed(state:any,id:string){
  if(!state.config.notebookIds.includes(id)||!state.byId.has(id))throw new Error('Notebook outside authorized scope.');
 }
 private validTitle(title:any){if(typeof title!=='string'||!title.trim()||title.length>500||/[\r\n]/.test(title))throw new Error('Notebook title must be nonempty and single-line.');}
 private validate(state:any,changes:any[]){
  const parents=new Map<string,string|null>(state.rows.map((n:any)=>[n.id,n.parentId]));
  for(const c of changes){
   if(c.action==='create'){
    this.validTitle(c.title);if(state.byId.has(c.id))throw new Error('Planned notebook ID already exists.');
   }else{
    this.allowed(state,c.id);
    if(c.title!==undefined)this.validTitle(c.title);
    if(c.action==='update'&&c.title===undefined&&c.parentId===undefined)throw new Error('No notebook change supplied.');
   }
   if(c.action==='trash-created'){
    if(state.rows.some((n:any)=>n.parentId===c.id))throw new Error('Created notebook is no longer empty; recovery refused.');
    continue;
   }
   if(c.parentId!==undefined){
    if(c.parentId!==null)this.allowed(state,c.parentId);
    if(c.action!=='create'){
     const old=state.byId.get(c.id).parentId;
     if(old)this.allowed(state,old);
     // Moving a subtree changes every descendant path: require all descendants.
     for(const n of state.rows){let p=n.parentId;const seen=new Set();while(p&&!seen.has(p)){seen.add(p);if(p===c.id){this.allowed(state,n.id);break;}p=state.byId.get(p)?.parentId;}}
    }
    parents.set(c.id,c.parentId);
   }else if(c.action==='create')parents.set(c.id,null);
  }
  for(const [id] of parents){const seen=new Set<string>();let p:string|null|undefined=id;while(p){if(seen.has(p))throw new Error('Notebook hierarchy would contain a cycle.');seen.add(p);p=parents.get(p);}}
 }
 private async empty(id:string){
  const refs=await this.core.db.relations.from({id,type:'notebook'},'note').get();
  if(refs.length)throw new Error('Created notebook is no longer empty; recovery refused.');
 }
 private async publicPlan(plan:any){
  const config=await this.bridge.config(),tree=await notebookTree(this.core,config.notebookIds),map=new Map(tree.map(n=>[n.id,n]));
  return {planId:plan.id,expiresInMinutes:30,changes:plan.items.map((i:any)=>({id:i.change.id,action:i.change.action,before:i.before?{id:i.before.id,title:i.before.title,parentId:map.get(i.before.id)?.parentId??null,path:map.get(i.before.id)?.path,parentOutsideScope:map.get(i.before.id)?.parentOutsideScope}:null,after:i.change.action==='trash-created'?{trashed:true,removeFromAuthorization:true}:{title:i.change.title??i.before?.title,parentId:i.change.parentId!==undefined?i.change.parentId:map.get(i.before?.id)?.parentId??null,newNotebookAuthorized:i.change.action==='create'||undefined}})),scopePolicy:'Each notebook is authorized individually. New notebooks are added only under the locally enabled management permission.'};
 }
 private async savePlan(changes:any[],state:any){
  this.validate(state,changes);
  for(const c of changes)if(c.action==='trash-created')await this.empty(c.id);
  const plan=newOperationPlan('notebook-plan',{id:randomUUID(),status:'preview',createdAt:Date.now(),beforeRevision:state.revision,items:changes.map(c=>({change:c,before:state.byId.get(c.id)||null}))});
  await this.core.storage.write(key(plan.id),plan);return this.publicPlan(plan);
 }
 async preview(changes:NotebookChange[]){
  if(!changes.length||changes.length>50)throw new Error('Use 1–50 notebook changes per preview.');
  await this.bridge.sync();const state=await this.state();
  const normalized=changes.map(c=>c.action==='create'?{...c,id:this.core.newNotebookId(),parentId:c.parentId??null}:{...c});
  if(new Set(normalized.map(c=>c.id)).size!==normalized.length)throw new Error('Duplicate notebook changes.');
  return this.savePlan(normalized,state);
 }
 async apply(planId:string,confirmed:boolean){
  if(!confirmed)throw new Error('Explicit confirmation required');
  const plan=await this.core.storage.read(key(planId));
  if(!plan||plan.status!=='preview'||Date.now()-plan.createdAt>1800000)throw new Error('Plan expired, consumed or unavailable');
  let stage='SYNC_BEFORE_EXECUTION',state:any;
  try{
   await this.bridge.sync();stage='CHECK_AUTHORIZATION_AND_GRAPH';state=await this.state();
   if(state.revision===plan.beforeRevision){stage='VALIDATE_RECOVERY';this.validate(state,plan.items.map((i:any)=>i.change));
    for(const i of plan.items)if(i.change.action==='trash-created')await this.empty(i.change.id);
   }
  }catch(e){
   plan.lastAttempt={stage,code:failureCode(e),at:Date.now(),notebookWritesStarted:false};await this.core.storage.write(key(planId),plan);
   if(stage==='SYNC_BEFORE_EXECUTION')throw new Error(notebookSyncBeforeExecutionError);
   throw e;
  }
  if(state.revision!==plan.beforeRevision){plan.status='consumed';plan.results=plan.items.map((i:any)=>({id:i.change.id,status:'skipped-changed'}));await this.core.storage.write(key(planId),plan);return {planId,syncCompleted:false,results:plan.results};}
  const engine=new OperationEngine(this.core);await engine.begin(key(planId),plan,confirmed);
  stage='WRITE_LOCAL_NOTEBOOKS';
  try{
   const db=this.core.db;
   const configBefore=await this.bridge.config(),ids=new Set<string>(configBefore.notebookIds);
   for(const {change:c} of plan.items){if(c.action==='create')ids.add(c.id);if(c.action==='trash-created')ids.delete(c.id);}
   const configAfter={...configBefore,notebookIds:[...ids]};
   const committed=await engine.unit(key(planId),'notebooks',async()=>{
    // Detach all moved roots first, avoiding transient cycles in valid batch moves.
    for(const {change:c,before} of plan.items)if(c.action==='update'&&c.parentId!==undefined&&before.parentId)await db.relations.unlink({id:before.parentId,type:'notebook'},{id:c.id,type:'notebook'});
    for(const {change:c} of plan.items){
     if(c.action==='trash-created'){await db.notebooks.moveToTrash(c.id);continue;}
     if(c.action==='create'||c.title!==undefined)await db.notebooks.add({id:c.id,...(c.title!==undefined?{title:c.title}:{})});
     if(c.parentId)await db.relations.add({id:c.parentId,type:'notebook'},{id:c.id,type:'notebook'});
    }
    return {afterRevision:(await this.state(configAfter)).revision,configBefore,configAfter};
   });
   stage='SAVE_AUTHORIZATION';await this.restoreConfig(committed);
   stage='SAVE_RECOVERY_RECORD';plan.afterRevision=committed.afterRevision;
   plan.results=plan.items.map((i:any)=>({id:i.change.id,status:'saved-locally'}));
   await engine.save(key(planId),plan);
  }catch(e){recordFailure(e,stage);plan.lastAttempt={stage,code:failureCode(e),at:Date.now(),notebookWritesStarted:true};plan.status='failed';plan.results=plan.items.map((i:any)=>({id:i.change.id,status:'failed-check-encrypted-backup'}));await this.core.storage.write(key(planId),plan);return {planId,syncCompleted:false,results:plan.results,diagnostic:plan.lastAttempt};}
  const synced=await engine.finish(key(planId),plan,()=>this.bridge.sync(),this.bridge.offline);
  return {planId,syncCompleted:synced,results:plan.results,...(plan.lastAttempt?.stage==='SYNC_AFTER_EXECUTION'?{diagnostic:plan.lastAttempt}:{}),raceLimit:'Remote changes may race between fetch and push; verify in the official client.'};
 }
 private async restoreConfig(receipt:any){
  const current=await this.bridge.config();
  if(hash(current)===hash(receipt.configAfter))return;
  if(hash(current)!==hash(receipt.configBefore))throw new Error('Authorization changed during interrupted operation; local review required');
  await this.core.storage.write('bridge-config',receipt.configAfter);
 }
 async recoveryPreview(planId:string){
  const original=await this.core.storage.read(key(planId));
  if(original)await new OperationEngine(this.core).reconcile(key(planId),original,async receipts=>{
   const committed=receipts[0]?.result;if(committed){await this.restoreConfig(committed);original.afterRevision=committed.afterRevision;}
  });
  if(!original||original.status!=='consumed'||!original.afterRevision)throw new Error('Completed notebook recovery record unavailable.');
  await this.bridge.sync();const state=await this.state();
  if(state.revision!==original.afterRevision)throw new Error('Notebook state changed; recovery requires replanning.');
  if(original.items.some((i:any)=>i.change.action==='trash-created'))throw new Error('Restoring a trashed notebook requires the official client.');
  const changes:InternalChange[]=original.items.map((i:any)=>i.change.action==='create'?{action:'trash-created',id:i.change.id}:{action:'update',id:i.change.id,...(i.change.title!==undefined?{title:i.before.title}:{}),...(i.change.parentId!==undefined?{parentId:i.before.parentId}:{})});
  return this.savePlan(changes,state);
 }
}
