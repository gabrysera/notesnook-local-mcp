import {pathToFileURL} from 'node:url';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
const [runtime,mode,profile,manifest,kind='notes']=process.argv.slice(2);
const {openCore}=await import(pathToFileURL(path.join(runtime,'src/core.ts')).href);
const {Bridge}=await import(pathToFileURL(path.join(runtime,'src/bridge.ts')).href);
const core=await openCore('isolated cross-core migration passphrase',profile),bridge=new Bridge(core,true);
try{
 if(mode==='create'){
  const book=await core.db.notebooks.add({title:'Synthetic migration book'}),child=await core.db.notebooks.add({title:'Synthetic migration child'});
  await core.db.relations.add({id:book,type:'notebook'},{id:child,type:'notebook'});
  const note=await core.db.notes.add({title:'Before migration',content:{type:'tiptap',data:'<p>Preserve <strong>format</strong> and 中文</p>'}}),pendingNote=await core.db.notes.add({title:'Pending before migration'});
  await core.db.notes.addToNotebook(child,note,pendingNote);
  await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book,child],loginSyncPassedAt:Date.now(),allowNotebookManagement:true});
  const m:any={book,child,note,pendingNote,body:(await bridge.read(note)).content.data};
  if(kind==='notes'){
   const preview=await bridge.preview([{id:note,title:'Committed before migration',tags:['Synthetic']}]),applied=await bridge.apply(preview.planId,true);
   if(applied.results[0].status!=='saved-locally')throw Error('Baseline commit failed');
   m.committedPlan=preview.planId;m.pendingPlan=(await bridge.preview([{id:pendingNote,title:'Pending applied after migration'}])).planId;
  }else{
   m.trashPlan=(await bridge.notebooksPreview([{action:'trash',id:book}])).planId;
   if(kind==='trash')await bridge.notebooksApply(m.trashPlan,true);
  }
  await writeFile(manifest,JSON.stringify(m));
 }else{
  const m=JSON.parse(await readFile(manifest,'utf8'));
  if(kind==='notes'){
   const state=await bridge.read(m.note),status=await bridge.operationStatus(m.committedPlan);
   if(mode==='migrate'){
    if(state.note.title!=='Committed before migration'||state.content.data!==m.body||status.localCommittedUnits.length!==1)throw Error('Migrated note or receipt differs');
    const undo=await bridge.recoveryPreview(m.committedPlan);await bridge.apply(undo.planId,true);
    if((await bridge.apply(m.pendingPlan,true)).results[0].status!=='saved-locally')throw Error('Pending plan lost compatibility');
   }else if(mode==='reopen'){
    if(state.note.title!=='Before migration'||state.content.data!==m.body||(await bridge.read(m.pendingNote)).note.title!=='Pending applied after migration')throw Error('Reopened migration result differs');
   }else if(state.note.title!=='Committed before migration'||status.localCommittedUnits.length!==1)throw Error('Restored baseline differs');
  }else if(mode==='migrate'){
   if(kind==='trash-preview')await bridge.notebooksApply(m.trashPlan,true);
   const undo=await bridge.notebooksRecoveryPreview(m.trashPlan);await bridge.notebooksApply(undo.planId,true);
   if((await bridge.notebooks()).length!==2||(await bridge.read(m.note)).content.data!==m.body)throw Error('Historical notebook recovery failed');
  }else if(mode==='reopen'){
   if((await bridge.notebooks()).length!==2||await core.db.notebooks.parentId(m.child)!==m.book)throw Error('Reopened notebook graph differs');
  }else if((await bridge.notebooks()).length!==(kind==='trash'?0:2))throw Error('Restored baseline notebook graph differs');
 }
}finally{await core.close();}
console.log(JSON.stringify({state:'passed',mode,kind,account:'synthetic',network:'not-run'}));
