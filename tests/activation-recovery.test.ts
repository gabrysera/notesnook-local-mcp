import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rename,rm,lstat,symlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {activateRelease,rollbackActivation} from '../scripts/activate-desktop.mjs';
import {sourceIdentity,packageIdentity} from '../scripts/build-identity.mjs';
import {acquireActivationLock} from '../scripts/activation-lock.mjs';

async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),'nn-activation-recovery-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const folder of ['src','scripts','plugin-source','patches','tests','docs'])await mkdir(path.join(root,folder));
 for(const file of ['package.json','package-lock.json','docs/linux-install.md'])await writeFile(path.join(root,file),'fixture');
 const identity=await sourceIdentity(root),candidate=path.join(root,'candidate'),active=path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local');
 await mkdir(candidate);await mkdir(active,{recursive:true});
 await writeFile(path.join(active,'old-marker'),'old');
 const build={buildId:'synthetic-build',sourceDigest:identity.sourceDigest};
 await writeFile(path.join(candidate,'BUILD.json'),JSON.stringify(build));await writeFile(path.join(candidate,'payload'),'new');
 const record={...build,state:'verified',package:candidate,packageDigest:await packageIdentity(candidate)},file=path.join(root,'RELEASE.json');
 await writeFile(file,JSON.stringify(record));
 return {root,active,candidate,file};
}

test('rollback is repeatable after success and preserves both packages',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root});
 const first=await rollbackActivation(a.activationRecord,{root:f.root});
 const second=await rollbackActivation(a.activationRecord,{root:f.root});
 assert.deepEqual(second,first);assert.equal(await readFile(path.join(f.active,'old-marker'),'utf8'),'old');
 assert.equal(await readFile(path.join(second.replacedBuild,'payload'),'utf8'),'new');
});

test('prepared journal before either directory move can be rolled back without changing the old package',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
 // Reconstruct an interruption immediately after the prepared journal was saved.
 const stage=record.stage||path.join(path.dirname(f.active),'.candidate-fixture');
 await rename(f.active,stage);await rename(a.backup!,f.active);
 await writeFile(a.activationRecord,JSON.stringify({...record,stage,state:'prepared'}));
 const result=await rollbackActivation(a.activationRecord,{root:f.root});
 assert.equal(result.state,'rolled-back');assert.equal(await readFile(path.join(f.active,'old-marker'),'utf8'),'old');
 assert.equal(await readFile(path.join(stage,'payload'),'utf8'),'new');
});

for(const phase of ['old-moved','new-moved','rollback-started','new-displaced','old-restored']){
 test('rollback recovers the interrupted directory layout: '+phase,async t=>{
  const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
  const displaced=path.join(path.dirname(a.activationRecord),'replaced-build');
  if(phase==='old-moved')await rename(f.active,record.stage);
  if(['new-displaced','old-restored'].includes(phase))await rename(f.active,displaced);
  if(phase==='old-restored')await rename(a.backup!,f.active);
  record.state=['old-moved','new-moved'].includes(phase)?'prepared':'rolling-back';
  await writeFile(a.activationRecord,JSON.stringify(record));
  const result=await rollbackActivation(a.activationRecord,{root:f.root});
  assert.equal(result.state,'rolled-back');assert.equal(await readFile(path.join(f.active,'old-marker'),'utf8'),'old');
  assert.equal(await readFile(path.join(result.replacedBuild||record.stage,'payload'),'utf8'),'new');
  assert.deepEqual(await rollbackActivation(a.activationRecord,{root:f.root}),result);
 });
}

for(const changed of ['active','backup','staged','replaced']){
 test('rollback refuses a changed '+changed+' package before moving any directory',async t=>{
  const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
  const displaced=path.join(path.dirname(a.activationRecord),'replaced-build');
  if(changed==='staged')await rename(f.active,record.stage);
  if(changed==='replaced'){await rename(f.active,displaced);record.state='rolling-back';await writeFile(a.activationRecord,JSON.stringify(record));}
  const target={active:f.active,backup:a.backup!,staged:record.stage,replaced:displaced}[changed]!;
  await writeFile(path.join(target,'tampered'),'unexpected');
  const before=await packageIdentity(f.root),journal=await readFile(a.activationRecord);
  await assert.rejects(rollbackActivation(a.activationRecord,{root:f.root}),/CHANGED/);
  assert.equal(await packageIdentity(f.root),before);assert.deepEqual(await readFile(a.activationRecord),journal);
 });
}

test('an unfinished activation blocks new activation until its rollback completes',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
 record.state='prepared';await writeFile(a.activationRecord,JSON.stringify(record));
 const before=await packageIdentity(f.root);
 await assert.rejects(activateRelease(f.file,{root:f.root}),/ACTIVATION_INCOMPLETE/);
 assert.equal(await packageIdentity(f.root),before);
 await rollbackActivation(a.activationRecord,{root:f.root});
 const next=await activateRelease(f.file,{root:f.root});assert.equal(next.state,'activated');
});

