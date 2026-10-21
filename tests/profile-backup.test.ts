import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as sourceCore from '../src/core.js';
import * as sourceBridge from '../src/bridge.js';
import * as sourceBackup from '../src/profile-backup.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const moduleAt=async(name:string,fallback:any)=>bundle?import(pathToFileURL(path.join(bundle,'runtime/src',name+'.ts')).href):fallback;
const {openCore}:typeof sourceCore=await moduleAt('core',sourceCore),{Bridge}:typeof sourceBridge=await moduleAt('bridge',sourceBridge);
const {backupProfile,verifyProfileBackup,restoreProfile}:typeof sourceBackup=await moduleAt('profile-backup',sourceBackup);
const pass='isolated profile backup passphrase';
async function fixture(t:any){const root=await mkdtemp(path.join(tmpdir(),'nn-profile-backup-')),profile=path.join(root,'original'),cores=new Set<any>();await mkdir(profile);t.after(async()=>{for(const core of cores)await core.close();await rm(root,{recursive:true,force:true});});return {root,profile,backup:path.join(root,'backup'),restored:path.join(root,'restored'),cores};}
async function basic(t:any){const f=await fixture(t);await writeFile(path.join(f.profile,'salt'),Buffer.alloc(32,1));await writeFile(path.join(f.profile,'storage.enc'),Buffer.alloc(64,2));return f;}
test('closed official-core profile restores authorization, encrypted state, consumed receipts, pending plans and recovery assets',async t=>{
 const f=await fixture(t);let core=await openCore(pass,f.profile);f.cores.add(core);
 const bridge=new Bridge(core,true),book=await core.db.notebooks.add({title:'隔离备份'}),id=await core.db.notes.add({title:'原始标题',content:{type:'tiptap',data:'<p data-block-id="p">原文与公式 x²</p>'}});await core.db.notes.addToNotebook(book,id);
 const config={testOnly:true,notebookIds:[book],allowUnfiled:false,loginSyncPassedAt:123};await core.storage.write('bridge-config',config);await core.storage.write('isolated-session',{token:'SYNTHETIC_SESSION'});
 await writeFile(path.join(f.profile,'keyring.json'),JSON.stringify({profile:'a'.repeat(64),enabled:true}),{mode:0o600});
 await mkdir(path.join(f.profile,'editor-assets'));const asset=core.storage.seal({data:'SYNTHETIC_PNG',hash:'isolated'});await writeFile(path.join(f.profile,'editor-assets','sample.enc'),asset);
 const before=await bridge.read(id),plan=await bridge.preview([{id,expectedFingerprint:before.fingerprint,title:'改后标题'}]);await bridge.apply(plan.planId,true);
 const pending=await bridge.preview([{id,title:'尚未执行'}]),recovery=await bridge.recoveryPreview(plan.planId);await core.close();
 const backup=await backupProfile(f.profile,f.backup);assert.equal(backup.keyExported,false);assert.equal(backup.sync,'not-run');
 const verified=await verifyProfileBackup(f.backup);assert(!verified.record.files.some((f:any)=>f.path.includes('process.lock')||f.path==='.process.guard'));assert(!JSON.stringify(verified.record).includes(pass));
 for(const file of verified.record.files){const name=path.join(f.backup,'data',file.path);assert.equal((await lstat(name)).mode&0o777,0o600);const bytes=await readFile(name);for(const secret of [pass,'SYNTHETIC_SESSION','SYNTHETIC_PNG','原始标题'])assert(!bytes.includes(Buffer.from(secret)));}assert.equal((await lstat(f.backup)).mode&0o777,0o700);
 await restoreProfile(f.backup,f.restored);
 await assert.rejects(openCore('different wrong passphrase',f.restored),/unlock failed/);
 core=await openCore(pass,f.restored);f.cores.add(core);const restored=new Bridge(core,true);
 assert.deepEqual(await core.storage.read('bridge-config'),config);assert.deepEqual(await core.storage.read('isolated-session'),{token:'SYNTHETIC_SESSION'});assert.equal((await restored.read(id)).note.title,'改后标题');
 assert.equal((await core.storage.read('plan:'+pending.planId)).status,'preview');assert.equal((await restored.read(id)).content.data,before.content.data);await assert.rejects(restored.apply(plan.planId,true),/consumed/);
 assert.deepEqual(await readFile(path.join(f.restored,'editor-assets','sample.enc')),asset);assert.equal(core.storage.unseal(asset).data,'SYNTHETIC_PNG');
 assert.equal((await restored.apply(recovery.planId,true)).results[0].status,'saved-locally');assert.equal((await restored.read(id)).note.title,before.note.title);
});
test('busy profiles refuse backup without creating a destination or touching live data',async t=>{
 const f=await fixture(t),core=await openCore(pass,f.profile);try{await core.storage.write('test',true);await assert.rejects(backupProfile(f.profile,f.backup),{code:'PROFILE_BUSY'});await assert.rejects(lstat(f.backup),{code:'ENOENT'});}finally{await core.close();}
});
test('backup and restore never overwrite an existing destination and reject nested copies',async t=>{
 const f=await basic(t);await backupProfile(f.profile,f.backup);await assert.rejects(backupProfile(f.profile,f.backup),/DESTINATION_EXISTS/);await assert.rejects(restoreProfile(f.backup,f.profile),/DESTINATION_EXISTS/);
 await assert.rejects(backupProfile(f.profile,path.join(f.profile,'nested')),/OVERLAP/);await assert.rejects(restoreProfile(f.backup,path.join(f.backup,'nested')),/OVERLAP/);
});
for(const corruption of ['changed','extra','traversal','duplicate','incomplete'])test('backup verification rejects '+corruption+' before creating a restored profile',async t=>{
 const f=await basic(t);await backupProfile(f.profile,f.backup);const file=path.join(f.backup,'PROFILE-BACKUP.json'),record=JSON.parse(await readFile(file,'utf8'));
 if(corruption==='changed')await writeFile(path.join(f.backup,'data','salt'),Buffer.alloc(32,3));
 if(corruption==='extra')await writeFile(path.join(f.backup,'data','extra'),'unexpected');
 if(corruption==='traversal')record.files[0].path='../outside';if(corruption==='duplicate')record.files.push(record.files[0]);if(corruption==='incomplete')record.state='incomplete';
 await writeFile(file,JSON.stringify(record));await assert.rejects(restoreProfile(f.backup,f.restored));await assert.rejects(lstat(f.restored),{code:'ENOENT'});
});
for(const kind of ['symlink','hardlink','unfinished'])test('backup refuses '+kind+' source entries',async t=>{
 const f=await basic(t);if(kind==='symlink')await symlink(path.join(f.profile,'salt'),path.join(f.profile,'link'));if(kind==='hardlink')await link(path.join(f.profile,'salt'),path.join(f.profile,'link'));if(kind==='unfinished')await writeFile(path.join(f.profile,'storage.enc.tmp'),'partial');
 await assert.rejects(backupProfile(f.profile,f.backup));await assert.rejects(lstat(f.backup),{code:'ENOENT'});
});
test('an interrupted restore marker blocks both core opening and backup of the incomplete copy',async t=>{
 const f=await basic(t);await writeFile(path.join(f.profile,'.restore-incomplete'),'partial');await assert.rejects(openCore(pass,f.profile),/PROFILE_RESTORE_INCOMPLETE/);await assert.rejects(backupProfile(f.profile,f.backup),/RESTORE_INCOMPLETE/);
});
test('maintenance CLI performs a private byte-only backup/verify/restore roundtrip and rejects ambiguous options',async t=>{
 const f=await basic(t),run=promisify(execFile),cli=path.join(bundle||path.resolve('.'),'profile-maintenance.sh');
 for(const args of [['backup','--profile',f.profile,'--to',f.backup],['verify','--backup',f.backup],['restore','--backup',f.backup,'--to',f.restored]]){const result=await run('/bin/sh',[cli,...args]);assert(!result.stdout.includes(f.root));assert(JSON.parse(result.stdout).state);}
 await assert.rejects(run('/bin/sh',[cli,'backup','--to',f.backup,'--to',f.restored]),(e:any)=>e.code===1&&e.stderr.includes('BACKUP_ARGUMENTS_INVALID')&&!e.stderr.includes(f.root));
});
