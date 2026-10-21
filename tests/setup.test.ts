import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SetupService, setupError } from '../src/setup-service.js';
import { startSetupServer } from '../src/setup-server.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const ServiceClass: typeof SetupService=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/setup-service.ts')).href)).SetupService:SetupService;
const startServer: typeof startSetupServer=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/setup-server.ts')).href)).startSetupServer:startSetupServer;
function fixture() {
 let initialized=false, ready=false, token:any, config:any, closed=0, syncOk=true, existingEmail:string|undefined;
 const core={storage:{getCryptoKey:async()=>ready?'dummy-key':undefined,read:async()=>config,write:async(_k:string,v:any)=>{config=v;}},
 db:{user:{getUser:async()=>ready||existingEmail?{email:existingEmail}:undefined,authenticateEmail:async()=>{token={scope:'auth:grant_types:mfa'};},authenticateMultiFactorCode:async()=>{token={scope:'password'};},authenticatePassword:async()=>{ready=true;token={scope:'notesnook.sync'};}},tokenManager:{getToken:async()=>token},mfa:{sendCode:async()=>{}},sync:async()=>syncOk,syncer:{sync:{autoSync:{stop:async()=>{}}}},notebooks:{parentId:async()=>undefined,all:{items:async()=>[{id:'b',title:'乙'},{id:'a',title:'甲'},{id:'deleted',title:'Deleted',deleted:true}]}}},close:async()=>{closed++;}};
 const service=new ServiceClass(async(create)=>{if(create)initialized=true;return initialized?core:undefined;});
 return {service, core, get config(){return config;},setConfig:(v:any)=>{config=v;},setExistingAccount:(email:string)=>{existingEmail=email;},failSync:()=>{syncOk=false;}, get closed(){return closed;}};
}
async function login(f:ReturnType<typeof fixture>) {
 assert.equal((await f.service.run('status')).configured,false);
 await f.service.run('initialize');assert.equal((await f.service.run('email',{email:'isolated@example.test'})).phase,'mfa');
 await f.service.run('verify-code',{method:'app',code:'dummy-code'});
 const data={password:'dummy-password'};assert.equal((await f.service.run('password',data)).ready,true);assert(!('password' in data));
}
test('setup login, sync and scope are staged, preserve order and refuse stale or unsafe saves',async()=>{
 const f=fixture();await login(f);
 await assert.rejects(f.service.run('scope',{notebookIds:['b'],allowUnfiled:false}),/SYNC_REQUIRED/);
 let state=await f.service.run('sync');assert.deepEqual(state.notebooks.map(n=>n.id),['b','a']);
 await assert.rejects(f.service.run('scope',{notebookIds:['denied'],allowUnfiled:false,scopeRevision:state.scopeRevision}),/SCOPE_CHANGED/);
 await assert.rejects(f.service.run('scope',{notebookIds:[],allowUnfiled:false,scopeRevision:state.scopeRevision}),/EMPTY_SCOPE/);
 state=await f.service.run('scope',{notebookIds:['b','b'],allowUnfiled:false,scopeRevision:state.scopeRevision});assert.deepEqual(f.config.notebookIds,['b']);
 const saved=JSON.stringify(f.config);
 await assert.rejects(f.service.run('scope',{notebookIds:['a'],allowUnfiled:true,scopeRevision:'stale'}),/SCOPE_CHANGED/);assert.equal(JSON.stringify(f.config),saved);
 state=await f.service.run('scope',{notebookIds:[],allowUnfiled:true,scopeRevision:state.scopeRevision});assert(state.allowUnfiled);assert.deepEqual(state.selectedIds,[]);
 f.failSync();await assert.rejects(f.service.run('sync'),/Sync did not complete/);assert.equal((await f.service.run('status')).syncedThisSession,false);
 assert(f.closed>10);
});
test('local setup API requires host, exact origin, access token and JSON; errors do not echo secrets',async()=>{
 const f=fixture(), local=await startServer(f.service);
 const token=new URL(local.url).hash.slice(1);
 const call=(action:string,body:any={},headers:any={})=>fetch(local.origin+'/api/'+action,{method:'POST',headers:{Origin:local.origin,'Content-Type':'application/json','X-Setup-Token':token,...headers},body:JSON.stringify(body)});
 try {
  for(const file of ['/setup.js','/scope-draft.js','/setup.css']){const asset=await fetch(local.origin+file);assert.equal(asset.status,200);assert((await asset.text()).length>500);}
  const page=await fetch(local.origin);assert.equal(page.status,200);assert((page.headers.get('content-security-policy')||'').includes("frame-ancestors 'none'"));assert.equal(page.headers.get('cache-control'),'no-store');assert(!(await page.text()).includes(token));
  assert.equal((await call('status',{}, {'X-Setup-Token':'wrong'})).status,403);
  assert.equal((await call('status',{}, {'X-Setup-Token':'é'.repeat(64)})).status,403);
  assert.equal((await call('status',{}, {Origin:'https://untrusted.example'})).status,403);
  assert.equal((await call('status',{}, {Origin:''})).status,403);
  const hostStatus=await new Promise<number>(resolve=>{const req=request(local.origin+'/api/status',{method:'POST',headers:{Host:'untrusted.example',Origin:local.origin,'Content-Type':'application/json','X-Setup-Token':token}},res=>{res.resume();resolve(res.statusCode!);});req.end('{}');});assert.equal(hostStatus,403);
  assert.equal((await call('status',{}, {'Content-Type':'text/plain'})).status,403);
  assert.equal((await call('status')).status,200);
  const error=await call('unknown',{password:'DO-NOT-ECHO-DUMMY'});assert.equal(error.status,400);assert(!(await error.text()).includes('DO-NOT-ECHO-DUMMY'));
  const malformed=await fetch(local.origin+'/api/status',{method:'POST',headers:{Origin:local.origin,'Content-Type':'application/json','X-Setup-Token':token},body:'{dummy-secret'});assert.equal(malformed.status,400);assert(!(await malformed.text()).includes('dummy-secret'));
 }finally{await local.close();}
 assert(!setupError('密码认证',new Error('arbitrary-private-error')).includes('arbitrary-private-error'));
});

