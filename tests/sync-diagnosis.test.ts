import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as source from '../src/sync-diagnosis.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const {runSyncDiagnosis,syncFailureCode}:typeof source=bundle?await import(pathToFileURL(path.join(bundle,'runtime/src/sync-diagnosis.ts')).href):source;
function fixture(sync:()=>Promise<any>){
 const events:string[]=[],original=()=>{};
 const core:any={db:{sync:async()=>{events.push('sync');return sync();},syncer:{sync:{logger:{error:original},autoSync:{stop:async()=>{events.push('stop');}}}}},close:async()=>{events.push('close');}};
 return {core,events,original,run:()=>runSyncDiagnosis({unlock:async()=>{events.push('unlock');return 'PRIVATE_SECRET';},open:async secret=>{assert.equal(secret,'PRIVATE_SECRET');events.push('open');return core;}})};
}
test('diagnostic succeeds only on explicit sync success and performs cleanup in order',async()=>{
 const f=fixture(async()=>true),r=await f.run();assert.equal(r.exitCode,0);assert(r.report.success);assert(r.report.syncCompleted);assert.deepEqual(f.events,['unlock','open','sync','stop','close']);assert.equal(f.core.db.syncer.sync.logger.error,f.original);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('false, missing and truthy nonboolean sync results never produce a successful exit',async()=>{
 for(const result of [false,undefined,'true']){const f=fixture(async()=>result),r=await f.run();assert.equal(r.exitCode,1);assert.equal(r.report.failure,'OFFICIAL_SYNC_INCOMPLETE');assert.equal(r.report.syncCompleted,false);assert.deepEqual(f.events.slice(-2),['stop','close']);}
});
test('a thrown transport error preserves official stage, restores logger and never leaks raw details',async()=>{
 const f=fixture(async()=>{throw new TypeError('PRIVATE_URL_PASSWORD',{cause:{code:'ECONNRESET'}});}),r=await f.run();assert.equal(r.exitCode,1);assert.equal(r.report.stage,'OFFICIAL_SYNC');assert.equal(r.report.failure,'ECONNRESET');assert.equal(f.core.db.syncer.sync.logger.error,f.original);assert.deepEqual(f.events.slice(-2),['stop','close']);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('cleanup failures do not hide the primary sync failure or skip closing the core',async()=>{
 const f=fixture(async()=>false);f.core.db.syncer.sync.autoSync.stop=async()=>{throw {code:'EACCES',message:'PRIVATE'};};f.core.close=async()=>{f.events.push('close');throw {code:'PRIVATE',message:'PRIVATE'};};
 const r=await f.run();assert.equal(r.report.failure,'OFFICIAL_SYNC_INCOMPLETE');assert.equal(r.exitCode,1);assert.deepEqual(r.report.cleanupFailures,[{stage:'STOP_AUTO_SYNC',code:'EACCES'},{stage:'CLOSE_CORE',code:'UNCLASSIFIED'}]);assert(f.events.includes('close'));assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('successful sync with failed cleanup still exits unsuccessfully',async()=>{
 const f=fixture(async()=>true);f.core.close=async()=>{throw {code:'SQLITE_BUSY'};};const r=await f.run();assert(r.report.syncCompleted);assert.equal(r.report.success,false);assert.equal(r.exitCode,1);
});
test('unlock and open failures remain distinguishable and never start sync',async()=>{
 const locked=await runSyncDiagnosis({unlock:async()=>{throw Error('KEYRING_REQUIRED');},open:async()=>{throw Error('must not open');}});assert.equal(locked.report.stage,'LOCAL_UNLOCK');assert.equal(locked.report.failure,'KEYRING_REQUIRED');
 const busy=await runSyncDiagnosis({unlock:async()=>'PRIVATE',open:async()=>{throw Object.assign(Error('PRIVATE'),{code:'PROFILE_BUSY'});}});assert.equal(busy.report.stage,'OPEN_CORE');assert.equal(busy.report.failure,'PROFILE_BUSY');assert.equal(busy.report.syncCompleted,false);
});
test('core logger errors are classified, while recovered logging does not turn explicit success into failure',async()=>{
 const f=fixture(async()=>{f.core.db.syncer.sync.logger.error({code:'CERT_HAS_EXPIRED',message:'PRIVATE'});return true;});const r=await f.run();assert.equal(r.report.coreFailure,'CERT_HAS_EXPIRED');assert.equal(r.exitCode,0);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('classification uses stable transport and auth evidence, never arbitrary numbers in raw messages',()=>{
 assert.equal(syncFailureCode({code:'invalid_token',message:'PRIVATE'}),'AUTH_SESSION_REJECTED');assert.equal(syncFailureCode({cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}}),'ERR_TLS_CERT_ALTNAME_INVALID');assert.equal(syncFailureCode({status:401,message:'PRIVATE 401 503 404'}),'UNCLASSIFIED');
});
