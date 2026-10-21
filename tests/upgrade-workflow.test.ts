import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,cp,lstat,readdir} from 'node:fs/promises';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {sourceIdentity,packageIdentity} from '../scripts/build-identity.mjs';
import {checkUpgrade,upgradeRelease,rollbackUpgrade,inspectUpgrade} from '../scripts/manage-upgrade.mjs';
import {acquireFileLock} from '../scripts/activation-lock.mjs';
import {probeInstalledRuntime} from '../scripts/installed-runtime-check.mjs';
async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),'nn-upgrade-workflow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const name of ['src','scripts','plugin-source','patches','tests','docs'])await mkdir(path.join(root,name));
 for(const name of ['package.json','package-lock.json','docs/linux-install.md'])await writeFile(path.join(root,name),'fixture');
 const active=path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local'),candidate=path.join(root,'candidate');
 const sourceDigest=(await sourceIdentity(root)).sourceDigest;
 for(const [dir,version,digest] of [[active,'0.1.42','b'.repeat(64)],[candidate,'0.1.43',sourceDigest]]){await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'plugin.json'),JSON.stringify({name:'notesnook-desktop-local',version}));await writeFile(path.join(dir,'BUILD.json'),JSON.stringify({sourceDigest:digest,buildId:version+'-'+digest.slice(0,16)}));await writeFile(path.join(dir,'payload'),version);}
 const oldDigest=await packageIdentity(active),file=path.join(root,'RELEASE.json'),release={state:'verified',version:'0.1.43',sourceDigest,buildId:'0.1.43-'+sourceDigest.slice(0,16),package:candidate,packageDigest:await packageIdentity(candidate)};await writeFile(file,JSON.stringify(release));
 const cli=path.join(root,'host-cli');await writeFile(cli,'#!/bin/sh\nexit 0\n',{mode:0o755});
 const calls:any[]=[],faults={install:false,probe:false,rollback:false,conflict:false};let cache='';
 const options={root,env:{PATH:'',NOTESNOOK_CODEX_BIN:cli},check:async()=>({ready:true}),run:async(_cli:string,args:string[])=>{
  calls.push(args);
  if(args[1]==='marketplace')return {stdout:JSON.stringify({marketplaces:[{name:'notesnook-desktop-lab',root:faults.conflict?root:path.join(root,'desktop-marketplace')}]})};
  if(args[0]==='mcp')return {stdout:JSON.stringify([{name:'notesnook-desktop',enabled:true,transport:{type:'stdio',command:path.join(cache,'runtime/tooling/node_modules/node/bin/node'),args:[path.join(cache,'launch.mjs')],cwd:cache,env:{}}}])};
  const version=JSON.parse(await readFile(path.join(active,'plugin.json'),'utf8')).version;
  if((version==='0.1.43'&&faults.install)||(version==='0.1.42'&&faults.rollback))throw Error('PRIVATE token=DO_NOT_PRINT');
  cache=path.join(root,'cache',version);await rm(cache,{recursive:true,force:true});await cp(active,cache,{recursive:true});return {stdout:JSON.stringify({pluginId:'notesnook-desktop-local@notesnook-desktop-lab',version,installedPath:cache})};
 },probe:async()=>{const m=JSON.parse(await readFile(path.join(cache,'plugin.json'),'utf8')),b=JSON.parse(await readFile(path.join(cache,'BUILD.json'),'utf8'));if(m.version==='0.1.43'&&faults.probe)throw Error('INSTALL_RUNTIME_START_FAILED');return {pluginVersion:m.version,...b,toolCount:19,runtimeMode:'persistent-snapshot',accountSession:'not-checked',sync:'not-run'};}};
 return {root,active,candidate,file,release,oldDigest,options,calls,faults};
}
test('upgrade check validates candidate, source and fixed marketplace without writing or installing',async t=>{
 const f=await fixture(t),before=await packageIdentity(f.root),r=await checkUpgrade(f.file,f.options);assert(r.ready);assert.equal(r.current.version,'0.1.42');assert.equal(r.candidate.version,'0.1.43');assert.equal(await packageIdentity(f.root),before);assert(f.calls.every(c=>c[1]==='marketplace'));
});
test('upgrade verifies a new connection, then explicit repeated rollback restores and verifies the old package',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options);assert(r.ready);assert.equal(r.state,'verified');assert.equal((JSON.parse(await readFile(r.record!,'utf8'))).runtime.pluginVersion,'0.1.43');
 const rollback=await rollbackUpgrade(r.record!,f.options);assert(rollback.ready);assert(rollback.rollbackVerified);assert.equal(await packageIdentity(f.active),f.oldDigest);assert((await rollbackUpgrade(r.record!,f.options)).ready);
 assert(f.calls.every(c=>!c.includes('remove')&&!(c[1]==='marketplace'&&c[2]==='add')));
});
test('inspection distinguishes a verified journal from current source and never queries the host or writes while maintenance is locked',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),calls=f.calls.length;
 const release=await acquireFileLock(path.join(f.root,'archive/upgrades/.upgrade.guard'),'UPGRADE');
 try{
  const before=await packageIdentity(f.root),status=await inspectUpgrade(r.record!,f.options);
  assert.equal(status.recordState,'verified');assert.equal(status.sourcePackage,'candidate');assert.deepEqual(status.activation,{state:'activated',link:'recorded'});
  assert.deepEqual(status.recoveryPackages,{backup:'matching',staged:'missing',displaced:'missing'});
  assert.equal(status.host,'not-checked');assert.equal(status.rollback,'not-attempted');assert.equal(status.account,'not-opened');assert.equal(status.sync,'not-run');
  assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);
 }finally{await release();}
});
test('inspection does not claim the host is restored when source rollback succeeded but host installation failed',async t=>{
 const f=await fixture(t);f.faults.install=true;f.faults.rollback=true;
 const r=await upgradeRelease(f.file,f.options),before=await packageIdentity(f.root),calls=f.calls.length,status=await inspectUpgrade(r.record!,f.options);
 assert.equal(status.recordState,'rollback-incomplete');assert.equal(status.sourcePackage,'previous');assert.deepEqual(status.activation,{state:'rolled-back',link:'recorded'});
 assert.deepEqual(status.recoveryPackages,{backup:'missing',staged:'missing',displaced:'matching'});
 assert.equal(status.recordedRollbackFailure,'UPGRADE_HOST_REQUEST_FAILED');assert.equal(status.host,'not-checked');assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);
});
test('inspection correlates an interrupted missing link without persisting it or rolling back',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),journal=JSON.parse(await readFile(r.record!,'utf8'));
 delete journal.activationRecord;journal.state='prepared';await writeFile(r.record!,JSON.stringify(journal));
 const before=await packageIdentity(f.root),calls=f.calls.length,status=await inspectUpgrade(r.record!,f.options);
 assert.deepEqual(status.activation,{state:'activated',link:'correlated-not-saved'});assert.equal(status.sourcePackage,'candidate');assert.equal(status.recordState,'prepared');
 assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);assert.equal(JSON.parse(await readFile(r.record!,'utf8')).activationRecord,undefined);
});
for(const kind of ['changed','missing'] as const)test('inspection reports '+kind+' source despite a recorded successful upgrade',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options);
 if(kind==='changed')await writeFile(path.join(f.active,'payload'),'changed after success');else await rm(f.active,{recursive:true});
 const before=await packageIdentity(f.root),calls=f.calls.length,status=await inspectUpgrade(r.record!,f.options);
 assert.equal(status.recordState,'verified');assert.equal(status.sourcePackage,kind);assert.equal(status.host,'not-checked');assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);
});
test('inspection preserves failed pre-activation records and projects only fixed failure classifications',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),journal=JSON.parse(await readFile(r.record!,'utf8'));
 delete journal.activationRecord;journal.state='failed';journal.failure='PRIVATE token=DO_NOT_PRINT';await writeFile(r.record!,JSON.stringify(journal));
 journal.current.privateToken='DO_NOT_PRINT';await writeFile(r.record!,JSON.stringify(journal));
 const before=await packageIdentity(f.root),status=await inspectUpgrade(r.record!,f.options);
 assert.equal(status.recordedFailure,'UPGRADE_IO_FAILED');assert.deepEqual(status.activation,{state:'not-recorded',link:'absent'});assert(!JSON.stringify(status).includes('DO_NOT_PRINT'));assert.equal(await packageIdentity(f.root),before);
});
test('inspection reports broken activation evidence and rejects malformed upgrade records without changes',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),journal=JSON.parse(await readFile(r.record!,'utf8'));
 await writeFile(journal.activationRecord,'broken retained record');const before=await packageIdentity(f.root),status=await inspectUpgrade(r.record!,f.options);
 assert.equal(status.activation.state,'unconfirmed');assert.equal(status.host,'not-checked');assert.equal(await packageIdentity(f.root),before);
 await writeFile(r.record!,'broken upgrade record');const changed=await packageIdentity(f.root);await assert.rejects(inspectUpgrade(r.record!,f.options));assert.equal(await packageIdentity(f.root),changed);
});
test('inspection exposes changed recovery bytes without trusting the recorded activation state',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),journal=JSON.parse(await readFile(r.record!,'utf8')),activation=JSON.parse(await readFile(journal.activationRecord,'utf8'));
 await writeFile(path.join(activation.backup,'payload'),'unexpected backup change');
 const before=await packageIdentity(f.root),calls=f.calls.length,status=await inspectUpgrade(r.record!,f.options);
 assert.equal(status.activation.state,'activated');assert.equal(status.recoveryPackages.backup,'changed');assert.equal(status.rollback,'not-attempted');assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);
});
test('SIGKILL after the activation journal is saved but before its upgrade link is written remains recoverable',async t=>{
 const f=await fixture(t),child=spawn(process.execPath,['tests/fixtures/upgrade-link-crash.mjs',f.root,f.file],{stdio:['ignore','pipe','pipe']}),closed=once(child,'close');
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}});
 let output='',timer:ReturnType<typeof setTimeout>;
 const checkpoint:any=await new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('Cross-journal checkpoint was not reached')),10000);child.once('error',reject);child.once('exit',()=>reject(Error('Worker exited before checkpoint')));
  child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('\n'))try{resolve(JSON.parse(output.split('\n')[0]));}catch(e){reject(e);}});
 }).finally(()=>clearTimeout(timer!));
 assert.equal(checkpoint.checkpoint,'activation-saved-before-upgrade-link');assert.equal(checkpoint.pid,child.pid);
 child.kill('SIGKILL');assert.deepEqual(await closed,[null,'SIGKILL']);
 for(const file of ['archive/upgrades/.upgrade.guard','archive/builds/.activation.guard']){
  for(let i=0;;i++)try{await promisify(execFile)('/usr/bin/flock',['--exclusive','--nonblock',path.join(f.root,file),'/bin/true'],{timeout:1000});break;}catch(e:any){if(e.code!==1||i===49)throw e;await new Promise(resolve=>setTimeout(resolve,20));}
 }
 const dirs=(await readdir(path.join(f.root,'archive/upgrades'))).filter(n=>n.startsWith('upgrade-'));assert.equal(dirs.length,1);
 const file=path.join(f.root,'archive/upgrades',dirs[0],'UPGRADE.json'),before=JSON.parse(await readFile(file,'utf8'));
 assert.equal(before.state,'prepared');assert.equal(before.activationRecord,undefined);assert.equal(await packageIdentity(f.active),f.oldDigest);
 const inspectBefore=await packageIdentity(f.root),calls=f.calls.length,status=await inspectUpgrade(file,f.options);
 assert.equal(status.sourcePackage,'previous');assert.deepEqual(status.activation,{state:'prepared',link:'correlated-not-saved'});assert.deepEqual(status.recoveryPackages,{backup:'missing',staged:'matching',displaced:'missing'});
 assert.equal(await packageIdentity(f.root),inspectBefore);assert.equal(f.calls.length,calls);
 const result=await rollbackUpgrade(file,f.options);assert.equal(result.ready,true);assert.equal(result.rollbackVerified,true);
 const recovered=JSON.parse(await readFile(file,'utf8'));assert.equal(recovered.activationRecord,checkpoint.activationRecord);assert.equal(recovered.state,'rolled-back');
 assert.equal(JSON.parse(await readFile(checkpoint.activationRecord,'utf8')).state,'rolled-back');assert.equal(await packageIdentity(f.active),f.oldDigest);
 assert.equal((await rollbackUpgrade(file,f.options)).ready,true);
});
for(const kind of ['absent','ambiguous','unreadable','missing-record','mismatched-identity','mismatched-digest'] as const)test('missing activation links reject '+kind+' recovery evidence without changing journals or packages',async t=>{
 const f=await fixture(t),result=await upgradeRelease(f.file,f.options),file=result.record!,r=JSON.parse(await readFile(file,'utf8')),activation=r.activationRecord,a=JSON.parse(await readFile(activation,'utf8'));
 assert.equal(a.upgradeId,r.upgradeId);delete r.activationRecord;r.state='prepared';
 if(kind==='absent')a.upgradeId='00000000-0000-0000-0000-000000000000';
 if(kind==='mismatched-digest')a.backupDigest='f'.repeat(64);
 if(kind==='mismatched-identity')r.upgradeId='00000000-0000-0000-0000-000000000000';
 if(kind==='ambiguous'||kind==='unreadable'||kind==='missing-record'){
  const other=path.join(f.root,'archive/builds','activation-isolated-second-record');await mkdir(other);
  if(kind!=='missing-record')await writeFile(path.join(other,'ACTIVATION.json'),kind==='unreadable'?'invalid retained record':JSON.stringify(a));
 }
 await writeFile(activation,JSON.stringify(a));await writeFile(file,JSON.stringify(r));const before=await packageIdentity(f.root),calls=f.calls.length;
 const refused=await rollbackUpgrade(file,f.options);
 const expected={absent:'UPGRADE_ACTIVATION_NOT_RECORDED',ambiguous:'UPGRADE_ACTIVATION_AMBIGUOUS',unreadable:'UPGRADE_RECOVERY_SCAN_INCOMPLETE','missing-record':'UPGRADE_RECOVERY_SCAN_INCOMPLETE','mismatched-identity':'UPGRADE_RECORD_INVALID','mismatched-digest':'UPGRADE_RECORD_INVALID'};
 assert.equal(refused.ready,false);assert.equal(refused.code,expected[kind]);assert.equal(await packageIdentity(f.root),before);assert.equal(f.calls.length,calls);
});
test('an explicit activation link with a different transaction identity cannot be used for rollback',async t=>{
 const f=await fixture(t),result=await upgradeRelease(f.file,f.options),r=JSON.parse(await readFile(result.record!,'utf8')),a=JSON.parse(await readFile(r.activationRecord,'utf8'));
 a.upgradeId='00000000-0000-0000-0000-000000000000';await writeFile(r.activationRecord,JSON.stringify(a));const before=await packageIdentity(f.root);
 const refused=await rollbackUpgrade(result.record!,f.options);assert.equal(refused.code,'UPGRADE_RECORD_INVALID');assert.equal(await packageIdentity(f.root),before);
});
test('existing journals without transaction identities retain their explicit rollback path without synthetic identities',async t=>{
 const f=await fixture(t),result=await upgradeRelease(f.file,f.options),r=JSON.parse(await readFile(result.record!,'utf8')),a=JSON.parse(await readFile(r.activationRecord,'utf8'));
 delete r.upgradeId;delete a.upgradeId;await writeFile(r.activationRecord,JSON.stringify(a));await writeFile(result.record!,JSON.stringify(r));
 const rolled=await rollbackUpgrade(result.record!,f.options);assert.equal(rolled.rollbackVerified,true);assert.equal(await packageIdentity(f.active),f.oldDigest);
 assert.equal(JSON.parse(await readFile(result.record!,'utf8')).upgradeId,undefined);
});
for(const failure of ['install','probe'] as const)test('failed '+failure+' automatically restores source, reinstalls old host cache and rechecks it',async t=>{
 const f=await fixture(t);f.faults[failure]=true;const r=await upgradeRelease(f.file,f.options);assert.equal(r.ready,false);assert.equal(r.state,'rolled-back');assert.equal(r.rollbackVerified,true);assert.equal(await packageIdentity(f.active),f.oldDigest);assert(!JSON.stringify(r).includes('PRIVATE'));
 const journal=JSON.parse(await readFile(r.record!,'utf8'));assert.equal(journal.rollbackRuntime.pluginVersion,'0.1.42');assert(journal.failure);
});
test('a rollback installation failure remains explicit and can be retried without repeating upgrade',async t=>{
 const f=await fixture(t);f.faults.install=true;f.faults.rollback=true;const r=await upgradeRelease(f.file,f.options);assert.equal(r.state,'rollback-incomplete');assert.equal(r.ready,false);assert.equal(await packageIdentity(f.active),f.oldDigest);
 f.faults.rollback=false;assert((await rollbackUpgrade(r.record!,f.options)).ready);
});
for(const kind of ['source','candidate','unverified','marketplace','dependencies'])test('upgrade rejects '+kind+' before replacing or installing the active package',async t=>{
 const f=await fixture(t);
 if(kind==='source')await writeFile(path.join(f.root,'src','changed'),'extra');if(kind==='candidate')await writeFile(path.join(f.candidate,'payload'),'changed');if(kind==='unverified')await writeFile(f.file,JSON.stringify({...f.release,state:'failed'}));if(kind==='marketplace')f.faults.conflict=true;if(kind==='dependencies')f.options.check=async()=>({ready:false});
 const r=await upgradeRelease(f.file,f.options);assert.equal(r.ready,false);assert.equal(await packageIdentity(f.active),f.oldDigest);assert(f.calls.every(c=>c[1]==='marketplace'));
});
test('upgrade refuses concurrent maintenance and rollback refuses later source changes',async t=>{
 const f=await fixture(t),release=await acquireFileLock(path.join(f.root,'archive/upgrades/.upgrade.guard'),'UPGRADE');try{await assert.rejects(upgradeRelease(f.file,f.options),/UPGRADE_BUSY/);}finally{await release();}
 const r=await upgradeRelease(f.file,f.options);await writeFile(path.join(f.active,'later-change'),'keep');const before=await packageIdentity(f.active),rollback=await rollbackUpgrade(r.record!,f.options);assert.equal(rollback.ready,false);assert.equal(await packageIdentity(f.active),before);
});
test('a journal with mismatched package identities cannot roll back another activation',async t=>{
 const f=await fixture(t),r=await upgradeRelease(f.file,f.options),journal=JSON.parse(await readFile(r.record!,'utf8'));journal.current.packageDigest='c'.repeat(64);await writeFile(r.record!,JSON.stringify(journal));const before=await packageIdentity(f.active);assert.equal((await rollbackUpgrade(r.record!,f.options)).ready,false);assert.equal(await packageIdentity(f.active),before);
});
test('an active package changed during preflight is preserved instead of being upgraded with a stale backup identity',async t=>{
 const f=await fixture(t);f.options.check=async()=>{await writeFile(path.join(f.active,'concurrent-change'),'preserve');return {ready:true};};const r=await upgradeRelease(f.file,f.options);assert.equal(r.ready,false);assert.equal(r.code,'ACTIVE_BUILD_CHANGED');assert.equal(await readFile(path.join(f.active,'concurrent-change'),'utf8'),'preserve');assert(f.calls.every(c=>c[1]==='marketplace'));
});
test('killing an upgrade after its recovery record is printed leaves an explicitly recoverable prepared source',async t=>{
 const f=await fixture(t),child=spawn(process.execPath,['--input-type=module','-e',`import {upgradeRelease} from ${JSON.stringify(new URL('../scripts/manage-upgrade.mjs',import.meta.url).href)};await upgradeRelease(${JSON.stringify(f.file)},{root:${JSON.stringify(f.root)},env:${JSON.stringify(f.options.env)},check:async()=>({ready:true}),run:async()=>({stdout:JSON.stringify({marketplaces:[{name:'notesnook-desktop-lab',root:${JSON.stringify(path.join(f.root,'desktop-marketplace'))}}]})}),onRecord:async file=>{process.stdout.write(file+'\\n');await new Promise(()=>{});}});`],{stdio:['ignore','pipe','pipe']});
 const closed=once(child,'close');t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
 const record=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('upgrade child timeout')),10000);child.once('error',reject);child.once('exit',()=>reject(Error('upgrade exited before record')));child.stdout.once('data',data=>{clearTimeout(timer);resolve(data.toString().trim());});});
 child.kill('SIGKILL');await closed;assert.equal(await packageIdentity(f.active),f.oldDigest);assert((await rollbackUpgrade(record,f.options)).ready);
});
test('real isolated host upgrades, rolls back after a failed new-runtime check, upgrades again and explicitly rolls back',{
 skip:!process.env.NOTESNOOK_TEST_UPGRADE_RELEASE||!process.env.NOTESNOOK_TEST_PREVIOUS_PACKAGE||!process.env.NOTESNOOK_TEST_CODEX_BIN,timeout:240000
},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'nn-real-upgrade-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const folder of ['src','scripts','plugin-source','patches','tests'])await cp(path.resolve(folder),path.join(root,folder),{recursive:true});
 await mkdir(path.join(root,'docs'));for(const file of ['package.json','package-lock.json','docs/linux-install.md','docs/linux-delivery.md'])await cp(path.resolve(file),path.join(root,file));
 const active=path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local');await mkdir(path.dirname(active),{recursive:true});await cp(process.env.NOTESNOOK_TEST_PREVIOUS_PACKAGE!,active,{recursive:true});
 const source=JSON.parse(await readFile(process.env.NOTESNOOK_TEST_UPGRADE_RELEASE!,'utf8')),candidate=path.join(root,'candidate');await cp(source.package,candidate,{recursive:true});const file=path.join(root,'RELEASE.json');await writeFile(file,JSON.stringify({...source,package:candidate}));
 await mkdir(path.join(root,'desktop-marketplace/.agents/plugins'),{recursive:true});await writeFile(path.join(root,'desktop-marketplace/.agents/plugins/marketplace.json'),JSON.stringify({name:'notesnook-desktop-lab',plugins:[{name:'notesnook-desktop-local',source:{source:'local',path:'./plugins/notesnook-desktop-local'},policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'}]}));
 const env={...process.env,CODEX_HOME:path.join(root,'codex-home'),NOTESNOOK_CODEX_BIN:process.env.NOTESNOOK_TEST_CODEX_BIN!,NOTESNOOK_PROFILE_DIR:path.join(root,'data','never-opened-profile')};await mkdir(env.CODEX_HOME);
 const execute=promisify(execFile),cli=env.NOTESNOOK_CODEX_BIN;await execute(cli,['plugin','marketplace','add',path.join(root,'desktop-marketplace'),'--json'],{env});await execute(cli,['plugin','add','notesnook-desktop-local@notesnook-desktop-lab','--json'],{env});
 const old=await packageIdentity(active);let injected=false;
 const options={root,env,probe:async(...args:any[])=>{const result=await (probeInstalledRuntime as any)(...args);if(result.pluginVersion===source.version&&!injected){injected=true;throw Error('INSTALL_RUNTIME_START_FAILED');}return result;}};
 const failed=await upgradeRelease(file,options);assert(injected);assert.equal(failed.code,'INSTALL_RUNTIME_START_FAILED');assert.equal(failed.state,'rolled-back');assert.equal(failed.rollbackVerified,true);assert.equal(await packageIdentity(active),old);
 const upgraded=await upgradeRelease(file,{root,env});assert.equal(upgraded.ready,true);assert.equal(upgraded.version,source.version);
 const rollback=await rollbackUpgrade(upgraded.record!,{root,env});assert.equal(rollback.ready,true);assert.equal(rollback.rollbackVerified,true);assert.equal(await packageIdentity(active),old);
 // Status requests may create private diagnostics, but cannot initialize an account.
 for(const name of ['salt','storage.enc','keyring.json'])await assert.rejects(lstat(path.join(env.NOTESNOOK_PROFILE_DIR,name)),{code:'ENOENT'});
 let entries:string[]=[];try{entries=await readdir(env.NOTESNOOK_PROFILE_DIR);}catch(e:any){if(e.code!=='ENOENT')throw e;}assert(entries.every(name=>name==='diagnostics'));
});
