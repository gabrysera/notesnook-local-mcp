import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,cp,rename,chmod,symlink} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeDelivery,verifyDelivery,pluginName,marketplaceName} from '../scripts/delivery.mjs';
import {packageIdentity} from '../scripts/package-identity.mjs';
import {installDesktop,verifyInstalledDesktop,findHostCli} from '../scripts/install-desktop.mjs';

async function fixture(t:any){
 const base=await mkdtemp(path.join(tmpdir(),'nn-delivery-')),root=path.join(base,'portable package with spaces');
 t.after(()=>rm(base,{recursive:true,force:true}));
 const pkg=path.join(root,'plugins',pluginName);await mkdir(pkg,{recursive:true});
 const sourceDigest='a'.repeat(64),version='0.1.38',buildId=version+'-'+sourceDigest.slice(0,16);
 await writeFile(path.join(pkg,'plugin.json'),JSON.stringify({name:pluginName,version}));
 await writeFile(path.join(pkg,'BUILD.json'),JSON.stringify({sourceDigest,buildId,platform:'linux',arch:'x64'}));
 await writeFile(path.join(pkg,'payload'),'isolated package');
 await mkdir(path.join(root,'.agents/plugins'),{recursive:true});
 await writeFile(path.join(root,'.agents/plugins/marketplace.json'),JSON.stringify({name:marketplaceName,plugins:[{name:pluginName,source:{source:'local',path:'./plugins/'+pluginName}}]}));
 const release={state:'verified',version,buildId,sourceDigest,package:pkg,packageDigest:await packageIdentity(pkg)};
 await writeFile(path.join(root,'RELEASE.json'),JSON.stringify(release));await writeDelivery(root,release);
 const cli=path.join(base,'host-cli');await writeFile(cli,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const calls:string[][]=[],env:NodeJS.ProcessEnv={PATH:'',NOTESNOOK_CODEX_BIN:cli},installedPath=path.join(base,'installed');
 let markets:any[]=[],fail:string|undefined,cacheChanged=false;
 const run=async(_file:string,args:string[])=>{
  calls.push(args);
  if(fail&&args[1]===fail)throw Error('PRIVATE_RESPONSE token=PRIVATE_TOKEN');
  if(args[1]==='marketplace'&&args[2]==='list')return {stdout:JSON.stringify({marketplaces:markets})};
  if(args[1]==='marketplace'&&args[2]==='add'){
   markets=[{name:marketplaceName,root}];return {stdout:JSON.stringify({marketplaceName,installedRoot:root})};
  }
  await cp(pkg,installedPath,{recursive:true});
  if(cacheChanged)await writeFile(path.join(installedPath,'payload'),'changed');
  return {stdout:JSON.stringify({pluginId:pluginName+'@'+marketplaceName,version,installedPath})};
 };
 const check=async()=>({ready:true,checks:[],account:'not-opened',sync:'not-run'});
 return {base,root,pkg,release,calls,env,installedPath,run,check,setMarkets:(v:any[])=>{markets=v;},failAdd:()=>{fail='add';},changeCache:()=>{cacheChanged=true;}};
}

test('portable delivery survives moving its directory and includes standalone installer files',async t=>{
 const f=await fixture(t),moved=path.join(f.base,'moved');await rename(f.root,moved);
 const verified=await verifyDelivery(moved);assert.equal(verified.root,moved);assert.equal(verified.descriptor.package,'plugins/'+pluginName);
 for(const file of ['install.sh','install-desktop.mjs','package-identity.mjs'])assert((await readFile(path.join(moved,file))).length>0);
});

for(const kind of ['payload','permission','helper','release','traversal','catalog','catalog-metadata','symlink']){
 test('installer rejects '+kind+' changes before invoking host or probing the environment',async t=>{
  const f=await fixture(t);let probes=0;
  if(kind==='payload')await writeFile(path.join(f.pkg,'payload'),'changed');
  if(kind==='permission')await chmod(path.join(f.pkg,'payload'),0o700);
  if(kind==='helper')await writeFile(path.join(f.root,'install-desktop.mjs'),'changed');
  if(kind==='release')await writeFile(path.join(f.root,'RELEASE.json'),JSON.stringify({...f.release,state:'failed'}));
  if(kind==='traversal'){const file=path.join(f.root,'DELIVERY.json'),d=JSON.parse(await readFile(file,'utf8'));d.package='../outside';await writeFile(file,JSON.stringify(d));}
  if(kind==='catalog'){const file=path.join(f.root,'.agents/plugins/marketplace.json'),d=JSON.parse(await readFile(file,'utf8'));d.plugins[0].source.path='../outside';await writeFile(file,JSON.stringify(d));}
  if(kind==='catalog-metadata'){const file=path.join(f.root,'.agents/plugins/marketplace.json'),d=JSON.parse(await readFile(file,'utf8'));d.interface={displayName:'Changed metadata'};await writeFile(file,JSON.stringify(d));}
  if(kind==='symlink'){await rename(f.pkg,f.pkg+'-old');await symlink(f.pkg+'-old',f.pkg);}
  const r=await installDesktop(f.root,{...f,install:true,check:async()=>{probes++;return {ready:true};}});
  assert.equal(r.ready,false);assert.equal(r.installed,false);assert.equal(probes,0);assert.equal(f.calls.length,0);
 });
}

test('check mode does not invoke host or create an account profile; install registers, verifies and permits same-path reinstall',async t=>{
 const f=await fixture(t),profile=path.join(f.base,'never-opened-profile');f.env.NOTESNOOK_PROFILE_DIR=profile;
 const before=await packageIdentity(f.root),checked=await installDesktop(f.root,f);
 assert.equal(checked.ready,true);assert.equal(checked.installed,false);assert.equal(f.calls.length,0);assert.equal(await packageIdentity(f.root),before);
 const result=await installDesktop(f.root,{...f,install:true});
 assert.equal(result.installed,true);assert.equal(result.installationState,'confirmed');assert.equal(result.setupScript,path.join(f.installedPath,'setup-local.sh'));
 assert.deepEqual(f.calls.map(a=>a.slice(0,3)),[['plugin','marketplace','list'],['plugin','marketplace','add'],['plugin','add',pluginName+'@'+marketplaceName]]);
 f.calls.length=0;assert.equal((await installDesktop(f.root,{...f,install:true})).installed,true);
 assert.equal(f.calls.length,3);await assert.rejects(readFile(path.join(profile,'salt')),{code:'ENOENT'});
});

test('missing dependencies or explicitly missing host CLI prevent all host changes',async t=>{
 const f=await fixture(t);
 const dep=await installDesktop(f.root,{...f,install:true,check:async()=>({ready:false,checks:[]})});assert.equal(dep.code,'INSTALL_DEPENDENCIES_MISSING');
 const cli=await installDesktop(f.root,{...f,install:true,env:{PATH:'',NOTESNOOK_CODEX_BIN:path.join(f.base,'absent')}});assert.equal(cli.code,'INSTALL_HOST_CLI_MISSING');
 assert.equal(f.calls.length,0);assert.equal(await findHostCli({NOTESNOOK_CODEX_BIN:'relative/path'}),null);
 assert.equal(await findHostCli({NOTESNOOK_CODEX_BIN:f.base}),null);
});

test('same-name source conflict is refused without adding, removing or changing the existing source',async t=>{
 const f=await fixture(t);f.setMarkets([{name:marketplaceName,root:f.base}]);
 const r=await installDesktop(f.root,{...f,install:true});assert.equal(r.code,'INSTALL_MARKETPLACE_CONFLICT');assert.equal(r.installed,false);assert.equal(f.calls.length,1);
});

test('host failure leaves installation unconfirmed, preserves the registered source and never echoes raw output',async t=>{
 const f=await fixture(t);f.failAdd();
 const r=await installDesktop(f.root,{...f,install:true});
 assert.equal(r.code,'INSTALL_PLUGIN_ADD_FAILED');assert.equal(r.marketplaceRegistered,true);assert.equal(r.installed,null);assert.equal(r.installationState,'unconfirmed');
 assert(!JSON.stringify(r).includes('PRIVATE_'));assert(f.calls.every(a=>!a.includes('remove')));
});

test('host cache payload must match the full package digest, beyond its manifest and build ID',async t=>{
 const f=await fixture(t);f.changeCache();
 const r=await installDesktop(f.root,{...f,install:true});assert.equal(r.code,'INSTALL_CACHE_MISMATCH');assert.equal(r.installed,null);assert.equal(r.installationState,'unconfirmed');
});

test('delivery can only be generated from a verified, unchanged release',async t=>{
 const f=await fixture(t);
 await assert.rejects(writeDelivery(f.root,{...f.release,state:'failed'}),/REQUIRES_VERIFIED_RELEASE/);
 await writeFile(path.join(f.pkg,'payload'),'changed');await assert.rejects(writeDelivery(f.root,f.release),/PACKAGE_CHANGED/);
});

test('unsupported platform refuses before filesystem checks and host commands',async()=>{
 const r=await installDesktop('/nonexistent',{install:true,platform:'win32'});assert.equal(r.code,'INSTALL_PLATFORM_UNSUPPORTED');assert.equal(r.installed,false);
});

async function installedFixture(t:any){
 const f=await fixture(t);assert.equal((await installDesktop(f.root,{...f,install:true})).installed,true);f.calls.length=0;
 const transport={type:'stdio',command:path.join(f.installedPath,'runtime/tooling/node_modules/node/bin/node'),args:[path.join(f.installedPath,'launch.mjs')],cwd:f.installedPath,env:{}};
 const connection={name:'notesnook-desktop',enabled:true,transport};
 const runtime={pluginVersion:f.release.version,buildId:f.release.buildId,sourceDigest:f.release.sourceDigest,toolCount:19,runtimeMode:'persistent-snapshot',accountSession:'not-checked',sync:'not-run'};
 let probes=0;
 const run=async(_file:string,args:string[])=>{f.calls.push(args);assert.deepEqual(args,['mcp','list','--json']);return {stdout:JSON.stringify([connection])};};
 const probe=async()=>{probes++;return runtime;};
 return {...f,transport,connection,runtime,run,probe,probes:()=>probes};
}

test('post-install acceptance only queries host configuration and probes the fully verified cache',async t=>{
 const f=await installedFixture(t),before=await packageIdentity(f.root);
 const result=await verifyInstalledDesktop(f.root,f);
 assert.equal(result.runtimeVerified,true);assert.equal(result.verificationState,'confirmed');assert.equal(result.installed,true);
 assert.deepEqual(result.runtime,f.runtime);assert.equal(f.probes(),1);assert.equal(f.calls.length,1);
 assert.equal(await packageIdentity(f.root),before);
});

for(const change of ['missing','disabled','duplicate','remote','command','args','cwd','env','cache']){
 test('post-install acceptance refuses '+change+' before starting an unknown or changed program',async t=>{
  const f=await installedFixture(t);let listed:any[]=[f.connection];
  if(change==='missing')listed=[];
  if(change==='disabled')f.connection.enabled=false;
  if(change==='duplicate')listed.push(f.connection);
  if(change==='remote')f.transport.type='streamable-http';
  if(change==='command')f.transport.command='/bin/sh';
  if(change==='args')f.transport.args.push('--eval=PRIVATE_TOKEN');
  if(change==='cwd')f.transport.cwd=f.base;
  if(change==='env')f.transport.env={PRIVATE_TOKEN:123} as any;
  if(change==='cache')await writeFile(path.join(f.installedPath,'payload'),'changed');
  const result=await verifyInstalledDesktop(f.root,{...f,run:async()=>({stdout:JSON.stringify(listed)})});
  const code=change==='missing'?'INSTALL_MCP_NOT_FOUND':change==='disabled'?'INSTALL_MCP_DISABLED':change==='cache'?'INSTALL_CACHE_MISMATCH':'INSTALL_MCP_CONFIG_INVALID';
  assert.equal(result.code,code);assert.equal(result.runtimeVerified,false);assert.equal(result.verificationState,'failed');assert.equal(f.probes(),0);assert(!JSON.stringify(result).includes('PRIVATE_TOKEN'));
 });
}

test('runtime failures preserve confirmed installation and never expose host output',async t=>{
 const f=await installedFixture(t);
 const wrong=await verifyInstalledDesktop(f.root,{...f,probe:async()=>({...f.runtime,buildId:'older-build'})});
 assert.equal(wrong.code,'INSTALL_RUNTIME_VERSION_MISMATCH');assert.equal(wrong.installed,true);assert.equal(wrong.runtimeVerified,false);
 const failed=await verifyInstalledDesktop(f.root,{...f,probe:async()=>{throw Error('INSTALL_RUNTIME_START_FAILED');}});
 assert.equal(failed.installed,true);assert.equal(failed.installationState,'confirmed');assert.equal(failed.code,'INSTALL_RUNTIME_START_FAILED');
 const query=await verifyInstalledDesktop(f.root,{...f,run:async()=>{throw Error('PRIVATE_TOKEN');}});
 assert.equal(query.code,'INSTALL_HOST_QUERY_FAILED');assert(!JSON.stringify(query).includes('PRIVATE_TOKEN'));
});

test('release installer checks and installs with real host CLI in an isolated configuration',{
 skip:!process.env.NOTESNOOK_TEST_DELIVERY_ROOT||!process.env.NOTESNOOK_TEST_CODEX_BIN
},async t=>{
 const root=process.env.NOTESNOOK_TEST_DELIVERY_ROOT!,base=await mkdtemp(path.join(tmpdir(),'nn-delivery-host-'));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const codexHome=path.join(base,'codex-home');await mkdir(codexHome);
 const env={...process.env,CODEX_HOME:codexHome,NOTESNOOK_CODEX_BIN:process.env.NOTESNOOK_TEST_CODEX_BIN!,NOTESNOOK_PROFILE_DIR:path.join(base,'never-opened-profile')};
 const execute=promisify(execFile),call=async(mode:string)=>JSON.parse((await execute('/bin/sh',[path.join(root,'install.sh'),mode,'--json'],{env,timeout:120000,maxBuffer:1024*1024})).stdout);
 const checked=await call('--check');assert.equal(checked.ready,true);assert.equal(checked.installed,false);
 const report=async(mode:string)=>JSON.parse((await execute('/bin/sh',[path.join(root,'install.sh'),mode,'--report'],{env,timeout:120000,maxBuffer:1024*1024})).stdout);
 const checkReport=await report('--check');assert.equal(checkReport.outcome,'passed');assert.equal(checkReport.installation.installed,false);assert.equal(checkReport.privacy.account,'not-opened');assert(!JSON.stringify(checkReport).includes(base));
 assert.equal((await readFile(path.join(root,'DELIVERY.json'),'utf8')).includes('verified'),true);
 const installed=await call('--install');assert.equal(installed.installed,true);assert.equal(installed.phase,'installed');
 const verified=await call('--verify');assert.equal(verified.runtimeVerified,true);assert.equal(verified.runtime.buildId,installed.buildId);assert.equal(verified.runtime.toolCount,19);
 assert.equal(verified.runtime.accountSession,'not-checked');assert.equal(verified.runtime.sync,'not-run');
 const verifiedReport=await report('--verify');assert.equal(verifiedReport.outcome,'passed');assert.equal(verifiedReport.installation.runtimeVerified,true);assert.equal(verifiedReport.identity.buildId,installed.buildId);assert(!JSON.stringify(verifiedReport).includes(base));
 const reinstallReport=await report('--install');assert.equal(reinstallReport.outcome,'passed');assert.equal(reinstallReport.installation.installed,true);assert(!JSON.stringify(reinstallReport).includes(base));
 const diagnose=async(extra:string[]=[])=>JSON.parse((await execute('/bin/sh',[path.join(root,'plugins',pluginName,'diagnose.sh'),'--json',...extra],{env,timeout:120000,maxBuffer:1024*1024})).stdout);
 const staticDiagnosis=await diagnose();assert.notEqual(staticDiagnosis.outcome,'failed');assert.equal(staticDiagnosis.mode,'static');assert.equal(staticDiagnosis.connection,null);assert.equal(staticDiagnosis.checks.find((c:any)=>c.id==='installed-cache').state,'passed');assert(!JSON.stringify(staticDiagnosis).includes(base));
 const liveDiagnosis=await diagnose(['--verify-connection']);assert.notEqual(liveDiagnosis.outcome,'failed');assert.equal(liveDiagnosis.connection.buildId,installed.buildId);assert.equal(liveDiagnosis.connection.toolCount,19);assert.equal(liveDiagnosis.privacy.account,'not-opened');assert.equal(liveDiagnosis.privacy.keyring,'not-accessed');assert.equal(liveDiagnosis.privacy.sync,'not-run');
 await assert.rejects(readFile(path.join(env.NOTESNOOK_PROFILE_DIR,'salt')),{code:'ENOENT'});
 const list=JSON.parse((await execute(env.NOTESNOOK_CODEX_BIN,['plugin','marketplace','list','--json'],{env,timeout:15000})).stdout);
 assert.equal(list.marketplaces.filter((m:any)=>m.name===marketplaceName).length,1);
});
