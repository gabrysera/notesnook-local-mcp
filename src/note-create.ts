import {newOperationPlan} from './operation-contract.js';
import {renderDocument,nativeNoteLinks,newBlockId} from './structured-content.js';
import {documentSchema} from './block-schema.js';
import {preflightRichText} from './richtext-core.js';
import {editorError} from './editor-error.js';
import {OperationEngine} from './operation-engine.js';
import {atStage,recordFailure} from './diagnostics.js';
import {randomUUID,createHash} from 'node:crypto';
import type {NoteWriteContext} from './service-context.js';
const key=(id:string)=>'create-plan:'+id;
const hash=(v:any)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export class NoteCreation {
 constructor(private b:NoteWriteContext){}
 async preview(input:{title:string;text?:string;document?:unknown;notebookIds:string[];tags?:string[]}){
  await this.b.sync();const config=await this.b.config();this.validate(input,config);
  const body=input.document!==undefined?await atStage('CREATE_RENDER_DOCUMENT',async()=>renderDocument(input.document)):input.text!.split('\n').map((t:string)=>'<p data-block-id="'+newBlockId()+'">'+escape(t)+'</p>').join('');
  const links=nativeNoteLinks(body);for(const id of links)await this.b.snapshot(id);
  await atStage('CREATE_CORE_PREFLIGHT',()=>preflightRichText('',body,[],links,true));
  const p=newOperationPlan('create-plan',{body,id:randomUUID(),noteId:this.b.core.newNotebookId(),status:'preview',createdAt:Date.now(),input,scopeHash:hash(config)});
  await this.b.core.storage.write(key(p.id),p);return {planId:p.id,expiresInMinutes:30,noteId:p.noteId,after:{...input,body},format:'official-tiptap-controlled',limits:{characters:2000000,nodes:50000,depth:100}};
 }
 private validate(input:any,config:any){
  if(!input.title?.trim()||input.title.length>500||/[\r\n]/.test(input.title))throw new Error('Invalid new note title or text');
  if((input.text!==undefined)===(input.document!==undefined))editorError('CREATE_BODY_METHOD_CONFLICT','Provide exactly one of text or structured document');
  if(input.text!==undefined&&(typeof input.text!=='string'||input.text.length>100000))editorError('CREATE_TEXT_INVALID','New note text exceeds the supported limit');
  if(input.document!==undefined)documentSchema.parse(input.document);
  if(!Array.isArray(input.notebookIds)||input.notebookIds.length>10||(!input.notebookIds.length&&!config.allowUnfiled)||input.notebookIds.some((id:string)=>!config.notebookIds.includes(id)))throw new Error('Target notebooks must remain inside allowed scope');
  if(input.tags&&(!Array.isArray(input.tags)||input.tags.length>50||input.tags.some((t:any)=>typeof t!=='string'||!t.trim()||t.length>100||/[\r\n]/.test(t))))throw new Error('Invalid new note tags');
 }
 async apply(id:string,confirmed:boolean){
  if(!confirmed)throw new Error('Explicit confirmation required');
  const p=await this.b.core.storage.read(key(id));if(!p||p.status!=='preview'||Date.now()-p.createdAt>1800000)throw new Error('Plan expired, consumed or unavailable');
  await this.b.sync();const config=await this.b.config();this.validate(p.input,config);
  if(hash(config)!==p.scopeHash)throw new Error('Authorization changed; replan creation');
  for(const linked of nativeNoteLinks(p.body||''))await this.b.snapshot(linked);
  for(const book of p.input.notebookIds)if(!await this.b.core.db.notebooks.exists(book))throw new Error('Target notebook unavailable');
  const engine=new OperationEngine(this.b.core);await engine.begin(key(id),p,confirmed);
  try{
   const db=this.b.core.db;
   const committed=await engine.unit(key(id),p.noteId,async()=>{
    if(await db.notes.exists(p.noteId))throw new Error('Planned note already exists');
    await db.notes.add({id:p.noteId,title:p.input.title,content:{type:'tiptap',data:p.body??p.input.text.split('\n').map((t:string)=>'<p>'+escape(t)+'</p>').join('')}});
    for(const book of new Set<string>(p.input.notebookIds))await db.notes.addToNotebook(book,p.noteId);
    for(const title of new Set<string>(p.input.tags||[])){const tag=await db.tags.find(title);await db.relations.add({id:tag?.id||await db.tags.add({title}),type:'tag'},{id:p.noteId,type:'note'});}
    const after=await this.b.snapshot(p.noteId);if(p.body!==undefined&&after.content?.data!==p.body)editorError('CREATE_CORE_REWRITE','Official core changed the structured document; write rolled back');
    if(JSON.stringify(after.internalLinkIds)!==JSON.stringify(nativeNoteLinks(p.body||after.content.data)))editorError('CREATE_LINK_PRESERVATION','New note link relations differ from the preview');
    return {after};
   });
   p.after=committed.after;
  }catch(e){recordFailure(e,'WRITE_LOCAL_DATABASE');p.status='failed';await this.b.core.storage.write(key(id),p);throw e;}
  const synced=await engine.finish(key(id),p,()=>this.b.sync(),this.b.offline);
  return {planId:id,id:p.noteId,status:'saved-locally' as const,syncCompleted:synced,fingerprint:p.after.fingerprint as string,fingerprintScope:'local-commit' as const};
 }
 async recoveryPreview(id:string){
  const p=await this.b.core.storage.read(key(id));if(p)await new OperationEngine(this.b.core).reconcile(key(id),p,async receipts=>{p.after=receipts[0]?.result.after;});if(!p||p.status!=='consumed'||!p.after)throw new Error('Completed recovery record unavailable');
  await this.b.sync();const current=await this.b.snapshot(p.noteId);if(current.fingerprint!==p.after.fingerprint)throw new Error('Note changed since this operation; recovery requires replanning');
  const undo=newOperationPlan('create-undo',{id:randomUUID(),status:'preview',createdAt:Date.now(),noteId:p.noteId,fingerprint:current.fingerprint});await this.b.core.storage.write('create-undo:'+undo.id,undo);
  return {planId:undo.id,id:p.noteId,before:{title:current.note.title},after:{moveToOfficialTrash:true},expiresInMinutes:30};
 }
 async recoveryApply(id:string,confirmed:boolean){
  if(!confirmed)throw new Error('Explicit confirmation required');const p=await this.b.core.storage.read('create-undo:'+id);
  if(!p||p.status!=='preview'||Date.now()-p.createdAt>1800000)throw new Error('Plan expired, consumed or unavailable');
  await this.b.sync();const now=await this.b.snapshot(p.noteId);if(now.fingerprint!==p.fingerprint)throw new Error('Note changed since this operation; recovery requires replanning');
  const engine=new OperationEngine(this.b.core);await engine.begin('create-undo:'+id,p,confirmed);await engine.unit('create-undo:'+id,p.noteId,async()=>{await this.b.core.db.notes.moveToTrash(p.noteId);return {trashed:true};});
  const synced=await engine.finish('create-undo:'+id,p,()=>this.b.sync(),this.b.offline);return {planId:id,id:p.noteId,status:'trashed' as const,syncCompleted:synced};
 }
}