test('an unfinished activation also blocks rollback of a different journal',async t=>{
 const f=await fixture(t),first=await activateRelease(f.file,{root:f.root}),second=await activateRelease(f.file,{root:f.root});
 const record=JSON.parse(await readFile(second.activationRecord,'utf8'));record.state='rolling-back';await writeFile(second.activationRecord,JSON.stringify(record));
 const before=await packageIdentity(f.root);
 await assert.rejects(rollbackActivation(first.activationRecord,{root:f.root}),/ACTIVATION_INCOMPLETE/);
 assert.equal(await packageIdentity(f.root),before);
});

test('unknown activation versions or states block later activation for local inspection',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
 for(const change of [{activationVersion:99},{state:'unknown'}]){
  await writeFile(a.activationRecord,JSON.stringify({...record,...change}));
  const before=await packageIdentity(f.root);
  await assert.rejects(activateRelease(f.file,{root:f.root}),/ACTIVATION_RECORD_UNSUPPORTED/);
  assert.equal(await packageIdentity(f.root),before);
 }
});

test('repeating rollback after a later change refuses to overwrite the changed active package',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root});
 await rollbackActivation(a.activationRecord,{root:f.root});await writeFile(path.join(f.active,'later-change'),'keep');
 const before=await packageIdentity(f.root);
 await assert.rejects(rollbackActivation(a.activationRecord,{root:f.root}),/ACTIVE_BUILD_CHANGED/);
 assert.equal(await packageIdentity(f.root),before);
});

test('the shared kernel lock refuses concurrent activation and rollback and can be reacquired',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),release=await acquireActivationLock(f.root);
 const before=await packageIdentity(f.root);
 try{
  await assert.rejects(activateRelease(f.file,{root:f.root}),/ACTIVATION_BUSY/);
  await assert.rejects(rollbackActivation(a.activationRecord,{root:f.root}),/ACTIVATION_BUSY/);
  assert.equal(await packageIdentity(f.root),before);
 }finally{await release();}
 assert.equal((await rollbackActivation(a.activationRecord,{root:f.root})).state,'rolled-back');
});

test('kernel lock is released after its owner is killed without requiring stale-file deletion',async t=>{
 const f=await fixture(t);
 const child=spawn(process.execPath,['--input-type=module','-e',`import {acquireActivationLock} from ${JSON.stringify(new URL('../scripts/activation-lock.mjs',import.meta.url).href)};await acquireActivationLock(${JSON.stringify(f.root)});process.stdout.write('LOCKED');await new Promise(()=>{});`],{stdio:['ignore','pipe','pipe']});
 const closed=once(child,'close');t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
 const ready=await new Promise<string>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('lock owner startup timed out')),5000);
  child.once('error',reject);child.once('exit',code=>reject(Error('lock owner exited: '+code)));
  child.stdout.once('data',data=>{clearTimeout(timer);resolve(data.toString());});
 });
 assert.equal(ready,'LOCKED');await assert.rejects(acquireActivationLock(f.root),/ACTIVATION_BUSY/);
 child.kill('SIGKILL');await closed;
 const release=await acquireActivationLock(f.root);await release();
 assert((await lstat(path.join(f.root,'archive/builds/.activation.guard'))).isFile());
});

for(const phase of ['prepared','activated']){
 test('first-install rollback preserves the candidate when there was no previous package: '+phase,async t=>{
  const f=await fixture(t);await rm(f.active,{recursive:true});
  const a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
  if(phase==='prepared'){await rename(f.active,record.stage);record.state='prepared';await writeFile(a.activationRecord,JSON.stringify(record));}
  const result=await rollbackActivation(a.activationRecord,{root:f.root});
  await assert.rejects(lstat(f.active),{code:'ENOENT'});
  assert.equal(await readFile(path.join(result.replacedBuild||record.stage,'payload'),'utf8'),'new');
  assert.deepEqual(await rollbackActivation(a.activationRecord,{root:f.root}),result);
 });
}

test('legacy activation journals retain their rollback path without fabricated backup digests',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
 for(const field of ['activationVersion','packageDigest','backupDigest','stage'])delete record[field];
 await writeFile(a.activationRecord,JSON.stringify(record));
 const result=await rollbackActivation(a.activationRecord,{root:f.root});assert.equal(result.state,'rolled-back');
 assert.equal(result.activationVersion,undefined);assert.equal(result.backupDigest,undefined);
 assert.equal(await readFile(path.join(f.active,'old-marker'),'utf8'),'old');
});

test('invalid paths, unknown journal versions and symlink packages are refused without replacing active content',async t=>{
 const f=await fixture(t),a=await activateRelease(f.file,{root:f.root}),record=JSON.parse(await readFile(a.activationRecord,'utf8'));
 for(const change of [{activationVersion:99},{backup:f.root},{stage:f.root}]){
  await writeFile(a.activationRecord,JSON.stringify({...record,...change}));
  await assert.rejects(rollbackActivation(a.activationRecord,{root:f.root}),/INVALID_ROLLBACK_RECORD/);
  assert.equal(await readFile(path.join(f.active,'payload'),'utf8'),'new');
 }
 await writeFile(a.activationRecord,JSON.stringify(record));
 const elsewhere=path.join(f.root,'saved-backup');await rename(a.backup!,elsewhere);await symlink(elsewhere,a.backup!);
 await assert.rejects(rollbackActivation(a.activationRecord,{root:f.root}),/ACTIVATION_PACKAGE_INVALID/);
 assert.equal(await readFile(path.join(f.active,'payload'),'utf8'),'new');
});
