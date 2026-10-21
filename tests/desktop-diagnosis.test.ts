import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,cp,lstat} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as source from '../scripts/desktop-diagnosis.mjs';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const {desktopDiagnosis,formatDiagnosis}:typeof source=bundle?await import(pathToFileURL(path.join(bundle,'desktop-diagnosis.mjs')).href):source;
async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),'nn-diagnosis-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const pkg=path.join(root,'reference'),cache=path.join(root,'cache'),profile=path.join(root,'profile'),cli=path.join(root,'host-cli');await mkdir(pkg);await mkdir(profile);
 const version='0.1.44',sourceDigest='a'.repeat(64),buildId=version+'-'+sourceDigest.slice(0,16);
 await writeFile(path.join(pkg,'plugin.json'),JSON.stringify({name:'notesnook-desktop-local',version}));await writeFile(path.join(pkg,'BUILD.json'),JSON.stringify({sourceDigest,buildId,platform:'linux',arch:'x64'}));await writeFile(path.join(pkg,'payload'),'isolated code');await cp(pkg,cache,{recursive:true});
 await writeFile(path.join(profile,'salt'),Buffer.alloc(32,1));await writeFile(path.join(profile,'storage.enc'),Buffer.alloc(64,2));await writeFile(cli,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const transport:any={type:'stdio',command:path.join(cache,'runtime/tooling/node_modules/node/bin/node'),args:[path.join(cache,'launch.mjs')],cwd:cache,env:{PRIVATE_TOKEN:'DO_NOT_REPORT'}};
 const connection:any={name:'notesnook-desktop',enabled:true,transport};let probes=0,tunnels=0;
 const calls:string[][]=[],runtime:any={pluginVersion:version,buildId,sourceDigest,toolCount:19,runtimeMode:'persistent-snapshot',accountSession:'not-checked',sync:'not-run',PRIVATE_NOTE:'do not report'};
 const environment:any={ready:true,checks:['platform','bundled-node','python-libsecret','flock','sqlite-native','session-bus','keyring-session'].map(id=>({id,state:id==='keyring-session'?'warning':'passed',hint:'PRIVATE_PATH'}))};
 const hint:any={state:'available',snapshotDirectoryCount:2,filesystemAvailableBytes:8*1024**3,warnings:['PRIVATE_HINT']};
 const options:any={env:{PATH:'',NOTESNOOK_CODEX_BIN:cli,NOTESNOOK_PROFILE_DIR:profile},check:async()=>environment,run:async(_file:string,args:string[])=>{calls.push(args);assert.deepEqual(args,['mcp','list','--json']);return {stdout:JSON.stringify([connection])};},probe:async()=>{probes++;return runtime;},storage:async()=>hint,tunnelStatus:async()=>{tunnels++;return {active:true,healthy:true,ready:true,lastFailure:{code:'PRIVATE_TOKEN'}};}};
 return {root,pkg,cache,profile,connection,transport,runtime,environment,hint,options,calls,probes:()=>probes,tunnels:()=>tunnels};
}
const row=(report:any,id:string)=>report.checks.find((c:any)=>c.id===id);
test('static diagnosis verifies cache without starting MCP or tunnel and never includes raw private fields',async t=>{
 const f=await fixture(t),before=await readFile(path.join(f.profile,'storage.enc')),r=await desktopDiagnosis(f.pkg,f.options),text=JSON.stringify(r);
 assert.equal(r.outcome,'passed');assert.equal(row(r,'installed-cache').state,'passed');assert.equal(row(r,'new-connection').state,'not-checked');assert.equal(row(r,'keyring-session').state,'not-checked');assert.equal(r.connection,null);assert.equal(f.probes(),0);assert.equal(f.tunnels(),0);assert.equal(f.calls.length,1);
 for(const value of ['PRIVATE','DO_NOT_REPORT',f.root,'transport','env'])assert(!text.includes(value));assert.equal(r.privacy.account,'not-opened');assert.equal(r.privacy.sync,'not-run');assert.deepEqual(await readFile(path.join(f.profile,'storage.enc')),before);
});
test('explicit new-connection check projects actual identity and marks stale chats as independently unchecked',async t=>{
 const f=await fixture(t),r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(row(r,'new-connection').code,'CONNECTION_OK');assert.equal(f.probes(),1);assert.equal(r.connection?.toolCount,19);assert(formatDiagnosis(r).includes('Existing chats'));assert(!formatDiagnosis(r).includes(f.root));
});
for(const kind of ['config','cache','disabled'])test('diagnosis refuses '+kind+' before attempting runtime startup',async t=>{
 const f=await fixture(t);if(kind==='config')f.transport.args.push('/PRIVATE/unknown');if(kind==='cache')await writeFile(path.join(f.cache,'payload'),'changed');if(kind==='disabled')f.connection.enabled=false;
 const r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(r.outcome,'failed');assert.equal(row(r,'installed-cache').state,'failed');assert.equal(row(r,'new-connection').code,'CONNECTION_BLOCKED');assert.equal(f.probes(),0);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('dependency failures remain blocking while other metadata and disk checks still finish',async t=>{
 const f=await fixture(t);f.environment.ready=false;f.environment.checks.find((c:any)=>c.id==='sqlite-native').state='failed';const r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(row(r,'sqlite-native').code,'SQLITE_FAILED');assert.equal(row(r,'profile').code,'PROFILE_PRESENT');assert.equal(f.probes(),0);
 f.environment.ready=true;f.environment.checks=[];const missing=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(missing.outcome,'failed');assert.equal(row(missing,'environment').code,'ENVIRONMENT_CHECK_FAILED');assert.equal(f.probes(),0);
});
test('runtime version mismatches and malformed status never become a passed connection',async t=>{
 const f=await fixture(t);f.runtime.pluginVersion='0.1.43';let r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(row(r,'new-connection').code,'INSTALL_RUNTIME_VERSION_MISMATCH');f.runtime.pluginVersion='0.1.44';f.runtime.accountSession='PRIVATE_ACCOUNT';r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(row(r,'new-connection').code,'INSTALL_RUNTIME_STATUS_INVALID');assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('unexpected exceptions and host responses are replaced by fixed support codes',async t=>{
 const f=await fixture(t);f.options.run=async()=>{throw Error('PRIVATE token=DO_NOT_REPORT');};const r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(row(r,'installed-cache').code,'INSTALL_HOST_QUERY_FAILED');assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('snapshot accumulation, low free space and unknown capacity remain distinct and never request automatic deletion',async t=>{
 const f=await fixture(t);f.hint.snapshotDirectoryCount=5;f.hint.filesystemAvailableBytes=2*1024**3;let r=await desktopDiagnosis(f.pkg,f.options);assert.equal(r.outcome,'warning');assert.equal(row(r,'runtime-snapshots').code,'RUNTIME_SNAPSHOTS_ACCUMULATING');assert.equal(row(r,'runtime-space').code,'RUNTIME_FILESYSTEM_LOW_SPACE');assert(formatDiagnosis(r).includes('2.00GiB'));assert(row(r,'runtime-snapshots').hint.includes('Nothing is deleted automatically'));
 f.hint.filesystemAvailableBytes=null;r=await desktopDiagnosis(f.pkg,f.options);assert.equal(row(r,'runtime-space').state,'not-checked');assert.equal(row(r,'runtime-space').code,'RUNTIME_FREE_SPACE_UNKNOWN');
});
test('profile metadata distinguishes missing setup, incomplete restore and encrypted presence without decryption',async t=>{
 const f=await fixture(t);await rm(f.profile,{recursive:true});let r=await desktopDiagnosis(f.pkg,f.options);assert.equal(row(r,'profile').code,'PROFILE_NOT_INITIALIZED');await assert.rejects(lstat(f.profile),{code:'ENOENT'});
 await mkdir(f.profile);await writeFile(path.join(f.profile,'.restore-incomplete'),'partial');r=await desktopDiagnosis(f.pkg,f.options);assert.equal(row(r,'profile').code,'PROFILE_RESTORE_INCOMPLETE');assert.equal(r.outcome,'failed');assert.equal(await readFile(path.join(f.profile,'.restore-incomplete'),'utf8'),'partial');
});
test('metadata uses the effective host profile override and does not expose its path',async t=>{
 const f=await fixture(t);f.transport.env.NOTESNOOK_PROFILE_DIR=path.join(f.root,'other-uninitialized');const r=await desktopDiagnosis(f.pkg,f.options);assert.equal(row(r,'profile').code,'PROFILE_NOT_INITIALIZED');assert(!JSON.stringify(r).includes(f.root));
});
test('optional tunnel distinguishes healthy, stopped, unready, absent and invalid without leaking its history',async t=>{
 const f=await fixture(t);let r=await desktopDiagnosis(f.pkg,{...f.options,includeTunnel:true});assert.equal(row(r,'private-tunnel').code,'TUNNEL_OK');assert.equal(f.tunnels(),1);assert(!JSON.stringify(r).includes('PRIVATE'));
 for(const [value,code] of [[{active:false,healthy:false,ready:false},'TUNNEL_STOPPED'],[{active:true,healthy:false,ready:false},'TUNNEL_NOT_READY'],[{configured:false},'TUNNEL_NOT_CONFIGURED'],[{active:null,healthy:false,ready:false,statusCode:'TUNNEL_SERVICE_STATUS_UNAVAILABLE'},'TUNNEL_CHECK_FAILED'],[{active:null,healthy:false,ready:false,statusCode:'TUNNEL_SERVICE_TRANSITIONING'},'TUNNEL_CHECK_FAILED'],[{active:'PRIVATE'},'TUNNEL_CHECK_FAILED']]){r=await desktopDiagnosis(f.pkg,{...f.options,includeTunnel:true,tunnelStatus:async()=>value});assert.equal(row(r,'private-tunnel').code,code);assert(!JSON.stringify(r).includes('PRIVATE'));}
});
test('invalid reference identity blocks host execution and cannot override the manifest version',async t=>{
 const f=await fixture(t);await writeFile(path.join(f.pkg,'BUILD.json'),JSON.stringify({version:'0.1.55',buildId:'0.1.55-'+'a'.repeat(16),sourceDigest:'a'.repeat(64),platform:'linux',arch:'x64'}));const r=await desktopDiagnosis(f.pkg,{...f.options,verifyConnection:true});assert.equal(r.outcome,'failed');assert.equal(r.reference,null);assert.equal(f.calls.length,0);assert.equal(f.probes(),0);
});
test('workspace or bundled CLI validates options before any diagnostic action',async()=>{
 const execute=promisify(execFile),script=path.join(bundle||path.resolve('.'),'diagnose.sh');
 const help=await execute('/bin/sh',[script,'--help']);assert(help.stdout.includes('--verify-connection'));
 for(const args of [['--help','--json'],['--verify-connection','--verify-connection'],['--json','--unknown']])await assert.rejects(execute('/bin/sh',[script,...args]),(e:any)=>e.code===2&&e.stdout===''&&!e.stderr.includes(process.cwd()));
});
