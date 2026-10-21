import {newOperationPlan} from './operation-contract.js';
import {OperationEngine} from './operation-engine.js';
import {atStage,recordFailure} from './diagnostics.js';
import {randomUUID,createHash} from 'node:crypto';
import type {OperationContext} from './service-context.js';
import {notebookTree} from './notebook-tree.js';
const hash=(v:any)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export class NotebookTrash {
 constructor(private b:OperationContext){}
 private async state(ids:string[]){
  const config=await this.b.config();if(config.allowNotebookManagement!==true)throw new Error('Enable notebook management in local settings first.');
  if(ids.some(id=>!config.notebookIds.includes(id)))throw new Error('Notebook outside authorized scope.');
  const live=await this.b.core.db.notebooks.all.items(),trash=(await this.b.core.db.trash.all()).filter((n:any)=>n.itemType==='notebook');
  const books=[...live,...trash].sort((a,b)=>a.id.localeCompare(b.id));
  const notes:any[]=[];
  for(const id of ids){const refs=await this.b.core.db.relations.from({id,type:'notebook'},'note').get();for(const r of refs){const note=await this.b.core.db.notes.note(r.toId);if(note)notes.push({book:id,note});}}
  const links=[];for(const book of books)links.push(...await this.b.core.db.relations.to({id:book.id,type:'notebook'},'notebook').get());
  return {revision:hash({config,books,notes,links}),live,trash,notes};
 }
 async preview(id:string){
  await this.b.sync();const config=await this.b.config(),tree=await notebookTree(this.b.core),affected=tree.filter(n=>n.path.some(p=>p.id===id));
  if(!affected.length)throw new Error('Notebook outside authorized scope.');
  const ids=affected.map(n=>n.id),state=await this.state(ids);
  for(const n of state.notes)if(n.note.locked||n.note.localOnly||n.note.deleted||n.note.dateDeleted)throw new Error('Cannot safely preview notebook deletion with unavailable notes');
  const scoped=await notebookTree(this.b.core,config.notebookIds);
  const p=newOperationPlan('notebook-trash',{id:randomUUID(),kind:'notebook-trash',action:'trash',status:'preview',createdAt:Date.now(),root:id,ids,beforeRevision:state.revision,books:scoped.filter(n=>ids.includes(n.id))});
  await this.b.core.storage.write('notebook-trash:'+p.id,p);
  return {planId:p.id,expiresInMinutes:30,action:'moveToOfficialTrash',notebooks:p.books,notes:[...new Map(state.notes.map(n=>[n.note.id,{id:n.note.id,title:n.note.title}])).values()],notePolicy:'Notes and notebook relations are retained; this operation trashes the notebook subtree, not the notes. No permanent deletion. Existing notebook authorization is retained for recovery.'};
 }
 async apply(id:string,confirmed:boolean){
  if(!confirmed)throw new Error('Explicit confirmation required');const p=await this.b.core.storage.read('notebook-trash:'+id);
  if(!p||p.status!=='preview'||Date.now()-p.createdAt>1800000)throw new Error('Plan expired, consumed or unavailable');
  await this.b.sync();const state=await this.state(p.ids);
  if(state.revision!==p.beforeRevision)throw new Error('Notebook state changed; recovery requires replanning.');
  const engine=new OperationEngine(this.b.core);await engine.begin('notebook-trash:'+id,p,confirmed);
  try{const committed=await engine.unit('notebook-trash:'+id,'subtree',async()=>{if(p.action==='restore')await this.b.core.db.trash.restore(p.root);else await this.b.core.db.notebooks.moveToTrash(p.root);return {afterRevision:(await this.state(p.ids)).revision};});
   p.afterRevision=committed.afterRevision;
  }catch(e){recordFailure(e,'WRITE_LOCAL_DATABASE');p.status='failed';await this.b.core.storage.write('notebook-trash:'+id,p);throw e;}
  const synced=await engine.finish('notebook-trash:'+id,p,()=>this.b.sync(),this.b.offline);
  return {planId:id,action:p.action,status:'saved-locally',notebookIds:p.ids,syncCompleted:synced};
 }
 async recoveryPreview(id:string){
  const p=await this.b.core.storage.read('notebook-trash:'+id);if(p)await new OperationEngine(this.b.core).reconcile('notebook-trash:'+id,p,async receipts=>{p.afterRevision=receipts[0]?.result.afterRevision;});if(!p||p.status!=='consumed'||p.action!=='trash')throw new Error('Completed notebook recovery record unavailable.');
  await this.b.sync();const state=await this.state(p.ids);if(state.revision!==p.afterRevision||p.ids.some((id:string)=>!state.trash.some((n:any)=>n.id===id)))throw new Error('Notebook state changed; recovery requires replanning.');
  const undo={...p,id:randomUUID(),action:'restore',status:'preview',createdAt:Date.now(),beforeRevision:state.revision};await this.b.core.storage.write('notebook-trash:'+undo.id,undo);
  return {planId:undo.id,expiresInMinutes:30,action:'restoreFromOfficialTrash',notebooks:p.books};
 }
}