test('idle setup service closes and does not remain listening',async()=>{
 const f=fixture(),local=await startServer(f.service,{idleMs:40});
 await new Promise<void>(resolve=>local.server.once('close',resolve));
 await assert.rejects(fetch(local.origin));
});

test('expired local account cannot be silently replaced by another login',async()=>{
 const f=fixture();await f.service.run('initialize');f.setExistingAccount('original@example.test');
 await assert.rejects(f.service.run('email',{email:'other@example.test'}),/ACCOUNT_MISMATCH/);
 assert.equal((await f.service.run('email',{email:'ORIGINAL@example.test'})).phase,'mfa');
});

test('notebook management requires separate explicit local opt-in and legacy saves preserve it',async()=>{
 const f=fixture();await login(f);let s=await f.service.run('sync');assert.equal(s.allowNotebookManagement,false);
 s=await f.service.run('scope',{notebookIds:['a'],allowUnfiled:false,scopeRevision:s.scopeRevision});assert.equal(f.config.allowNotebookManagement,false);
 s=await f.service.run('scope',{notebookIds:['a'],allowUnfiled:false,allowNotebookManagement:true,scopeRevision:s.scopeRevision});assert.equal(s.allowNotebookManagement,true);
 s=await f.service.run('scope',{notebookIds:['b'],allowUnfiled:false,scopeRevision:s.scopeRevision});assert.equal(f.config.allowNotebookManagement,true);
 await assert.rejects(f.service.run('scope',{notebookIds:['b'],allowUnfiled:false,allowNotebookManagement:'true',scopeRevision:s.scopeRevision}),/INVALID_INPUT/);
});
