import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {openCore as sourceCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=(n:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',n+'.ts')).href);
const openCore:typeof sourceCore=bundle?(await load('core')).openCore:sourceCore,Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
test('reader follows reopened core sessions and rechecks current authorization without cached plaintext or scope',async()=>{
 const pass='isolated reader session contract';let first=await openCore(pass,await mkdtemp(path.join(tmpdir(),'nn-reader-first-')));const id=first.newNotebookId(),bridge=new Bridge(first,true);
 const book=await first.db.notebooks.add({title:'First'});await first.db.notes.add({id,title:'First session',content:{type:'tiptap',data:'<p>First fixture</p>'}});await first.db.notes.addToNotebook(book,id);await first.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});assert.equal((await bridge.read(id)).note.title,'First session');await first.close();
 const second=await openCore(pass,await mkdtemp(path.join(tmpdir(),'nn-reader-second-')));bridge.core=second;
 try{const nextBook=await second.db.notebooks.add({title:'Second'});await second.db.notes.add({id,title:'Second session',content:{type:'tiptap',data:'<p>Second fixture</p>'}});await second.db.notes.addToNotebook(nextBook,id);const config={testOnly:true,notebookIds:[nextBook],loginSyncPassedAt:Date.now()};await second.storage.write('bridge-config',config);
  const read=await bridge.read(id,true);assert.equal(read.note.title,'Second session');assert(read.content.data.includes('Second fixture'));assert(!read.content.data.includes('First fixture'));assert('fingerprint' in read.blockInventory);assert.equal(read.blockInventory.fingerprint,read.fingerprint);
  const other=await second.db.notebooks.add({title:'Other authorized scope'});await second.storage.write('bridge-config',{...config,notebookIds:[other]});await assert.rejects(bridge.read(id),/outside test notebook scope/);await assert.rejects(bridge.blocks(id,0,100,read.fingerprint),/outside test notebook scope/);
 }finally{await second.close();}
});
