import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {SetupService as SourceService,setupError as sourceError} from '../src/setup-service.js';
import {startSetupServer as sourceServer} from '../src/setup-server.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=(n:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',n+'.ts')).href);
const Service:typeof SourceService=bundle?(await load('setup-service')).SetupService:SourceService;
const setupError:typeof sourceError=bundle?(await load('setup-service')).setupError:sourceError;
const startServer:typeof sourceServer=bundle?(await load('setup-server')).startSetupServer:sourceServer;
function fixture(){
 let token:any,openError:any,codeError:any,syncError:any,syncResult=true,closed=0,stopped=0;
 const config={notebookIds:['book'],allowUnfiled:false,allowNotebookManagement:true,loginSyncPassedAt:123};
 const user={email:'original@example.test'};
 const core:any={storage:{getCryptoKey:async()=>'fixture-key',read:async()=>config,write:async()=>{throw Error('must not overwrite saved scope');}},db:{user:{getUser:async()=>user,authenticateEmail:async()=>{token={scope:'auth:grant_types:mfa'};},authenticateMultiFactorCode:async()=>{if(codeError)throw codeError;token={scope:'password'};},authenticatePassword:async()=>{token={scope:'notesnook.sync'};}},tokenManager:{getToken:async()=>token},mfa:{sendCode:async()=>{}},notebooks:{parentId:async()=>undefined,all:{items:async()=>[{id:'book',title:'Synthetic'}]}},sync:async()=>{if(syncError){if(syncError.message==='Unauthorized.')token=undefined;throw syncError;}return syncResult;},syncer:{sync:{autoSync:{stop:async()=>{await Promise.resolve();stopped++;}}}}},close:async()=>{closed++;}};
 const service=new Service(async()=>{if(openError)throw openError;return core;});
 return {service,core,config,expire:()=>{token=undefined;},openError:(e:any)=>{openError=e;},codeError:(e:any)=>{codeError=e;},syncError:(e:any)=>{syncError=e;},syncFalse:()=>{syncResult=false;},get closed(){return closed;},get stopped(){return stopped;}};
}
async function login(f:ReturnType<typeof fixture>){await f.service.run('email',{email:'original@example.test'});await f.service.run('verify-code',{method:'app',code:'fixture-code'});return f.service.run('password',{password:'fixture-password'});}

test('locked keyring scrubs submitted credentials even when opening fails, then permits a safe retry',async()=>{
 const f=fixture(),before=JSON.stringify(f.config),data={password:'PRIVATE_PASSWORD',code:'PRIVATE_CODE'};f.openError(Error('KEYRING_REQUIRED'));
 await assert.rejects(f.service.run('password',data),/KEYRING_REQUIRED/);assert.deepEqual(data,{});assert.equal(f.closed,0);assert.equal(JSON.stringify(f.config),before);
 f.openError(undefined);assert.equal((await f.service.run('status')).phase,'email');assert.equal((await login(f)).ready,true);
});
test('status notices expired sessions and reauthentication cannot reuse previous sync approval',async()=>{
 const f=fixture();await login(f);assert.equal((await f.service.run('sync')).syncedThisSession,true);f.expire();const state=await f.service.run('status');
 assert.equal(state.ready,false);assert.equal(state.phase,'email');assert.equal(state.syncedThisSession,false);assert.deepEqual(state.notebooks,[]);
 await login(f);await assert.rejects(f.service.run('scope',{notebookIds:['book'],allowUnfiled:false,scopeRevision:state.scopeRevision}),/SYNC_REQUIRED/);assert.equal(f.config.loginSyncPassedAt,123);
});
test('bad MFA code clears its input but preserves the stage for resend and retry',async()=>{
 const f=fixture();await f.service.run('email',{email:'original@example.test'});f.codeError(Object.assign(Error('Invalid code.'),{code:'invalid_grant',data:'PRIVATE_TOKEN'}));const data={method:'email',code:'PRIVATE_CODE'};
 await assert.rejects(f.service.run('verify-code',data),/Invalid code/);assert(!('code' in data));assert.equal((await f.service.run('status')).phase,'mfa');assert(setupError('验证验证码',Error('Invalid code.')).includes('MFA_CODE_REJECTED'));
 await f.service.run('send-code');f.codeError(undefined);assert.equal((await f.service.run('verify-code',{method:'app',code:'valid'})).phase,'password');
});
test('transient network error preserves authentication stage and saved scope without replacing credentials',async()=>{
 const f=fixture();await f.service.run('email',{email:'original@example.test'});const e=new TypeError('PRIVATE_URL',{cause:{code:'ECONNRESET'}});f.codeError(e);
 await assert.rejects(f.service.run('verify-code',{method:'app',code:'PRIVATE_CODE'}));assert.equal((await f.service.run('status')).phase,'mfa');assert(setupError('验证验证码',e).includes('NETWORK_FAILURE'));assert(!setupError('验证验证码',e).includes('PRIVATE'));
 f.codeError(undefined);assert.equal((await f.service.run('verify-code',{method:'app',code:'valid'})).phase,'password');
});
test('explicit restart forgets only page authentication progress and retains original-account protection',async()=>{
 const f=fixture();await f.service.run('email',{email:'original@example.test'});const before=JSON.stringify(f.config);assert.equal((await f.service.run('restart-auth')).phase,'email');
 await assert.rejects(f.service.run('verify-code',{method:'app',code:'old'}),/AUTH_RESTART_REQUIRED/);await assert.rejects(f.service.run('email',{email:'another@example.test'}),/ACCOUNT_MISMATCH/);assert.equal(JSON.stringify(f.config),before);
 await login(f);await assert.rejects(f.service.run('restart-auth'),/ALREADY_SIGNED_IN/);
});
test('failed sync always stops background sync and never leaves saving enabled',async()=>{
 for(const mode of ['false','throw']){const f=fixture();await login(f);await f.service.run('sync');const before=JSON.stringify(f.config);if(mode==='false')f.syncFalse();else f.syncError(Object.assign(Error('PRIVATE_NETWORK'),{code:'ECONNRESET'}));
  await assert.rejects(f.service.run('sync'));assert.equal(f.stopped,2);assert.equal((await f.service.run('status')).syncedThisSession,false);assert.equal(JSON.stringify(f.config),before);
 }
});
test('API exposes a fixed recovery instruction only for actual authentication expiration',async()=>{
 const f=fixture();await login(f);const local=await startServer(f.service),token=new URL(local.url).hash.slice(1);
 const call=()=>fetch(local.origin+'/api/sync',{method:'POST',headers:{Origin:local.origin,'Content-Type':'application/json','X-Setup-Token':token},body:'{}'});
 try{
  f.syncError(Object.assign(Error('PRIVATE_NETWORK'),{code:'ECONNRESET',recovery:'restart-authentication'}));let response=await call(),data=await response.json();assert.equal(response.status,400);assert.equal(data.recovery,undefined);assert(!JSON.stringify(data).includes('PRIVATE'));
  f.syncError(Error('Unauthorized.'));response=await call();data=await response.json();assert.equal(response.status,400);assert.equal(data.recovery,'restart-authentication');assert(!JSON.stringify(data).includes('original@example.test'));assert.equal((await f.service.run('status')).phase,'email');
 }finally{await local.close();}
});
test('TLS errors distinguish certificate problems without recommending insecure retries',()=>{
 const result=setupError('官方服务同步',{cause:{code:'CERT_HAS_EXPIRED'},message:'PRIVATE_CERT_URL'});assert(result.includes('TLS_CONNECTION_FAILED'));assert(result.includes('do not disable certificate verification'));assert(!result.includes('PRIVATE'));
});
