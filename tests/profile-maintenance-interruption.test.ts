import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,readdir,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as sourceCore from '../src/core.js';
import * as sourceBackup from '../src/profile-backup.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=async(name:string,fallback:any)=>bundle?import(pathToFileURL(path.join(bundle,'runtime/src',name+'.ts')).href):fallback;
const {openCore}:typeof sourceCore=await load('core',sourceCore);
const {backupProfile,restoreProfile,verifyProfileBackup}:typeof sourceBackup=await load('profile-backup',sourceBackup);
const execute=promisify(execFile),pass='isolated interrupted maintenance passphrase',payloadBytes=3*1024**2;
const worker=(action:string,source:string,target:string,fault:string)=>['--import','tsx','tests/fixtures/profile-maintenance-fault.ts',action,source,target,fault];
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
async function inventory(root:string){
 const files:{name:string;size:number;hash:string}[]=[];
 async function walk(relative=''){
  for(const name of (await readdir(path.join(root,relative))).sort()){
   const next=path.join(relative,name),file=path.join(root,next),s=await lstat(file);
   if(s.isDirectory())await walk(next);else{assert(s.isFile());files.push({name:next,size:s.size,hash:digest(await readFile(file))});}
  }
 }
 await walk();return files;
}
async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),'nn-maintenance-interruption-')),profile=path.join(root,'source'),backup=path.join(root,'complete-backup');
 t.after(()=>rm(root,{recursive:true,force:true}));
 const core=await openCore(pass,profile);
 try{await core.storage.write('isolated-session',{token:'SYNTHETIC_INTERRUPTION_SESSION'});}finally{await core.close();}
 await writeFile(path.join(profile,'payload.bin'),Buffer.alloc(payloadBytes,0x5a));
 const encrypted=await readFile(path.join(profile,'storage.enc')),payloadHash=digest(await readFile(path.join(profile,'payload.bin')));
 return {root,profile,backup,encrypted,payloadHash};
}
async function sourceUnchanged(f:Awaited<ReturnType<typeof fixture>>){
 assert.deepEqual(await readFile(path.join(f.profile,'storage.enc')),f.encrypted);
 assert.equal(digest(await readFile(path.join(f.profile,'payload.bin'))),f.payloadHash);
}
async function originalKeyWorks(dir:string){
 const core=await openCore(pass,dir);
 try{assert.deepEqual(await core.storage.read('isolated-session'),{token:'SYNTHETIC_INTERRUPTION_SESSION'});}finally{await core.close();}
}
async function freeGuard(dir:string){
 for(let i=0;i<50;i++){
  try{await execute('/usr/bin/flock',['--exclusive','--nonblock',path.join(dir,'.process.guard'),'/bin/true'],{timeout:1000});return;}
  catch(e:any){if(e.code!==1)throw e;await new Promise(resolve=>setTimeout(resolve,20));}
 }
 throw Error('Isolated killed process retained its kernel guard');
}
async function interrupt(t:any,action:string,source:string,target:string){
 const child=spawn(process.execPath,worker(action,source,target,'partial-copy'),{stdio:['ignore','pipe','pipe']}),closed=once(child,'close');
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}});
 let stdout='',stderr='',timer:ReturnType<typeof setTimeout>;
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const checkpoint:any=await new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('No isolated copy checkpoint: '+stderr.slice(0,256))),10000);
  child.once('error',reject);child.once('exit',()=>reject(Error('Worker exited before its copy checkpoint')));
  child.stdout.on('data',chunk=>{
   stdout+=chunk;
   if(stdout.includes('\n'))try{resolve(JSON.parse(stdout.split('\n')[0]));}catch(e){reject(e);}
  });
 }).finally(()=>clearTimeout(timer!));
 assert.deepEqual(checkpoint,{checkpoint:'partial-copy',action,pid:child.pid,bytes:1024**2});
 child.kill('SIGKILL');const [code,signal]=await closed;assert.equal(code,null);assert.equal(signal,'SIGKILL');assert.equal(stderr,'');
 await freeGuard(action==='backup'?source:target);
}
test('SIGKILL during actual CLI backup retains incomplete bytes and permits a fresh backup and decryptable restore',async t=>{
 const f=await fixture(t),partial=path.join(f.root,'interrupted-backup');await interrupt(t,'backup',f.profile,partial);
 const record=JSON.parse(await readFile(path.join(partial,'PROFILE-BACKUP.json'),'utf8'));
 assert.equal(record.state,'incomplete');assert.equal((await lstat(path.join(partial,'data/payload.bin'))).size,1024**2);
 const before=await inventory(partial);await assert.rejects(verifyProfileBackup(partial),{code:'BACKUP_RECORD_INVALID'});
 await assert.rejects(backupProfile(f.profile,partial),{code:'BACKUP_DESTINATION_EXISTS'});
 await backupProfile(f.profile,f.backup);await verifyProfileBackup(f.backup);const restored=path.join(f.root,'restored');await restoreProfile(f.backup,restored);
 await originalKeyWorks(restored);assert.equal((await lstat(path.join(restored,'payload.bin'))).size,payloadBytes);
 await sourceUnchanged(f);assert.deepEqual(await inventory(partial),before);
});
test('SIGKILL during actual CLI restore retains its marker and refuses opening, backing up or overwriting the partial copy',async t=>{
 const f=await fixture(t);await backupProfile(f.profile,f.backup);const backupBefore=await inventory(f.backup),partial=path.join(f.root,'interrupted-restore');
 await interrupt(t,'restore',f.backup,partial);assert.equal((await lstat(path.join(partial,'payload.bin'))).size,1024**2);
 const before=await inventory(partial);assert(before.some(f=>f.name==='.restore-incomplete'));
 await assert.rejects(openCore(pass,partial),{code:'PROFILE_RESTORE_INCOMPLETE'});
 await assert.rejects(backupProfile(partial,path.join(f.root,'must-not-back-up')),{code:'BACKUP_RESTORE_INCOMPLETE'});
 await assert.rejects(restoreProfile(f.backup,partial),{code:'BACKUP_DESTINATION_EXISTS'});
 const restored=path.join(f.root,'fresh-restore');await restoreProfile(f.backup,restored);await originalKeyWorks(restored);
 await sourceUnchanged(f);assert.deepEqual(await inventory(f.backup),backupBefore);assert.deepEqual(await inventory(partial),before);
});
for(const action of ['backup','restore'])test('actual CLI '+action+' reports a simulated ENOSPC flush failure, preserves incomplete state and allows a fresh destination',async t=>{
 const f=await fixture(t);await backupProfile(f.profile,f.backup);const backupBefore=await inventory(f.backup),partial=path.join(f.root,'flush-failed-'+action),input=action==='backup'?f.profile:f.backup;
 await assert.rejects(execute(process.execPath,worker(action,input,partial,'sync-failure'),{timeout:10000,maxBuffer:4096}),(e:any)=>{
  assert.equal(e.code,1);assert.equal(e.stdout,'');assert.deepEqual(JSON.parse(e.stderr),{state:'failed',code:'BACKUP_IO_FAILED',account:'not-opened',sync:'not-run'});assert(!e.stderr.includes(f.root));return true;
 });
 await freeGuard(action==='backup'?f.profile:partial);const before=await inventory(partial);
 if(action==='backup'){
  assert.equal(JSON.parse(await readFile(path.join(partial,'PROFILE-BACKUP.json'),'utf8')).state,'incomplete');
  await assert.rejects(verifyProfileBackup(partial),{code:'BACKUP_RECORD_INVALID'});
  const retry=path.join(f.root,'fresh-backup');await backupProfile(f.profile,retry);await verifyProfileBackup(retry);
 }else{
  assert(before.some(f=>f.name==='.restore-incomplete'));await assert.rejects(openCore(pass,partial),{code:'PROFILE_RESTORE_INCOMPLETE'});
  const retry=path.join(f.root,'fresh-restore');await restoreProfile(f.backup,retry);await originalKeyWorks(retry);
 }
 await sourceUnchanged(f);assert.deepEqual(await inventory(f.backup),backupBefore);assert.deepEqual(await inventory(partial),before);
});
