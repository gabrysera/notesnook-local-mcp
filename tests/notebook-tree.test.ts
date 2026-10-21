import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCore} from '../src/core.js';
import {Bridge} from '../src/bridge.js';
import {notebookTree} from '../src/notebook-tree.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const treeReader:typeof notebookTree=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/notebook-tree.ts')).href)).notebookTree:notebookTree;
const BridgeClass:typeof Bridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:Bridge;
test('official notebook relations yield stable hierarchy; display never grants descendants or reveals hidden ancestors',async()=>{
 const core=await openCore('isolated hierarchy passphrase',await mkdtemp(path.join(tmpdir(),'nn-tree-'))),b=new BridgeClass(core,true),db=core.db;
 try {
  const child=await db.notebooks.add({title:'同名'}),other=await db.notebooks.add({title:'另一个根'}),root=await db.notebooks.add({title:'课程'}),sibling=await db.notebooks.add({title:'同名'}),leaf=await db.notebooks.add({title:'深层'});
  await db.relations.add({id:root,type:'notebook'},{id:child,type:'notebook'});
  await db.relations.add({id:root,type:'notebook'},{id:sibling,type:'notebook'});
  await db.relations.add({id:child,type:'notebook'},{id:leaf,type:'notebook'});
  // The official query has no creation-order contract. Generated IDs can
  // change its row order; the tree must retain the order actually supplied.
  const sourceIds=(await db.notebooks.all.items()).map(n=>n.id);
  const childFirst=sourceIds.indexOf(child)<sourceIds.indexOf(sibling);
  const rootBranch=childFirst?[root,child,leaf,sibling]:[root,sibling,child,leaf];
  const expected=sourceIds.indexOf(other)<sourceIds.indexOf(root)?[other,...rootBranch]:[...rootBranch,other];
  const all=await treeReader(core);
  assert.deepEqual(all.map(n=>n.id),expected);
  assert.deepEqual(all.find(n=>n.id===leaf)?.path.map(n=>n.title),['课程','同名','深层']);assert.equal(all.find(n=>n.id===leaf)?.depth,2);
  const note=await db.notes.add({title:'child-only note'});await db.notes.addToNotebook(child,note);
  const config=async(ids:string[])=>core.storage.write('bridge-config',{notebookIds:ids,allowUnfiled:false,testOnly:true,loginSyncPassedAt:Date.now()});
  await config([root]);assert.equal((await b.search()).length,0);await assert.rejects(b.read(note));assert.equal((await b.notebooks()).length,1);
  await config([child]);const scoped=await b.notebooks();assert.equal(scoped[0].parentOutsideScope,true);assert.equal(scoped[0].parentId,null);assert.deepEqual(scoped[0].path,[{id:child,title:'同名'}]);assert(!JSON.stringify(scoped).includes(root));assert(!JSON.stringify(scoped).includes('课程'));
  await config([root,child,leaf]);const read=await b.read(note);assert.deepEqual(read.notebookPaths[0].path.map(n=>n.title),['课程','同名']);
 }finally{await core.close();}
});
test('cyclic and missing parent metadata cannot hide notes or loop indefinitely',async()=>{
 const fake={db:{notebooks:{all:{items:async()=>[{id:'a',title:'A'},{id:'b',title:'B'},{id:'c',title:'C'}]},parentId:async(id:string)=>({a:'b',b:'a',c:'missing'}[id])}}};
 const tree=await treeReader(fake);assert.equal(tree.length,3);assert.equal(new Set(tree.map(n=>n.id)).size,3);assert(tree.find(n=>n.id==='c')?.parentOutsideScope);
});
