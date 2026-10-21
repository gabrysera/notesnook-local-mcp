import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import * as sourceAdapter from '../src/official-core.js';
import {openCore as sourceOpenCore} from '../src/core.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const adapter:typeof sourceAdapter=bundle?await load('official-core'):sourceAdapter;
const openCore:typeof sourceOpenCore=bundle?(await load('core')).openCore:sourceOpenCore;
test('pinned official version compatibility reports a fixed code without guessing upgrade compatibility',()=>{
 adapter.assertOfficialVersion('8.1.3');
 for(const version of ['8.1.4',undefined,'unexpected-private-value'])assert.throws(()=>adapter.assertOfficialVersion(version),(e:any)=>e.code==='CORE_VERSION_UNSUPPORTED'&&!e.message.includes('unexpected-private-value'));
});
test('changed private SQL backing field fails before user code, then the transaction queue recovers',async()=>{
 const core=await openCore('isolated adapter backing contract',await mkdtemp(path.join(tmpdir(),'nn-core-contract-')));
 const original=core.db.sql;let called=false;
 try{
  const base=original();core.db.sql=()=>new Proxy(base,{});
  await assert.rejects(core.atomic(async()=>{called=true;}),(e:any)=>e.code==='CORE_ADAPTER_INCOMPATIBLE');assert.equal(called,false);
  core.db.sql=original;assert.equal(await core.atomic(async()=>17),17);
 }finally{core.db.sql=original;await core.close();}
});
test('nonwritable backing field and missing rollback cache reject before writes',async()=>{
 const core=await openCore('isolated adapter descriptor contract',await mkdtemp(path.join(tmpdir(),'nn-core-contract-'))),descriptor=Object.getOwnPropertyDescriptor(core.db,'_sql')!,cache=core.db.trash.buildCache;let called=false;
 try{
  Object.defineProperty(core.db,'_sql',{...descriptor,writable:false});
  await assert.rejects(core.atomic(async()=>{called=true;}),(e:any)=>e.code==='CORE_ADAPTER_INCOMPATIBLE');assert.equal(called,false);
  Object.defineProperty(core.db,'_sql',descriptor);core.db.trash.buildCache=undefined;
  await assert.rejects(core.atomic(async()=>{called=true;}),(e:any)=>e.code==='CORE_ADAPTER_INCOMPATIBLE');assert.equal(called,false);
  core.db.trash.buildCache=cache;assert.equal(await core.atomic(async()=>23),23);
 }finally{Object.defineProperty(core.db,'_sql',descriptor);core.db.trash.buildCache=cache;await core.close();}
});
test('typed nested transactions share the connection and restore the public accessor after rollback',async()=>{
 const core=await openCore('isolated adapter nested contract',await mkdtemp(path.join(tmpdir(),'nn-core-contract-'))),base=core.db.sql();
 try{
  await assert.rejects(core.atomic(async()=>{
   assert.notEqual(core.db.sql(),base);
   await core.db.sql().transaction().execute(async nested=>{assert.equal(nested,core.db.sql());await core.db.notebooks.add({title:'Nested rollback'});});
   throw new Error('Synthetic rollback');
  }),/Synthetic rollback/);
  assert.equal(core.db.sql(),base);assert.equal((await core.db.notebooks.all.items()).length,0);
  const first=core.atomic(async()=>{await core.db.notebooks.add({title:'A'});return 1;}),second=core.atomic(async()=>{await core.db.notebooks.add({title:'B'});return 2;});
  assert.deepEqual(await Promise.all([first,second]),[1,2]);assert.equal(core.db.sql(),base);assert.equal((await core.db.notebooks.all.items()).length,2);
 }finally{await core.close();}
});

test('an accessor that no longer follows the backing field is refused before user writes',async()=>{
 const core=await openCore('isolated adapter accessor contract',await mkdtemp(path.join(tmpdir(),'nn-core-contract-'))),original=core.db.sql,base=core.db.sql();let called=false;
 try{
  core.db.sql=()=>base;
  await assert.rejects(core.atomic(async()=>{called=true;}),(e:any)=>e.code==='CORE_ADAPTER_INCOMPATIBLE');assert.equal(called,false);
  core.db.sql=original;assert.equal(core.db.sql(),base);assert.equal(await core.atomic(async()=>29),29);
 }finally{core.db.sql=original;await core.close();}
});
