import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCore} from '../src/core.js';
import {Bridge} from '../src/bridge.js';
import {makeMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const BridgeClass:typeof Bridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:Bridge;
const serverFactory:typeof makeMcp=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/mcp.ts')).href)).makeMcp:makeMcp;
test('isolated official core notebook creation, hierarchy, authorization, stale plans and recovery',async()=>{
 const core=await openCore('isolated notebook test passphrase',await mkdtemp(path.join(tmpdir(),'nn-books-'))),b=new BridgeClass(core,true),db=core.db;
 try{
  const a=await db.notebooks.add({title:'A'}),c=await db.notebooks.add({title:'C'}),hidden=await db.notebooks.add({title:'Hidden'});
  const server=serverFactory(b),client=new Client({name:'isolated-notebook-test',version:'1'});
  const [st,ct]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
  try {
   const tools=(await client.listTools()).tools;assert.equal(tools.length,19);assert(tools.some(t=>t.name==='notes_notebooks_preview'));
   const denied=await client.callTool({name:'notes_notebooks_preview',arguments:{changes:[{action:'delete',id:a}]}});assert.equal(denied.isError,true);
  }finally{await client.close();await server.close();}
  const config={notebookIds:[a,c],allowUnfiled:false,testOnly:true,loginSyncPassedAt:Date.now(),allowNotebookManagement:false};
  await core.storage.write('bridge-config',config);
  await assert.rejects(b.notebooksPreview([{action:'create',title:'New'}]),/Enable notebook management/);
  config.allowNotebookManagement=true;await core.storage.write('bridge-config',config);
  const p=await b.notebooksPreview([{action:'create',title:'New',parentId:a}]);const id=p.changes[0].id;
  assert.equal((await db.notebooks.all.items()).length,3);
  assert.equal((await b.notebooksApply(p.planId,true)).results[0].status,'saved-locally');
  assert.equal(await db.notebooks.parentId(id),a);assert((await b.config()).notebookIds.includes(id));
  await assert.rejects(b.notebooksApply(p.planId,true),/consumed/);
  await assert.rejects(b.notebooksPreview([{action:'update',id:a,parentId:id}]),/cycle/);
  await assert.rejects(b.notebooksPreview([{action:'update',id,parentId:hidden}]),/authorized/);
  await assert.rejects(b.notebooksPreview([{action:'update',id:a,parentId:c},{action:'update',id:c,parentId:a}]),/cycle/);
  const move=await b.notebooksPreview([{action:'update',id,title:'Renamed',parentId:c}]);
  assert.equal((await b.notebooksApply(move.planId,true)).results[0].status,'saved-locally');
  assert.equal(await db.notebooks.parentId(id),c);
  const undo=await b.notebooksRecoveryPreview(move.planId);assert.equal((await b.notebooksApply(undo.planId,true)).results[0].status,'saved-locally');assert.equal(await db.notebooks.parentId(id),a);
  const toRoot=await b.notebooksPreview([{action:'update',id,parentId:null}]);await b.notebooksApply(toRoot.planId,true);assert(!await db.notebooks.parentId(id));
  const expired=await b.notebooksPreview([{action:'update',id,title:'Expired'}]);const record=await core.storage.read('notebook-plan:'+expired.planId);record.createdAt=0;await core.storage.write('notebook-plan:'+expired.planId,record);await assert.rejects(b.notebooksApply(expired.planId,true),/expired/);
  const stale=await b.notebooksPreview([{action:'update',id,title:'Stale'}]);await db.notebooks.add({id,title:'Remote'});
  assert.equal((await b.notebooksApply(stale.planId,true)).results[0].status,'skipped-changed');
  const root=await b.notebooksPreview([{action:'create',title:'Empty'}]);await b.notebooksApply(root.planId,true);
  const remove=await b.notebooksRecoveryPreview(root.planId);assert.equal((await b.notebooksApply(remove.planId,true)).results[0].status,'saved-locally');assert(!(await b.config()).notebookIds.includes(root.changes[0].id));
  const nonempty=await b.notebooksPreview([{action:'create',title:'Occupied'}]);await b.notebooksApply(nonempty.planId,true);
  const note=await db.notes.add({title:'Preserved'});await db.notes.addToNotebook(nonempty.changes[0].id,note);
  await assert.rejects(b.notebooksRecoveryPreview(nonempty.planId),/empty|changed/);
  assert.equal((await db.notes.note(note)).title,'Preserved');
  await db.relations.add({id:a,type:'notebook'},{id:hidden,type:'notebook'});
  await assert.rejects(b.notebooksPreview([{action:'update',id:a,parentId:c}]),/authorized/);
  const rename=await b.notebooksPreview([{action:'update',id:c,title:'C2'}]);await core.storage.write('bridge-config',{...await b.config(),notebookIds:[a,id]});
  assert.equal((await b.notebooksApply(rename.planId,true)).results[0].status,'skipped-changed');
 }finally{await core.close();}
});

test('recovery of a combined create and rename/reparent batch preserves existing notes',async()=>{
 const core=await openCore('isolated combined recovery passphrase',await mkdtemp(path.join(tmpdir(),'nn-combined-'))),b=new BridgeClass(core,true),db=core.db;
 try{
  const parent=await db.notebooks.add({title:'Project'}),child=await db.notebooks.add({title:'Idea'});
  await db.relations.add({id:parent,type:'notebook'},{id:child,type:'notebook'});
  const note=await db.notes.add({title:'Keep'});await db.notes.addToNotebook(child,note);
  await core.storage.write('bridge-config',{notebookIds:[parent,child],testOnly:true,loginSyncPassedAt:Date.now(),allowNotebookManagement:true});
  const plan=await b.notebooksPreview([{action:'create',title:'Acceptance'},{action:'update',id:child,title:'Idea preview',parentId:null}]);await b.notebooksApply(plan.planId,true);
  const undo=await b.notebooksRecoveryPreview(plan.planId);
  const normalSync=b.sync.bind(b);b.sync=async()=>{throw new Error('private-network-detail');};
  await assert.rejects(b.notebooksApply(undo.planId,true),/sync failed before execution/);
  const pending=await core.storage.read('notebook-plan:'+undo.planId);assert.equal(pending.status,'preview');assert.equal(pending.lastAttempt.stage,'SYNC_BEFORE_EXECUTION');assert.equal(pending.lastAttempt.notebookWritesStarted,false);assert(!JSON.stringify(pending.lastAttempt).includes('private-network-detail'));
  assert.equal((await db.notebooks.notebook(child)).title,'Idea preview');
  b.sync=normalSync;const result=await b.notebooksApply(undo.planId,true);
  assert(result.results.every((r:any)=>r.status==='saved-locally'));assert.equal(await db.notebooks.parentId(child),parent);assert.equal((await db.notebooks.notebook(child)).title,'Idea');assert.equal((await db.notes.note(note)).title,'Keep');
 }finally{await core.close();}
});
