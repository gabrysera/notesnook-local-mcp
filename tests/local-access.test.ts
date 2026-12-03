import test from 'node:test';
import assert from 'node:assert/strict';
import {withSession} from '../src/local-access.js';
import type {CoreSession} from '../src/core-contract.js';
function fixture(valid=true){
 let closed=0,synced=0;
 const core={db:{tokenManager:{getToken:async()=>({scope:valid?'notesnook.sync':'auth:grant_types:mfa'})},user:{getUser:async()=>({})},sync:async()=>{synced++;return true;},syncer:{sync:{autoSync:{stop:async()=>{}}}}},storage:{getCryptoKey:async()=>true,read:async()=>({testOnly:true,notebookIds:['diary'],loginSyncPassedAt:1})},atomic:async(fn:any)=>fn(),close:async()=>{closed++;}} as unknown as CoreSession;
 return {core,closed:()=>closed,synced:()=>synced};
}
test('passes a signed-in core and saved scope, sync is explicit, closes on success',async()=>{
 const f=fixture();
 assert.equal(await withSession(f.core,async s=>{assert.equal(s.db,f.core.db);s.assertNotebook('diary');assert.throws(()=>s.assertNotebook('other'));assert.equal(f.synced(),0);await s.sync();return 7;}),7);
 assert.equal(f.closed(),1);assert.equal(f.synced(),1);
});
test('closes on callback failure or invalid session; no implicit sync',async()=>{
 const f=fixture();await assert.rejects(withSession(f.core,async()=>{throw Error('synthetic');}),/synthetic/);assert.equal(f.closed(),1);assert.equal(f.synced(),0);
 const bad=fixture(false);await assert.rejects(withSession(bad.core,async()=>assert.fail('must not run')),/sign-in required/);assert.equal(bad.closed(),1);
});
