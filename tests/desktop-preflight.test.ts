import test from 'node:test';
import assert from 'node:assert/strict';
import {preflight} from '../scripts/desktop-preflight.mjs';
const base={platform:'linux',arch:'x64',uid:123,env:{},run:async()=>({}),inspect:async()=>({uid:123,isSocket:()=>true}),checkAccess:async()=>{}};
test('preflight only probes bundled runtime, libsecret loading, flock and socket metadata',async()=>{
 const calls:any[]=[];const r=await preflight('/synthetic-package',{...base,run:async(file:any,args:any)=>{calls.push([file,args]);return {};}});
 assert.equal(r.ready,true);assert.equal(r.account,'not-opened');assert.equal(r.sync,'not-run');assert.equal(calls.length,3);
 assert(calls[2][1].includes('--no-global-search-paths'));assert(calls[2][1].some((v:string)=>v.includes(':memory:')));
 assert(r.checks.some((c:any)=>c.id==='keyring-session'&&c.state==='warning'));
});
test('preflight failures return only fixed guidance, never raw exception or environment',async()=>{
 const r=await preflight('/synthetic-package',{...base,env:{DBUS_SESSION_BUS_ADDRESS:'PRIVATE_TOKEN'},run:async()=>{throw new Error('PRIVATE_SECRET_RESPONSE');},checkAccess:async()=>{throw new Error('PRIVATE_PATH');}});
 assert.equal(r.ready,false);assert(!JSON.stringify(r).includes('PRIVATE_'));assert.equal(r.checks.filter((c:any)=>c.state==='failed').length,4);
});
test('unsupported platform and unverified bus never trigger account access',async()=>{
 let calls=0;const r=await preflight('/synthetic-package',{...base,platform:'darwin',run:async()=>{calls++;}});assert.equal(r.ready,false);assert.equal(calls,0);
 const bus=await preflight('/synthetic-package',{...base,inspect:async()=>({uid:999,isSocket:()=>true})});assert(bus.checks.some((c:any)=>c.id==='session-bus'&&c.state==='warning'));
});

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
test('installed preflight CLI succeeds without creating the selected account profile',{skip:!process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE},async()=>{
 const root=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE!,dir=await mkdtemp(path.join(tmpdir(),'nn-preflight-cli-')),profile=path.join(dir,'never-created-profile');
 const {stdout}=await promisify(execFile)('/bin/sh',[path.join(root,'preflight.sh')],{env:{...process.env,NOTESNOOK_PROFILE_DIR:profile},timeout:40000});
 const r=JSON.parse(stdout);assert.equal(r.ready,true);assert.equal(r.account,'not-opened');assert.equal(r.sync,'not-run');
 assert(r.checks.some((c:any)=>c.id==='sqlite-native'&&c.state==='passed'));
 await assert.rejects(access(profile));
});
