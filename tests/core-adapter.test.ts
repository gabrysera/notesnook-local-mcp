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
async function isolated(){return openCore('isolated public transaction contract',await mkdtemp(path.join(tmpdir(),'nn-core-contract-')));}

test('unsupported core versions are refused without exposing unknown values',()=>{
 adapter.assertOfficialVersion('8.1.3');
 for(const version of ['8.1.4',undefined,'unexpected-private-value'])assert.throws(()=>adapter.assertOfficialVersion(version),(e:any)=>e.code==='CORE_VERSION_UNSUPPORTED'&&!e.message.includes('unexpected-private-value'));
});

test('invalid public transaction objects reject before user writes and the queue recovers',async()=>{
 const core=await isolated(),original=core.db.transaction;let called=false;
 try{
  core.db.transaction=(async fn=>fn(core.db as any)) as any;
  await assert.rejects(core.atomic(async()=>{called=true;}),(e:any)=>e.code==='CORE_ADAPTER_INCOMPATIBLE');assert.equal(called,false);
  core.db.transaction=original;assert.equal(await core.atomic(async()=>17),17);
 }finally{core.db.transaction=original;await core.close();}
});

test('public nested transactions, retained bridge facade and SQL records roll back together',async()=>{
 const core=await isolated(),db=core.db,base=db.sql();
 try{
  await assert.rejects(core.atomic(async()=>{
   assert.notEqual(db.sql(),base);assert.equal(db.sql().isTransaction,true);
   await db.transaction(async tx=>{
    assert.equal(tx.sql(),db.sql());
    await db.notebooks.add({title:'Nested rollback'});
    await core.atomic(async()=>{await db.notebooks.add({title:'Joined rollback'});});
    await core.storage.write('plan:nested-contract',{status:'preview',createdAt:Date.now(),items:[]});
   });
   throw new Error('Synthetic rollback');
  }),/Synthetic rollback/);
  assert.equal(db.sql(),base);assert.equal((await db.notebooks.all.items()).length,0);assert.equal(await core.storage.read('plan:nested-contract'),undefined);
  const first=core.atomic(async()=>{await db.notebooks.add({title:'A'});return 1;}),second=core.atomic(async()=>{await db.notebooks.add({title:'B'});return 2;});
  assert.deepEqual(await Promise.all([first,second]),[1,2]);assert.equal(db.sql(),base);assert.equal((await db.notebooks.all.items()).length,2);
 }finally{await core.close();}
});

test('native after-commit effects and events are suppressed on rollback and emitted on commit',async()=>{
 const core=await isolated(),db=core.db,effects:string[]=[],events:string[]=[];
 const event='synthetic-bridge-transaction';(db.eventManager as any).subscribe(event,(value:string)=>events.push(value));
 try{
  await assert.rejects(core.atomic(async()=>{
   (db.eventManager as any).publish(event,'rolled-back');
   await db.transaction(async tx=>{tx.afterCommit(()=>effects.push('rolled-back'));});
   assert.deepEqual(events,[]);throw Error('Synthetic rollback');
  }),/Synthetic rollback/);
  assert.deepEqual(effects,[]);assert.deepEqual(events,[]);
  await core.atomic(async()=>{
   (db.eventManager as any).publish(event,'committed');
   await db.transaction(async tx=>{tx.afterCommit(()=>effects.push('committed'));});
   assert.deepEqual(events,[]);assert.deepEqual(effects,[]);
  });
  assert.deepEqual(effects,['committed']);assert.deepEqual(events,['committed']);
 }finally{await core.close();}
});

test('detached async work cannot reuse a completed transaction scope',async()=>{
 const core=await isolated();let release!:()=>void,late!:Promise<unknown>;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 try{
  await core.atomic(async()=>{late=gate.then(()=>core.db.notebooks.add({title:'Must not write after commit'}));});
  release();await assert.rejects(late,(e:any)=>e.code==='CORE_TRANSACTION_CLOSED');assert.equal((await core.db.notebooks.all.items()).length,0);
 }finally{await core.close();}
});
