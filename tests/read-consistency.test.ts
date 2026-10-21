import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCore as sourceCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=async(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const openCore:typeof sourceCore=bundle?(await load('core')).openCore:sourceCore;
const Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
test('one synced read returns body and blocks; fingerprint-bound pages avoid network without bypassing preview/apply sync, scope or conflicts',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-consistent-')),core=await openCore('isolated consistency test passphrase',dir),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'Allowed'}),id=await core.db.notes.add({title:'Original',content:{type:'tiptap',data:Array.from({length:105},(_,i)=>`<p data-block-id="p${i}">${i}</p>`).join('')}});await core.db.notes.addToNotebook(book,id);const config={testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()};await core.storage.write('bridge-config',config);
  let calls=0;b.sync=async()=>{calls++;};
  const read=await b.read(id,true);assert(read.blockInventory&&'blocks' in read.blockInventory);assert.equal(calls,1);assert.equal(read.blockInventory.total,105);assert.equal(read.blockInventory.blocks.length,100);assert.equal(read.blockInventory.fingerprint,read.fingerprint);assert.equal(read.blockInventory.readConsistency,'same-synced-read');
  const preview=await b.preview([{id,title:'Planned'}]);assert.equal(calls,2);
  b.sync=async()=>{calls++;throw new Error('Injected sync failure');};
  const page=await b.blocks(id,100,100,read.fingerprint);assert.equal(calls,2);assert.equal(page.blocks.length,5);assert.equal(page.hasMore,false);assert(page.readConsistency.includes('remote sync not run'));
  await assert.rejects(b.blocks(id),/Injected sync/);await assert.rejects(b.preview([{id,title:'Blocked'}]),/Injected sync/);await assert.rejects(b.apply(preview.planId,true),/Injected sync/);
  assert.equal((await b.snapshot(id)).note.title,'Original');
  await assert.rejects(b.blocks(id,0,100,'a'.repeat(64)),(e:any)=>e.code==='BLOCK_SNAPSHOT_CHANGED');
  await core.db.notes.add({id,title:'Local change'});await assert.rejects(b.blocks(id,0,100,read.fingerprint),(e:any)=>e.code==='BLOCK_SNAPSHOT_CHANGED');
  const current=await b.snapshot(id);await core.storage.write('bridge-config',{...config,notebookIds:['not-authorized']});await assert.rejects(b.blocks(id,0,100,current.fingerprint),/outside test notebook/);
 }finally{await core.close();}
});
