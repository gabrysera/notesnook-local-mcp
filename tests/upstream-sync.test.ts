import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {openCore as sourceOpenCore} from '../src/core.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const root=bundle?path.join(bundle,'runtime'):path.resolve(import.meta.dirname,'..');
const require=createRequire(path.join(root,'vendor/notesnook/packages/core/package.json'));
const Merger=require('./dist/cjs/api/sync/merger.js').default;
const openCore:typeof sourceOpenCore=bundle?(await import(pathToFileURL(path.join(root,'src/core.ts')).href)).openCore:sourceOpenCore;
async function isolated(){
 const core=await openCore('isolated official sync regression',await mkdtemp(path.join(tmpdir(),'nn-upstream-sync-')));
 // Exercise the real sender/collector and encrypted SQL. Only encryption payloads
 // and network transport are synthetic: no account, credentials or cloud writes.
 core.db.user.getDataEncryptionKeys=async()=>[{version:1,key:{}}] as any;
 core.storage.encryptMulti=async(_key:any,items:any[])=>items.map(()=>({cipher:'synthetic',iv:'synthetic'})) as any;
 const sync=core.db.syncer.sync as any;
 sync.uploadAttachments=async()=>{};
 sync.connection={send:async()=>{}};
 return {core,db:core.db,sync};
}

test('rejected upload preserves pending SQL state, restart and accepted retry clears it',async()=>{
 let {core,db,sync}=await isolated();const dir=core.dir;
 let id:string;
 try{
  id=await db.notes.add({title:'Synthetic upload retry'});
  sync.pushItem=async()=>false;
  await assert.rejects(sync.send('synthetic-device'),/Failed to send all items/);
  assert.equal((await db.notes.note(id)).synced,false);
 }finally{sync.connection=undefined;await core.close();}
 core=await openCore('isolated official sync regression',dir);db=core.db;sync=db.syncer.sync as any;
 try{
  assert.equal((await db.notes.note(id!)).synced,false);
  db.user.getDataEncryptionKeys=async()=>[{version:1,key:{}}] as any;
  core.storage.encryptMulti=async(_key:any,items:any[])=>items.map(()=>({cipher:'synthetic',iv:'synthetic'})) as any;
  sync.uploadAttachments=async()=>{};sync.pushItem=async()=>true;sync.connection={send:async()=>{}};
  assert.equal(await sync.send('synthetic-device'),true);assert.equal((await db.notes.note(id!)).synced,true);
 }finally{sync.connection=undefined;await core.close();}
});

test('partial batch rejection commits only accepted sync flags and retries remaining notes',async()=>{
 const {core,db,sync}=await isolated();const ids:string[]=[];
 try{
  for(let i=0;i<101;i++)ids.push(await db.notes.add({title:'Synthetic batch '+i}));
  let batches=0;sync.pushItem=async()=>++batches===1;
  await assert.rejects(sync.send('synthetic-device'),/Sent 100 out of 101/);
  let notes=await Promise.all(ids.map(id=>db.notes.note(id)));
  assert.equal(notes.filter(n=>n.synced).length,100);assert.equal(notes.filter(n=>!n.synced).length,1);
  sync.pushItem=async()=>true;await sync.send('synthetic-device');
  notes=await Promise.all(ids.map(id=>db.notes.note(id)));assert(notes.every(n=>n.synced));
 }finally{sync.connection=undefined;await core.close();}
});

test('future timestamps sync while a note changed during upload remains pending',async()=>{
 const {core,db,sync}=await isolated();
 try{
  const id=await db.notes.add({title:'Synthetic future timestamp'}),future=Date.now()+86400000;
  await db.sql().updateTable('notes').set({dateModified:future,synced:false}).where('id','=',id).execute();
  sync.pushItem=async()=>true;await sync.send('synthetic-device');assert.equal((await db.notes.note(id)).synced,true);
  await db.sql().updateTable('notes').set({synced:false}).where('id','=',id).execute();
  sync.pushItem=async()=>{await db.sql().updateTable('notes').set({dateModified:future+1}).where('id','=',id).execute();return true;};
  await sync.send('synthetic-device');assert.equal((await db.notes.note(id)).synced,false);
 }finally{sync.connection=undefined;await core.close();}
});

test('missing or null remote expiry does not crash the expired-trash merge branch',()=>{
 const merger=new Merger({});
 for(const expiryDate of [undefined,null]){
  const local={id:'synthetic',type:'trash',itemType:'note',dateModified:200,deleted:false,deletedBy:'expired',expiryDate:{value:10,dateModified:10}};
  assert.equal(merger.mergeItem({id:'synthetic',type:'note',dateModified:100,deleted:false,expiryDate},local),undefined);
  assert.equal(local.type,'trash');
 }
});

test('new sync staging table and unsynced indexes are created by official migrations',async()=>{
 const {core,sync,db}=await isolated();
 try{
  const tables=await db.sql().selectFrom('sqlite_master').select('name').where('type','=','table').execute();
  assert(tables.some(t=>t.name==='pendingsyncitems'));
  const indexes=await db.sql().selectFrom('sqlite_master').select('name').where('type','=','index').execute();
  assert(indexes.some(t=>t.name==='notes_unsynced'));
 }finally{sync.connection=undefined;await core.close();}
});
