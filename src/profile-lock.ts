// Linux-only: flock serializes acquisition/recovery; process.lock excludes older clients.
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,lstat,readdir,rename,unlink,rmdir,open,readlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {EditorError} from './editor-error.js';
const fail=(code:string,message:string):never=>{throw new EditorError(code,message);};
async function identity(pid:number){
 const text=await readFile(`/proc/${pid}/stat`,'utf8'),fields=text.slice(text.lastIndexOf(')')+2).split(' ');
 return {start:fields[19],state:fields[0]};
}
async function context(){return {boot:(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim(),namespace:(await readFile('/proc/self/mountinfo','utf8')).split('\n').find(l=>l.includes(' /proc '))?.split(' ')[2]||'',pidNamespace:await readlink('/proc/self/ns/pid')};}
async function kernelGuard(dir:string){
 const file=path.join(dir,'.process.guard');
 const handle=await open(file,'a',0o600);await handle.close();
 const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())fail('PROFILE_LOCK_UNKNOWN','Profile lock guard is not a regular file; local inspection required');
 const child=spawn('/usr/bin/flock',['--exclusive','--nonblock','--no-fork',file,'/bin/sh','-c','printf READY; cat >/dev/null'],{stdio:['pipe','pipe','ignore']});
 child.stdin.on('error',()=>{});
 const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
 let timer:ReturnType<typeof setTimeout>;
 try{await new Promise<void>((resolve,reject)=>{
  timer=setTimeout(()=>reject(new EditorError('PROFILE_LOCK_UNAVAILABLE','Profile lock helper did not start')),3000);
  child.once('error',()=>reject(new EditorError('PROFILE_LOCK_UNAVAILABLE','Linux flock helper is unavailable')));
  child.once('exit',code=>reject(code===1?new EditorError('PROFILE_BUSY','Profile is already open'):new EditorError('PROFILE_LOCK_UNAVAILABLE','Linux flock helper failed')));
  child.stdout.once('data',data=>data.toString()==='READY'?resolve():reject(new EditorError('PROFILE_LOCK_UNAVAILABLE','Profile lock helper protocol failed')));
 });}catch(e){child.stdin.end();child.kill();await exited;throw e;}finally{clearTimeout(timer!);}
 return async()=>{child.stdin.end();await exited;};
}
export async function acquireProfileLock(dir:string){
 if(process.platform!=='linux')fail('PROFILE_LOCK_UNSUPPORTED','Profile lock recovery currently supports Linux only');
 const releaseGuard=await kernelGuard(dir),lock=path.join(dir,'process.lock'),ownerPath=path.join(lock,'owner.json');
 let owned=false;
 try{
  const ctx=await context(),pidNamespace=await ctx.pidNamespace,self=await identity(process.pid);
  if(!ctx.namespace||!/^pid:\[\d+\]$/.test(pidNamespace)||!/^\d+$/.test(self.start)||!ctx.boot)fail('PROFILE_LOCK_UNKNOWN','Linux process identity is unavailable; local inspection required');
  const owner={version:1,pid:process.pid,start:self.start,boot:ctx.boot,namespace:ctx.namespace,pidNamespace,token:randomUUID()};
  try{await mkdir(lock,{mode:0o700});owned=true;}catch(e:any){
   if(e.code!=='EEXIST')throw e;
   const stat=await lstat(lock);if(!stat.isDirectory()||stat.isSymbolicLink())fail('PROFILE_LOCK_UNKNOWN','Profile lock has unknown ownership; local inspection required');
   const names=await readdir(lock);if(names.length!==1||names[0]!=='owner.json')fail('PROFILE_LOCK_UNKNOWN','Legacy or incomplete profile lock requires local inspection');
   let previous:any;try{const info=await lstat(ownerPath);if(!info.isFile()||info.isSymbolicLink()||info.size>2048)throw new Error();previous=JSON.parse(await readFile(ownerPath,'utf8'));}catch{fail('PROFILE_LOCK_UNKNOWN','Profile lock identity is invalid; local inspection required');}
   if(previous.version!==1||!Number.isSafeInteger(previous.pid)||previous.pid<=0||!/^\d+$/.test(previous.start)||typeof previous.boot!=='string'||!previous.boot||typeof previous.token!=='string'||!previous.token||previous.namespace!==ctx.namespace||previous.pidNamespace!==pidNamespace)fail('PROFILE_LOCK_UNKNOWN','Profile lock identity cannot be verified; local inspection required');
   let dead=previous.boot!==ctx.boot;
   if(!dead){try{const live=await identity(previous.pid);dead=live.start!==previous.start||live.state==='Z'||live.state==='X';}catch(e:any){if(e.code==='ENOENT')dead=true;else fail('PROFILE_LOCK_UNKNOWN','Profile process identity cannot be checked; local inspection required');}}
   if(!dead)fail('PROFILE_BUSY','Profile is already open');
   // Guard serializes new clients. Old clients cannot remove the nonempty owned directory.
   const check=await lstat(lock);if(check.ino!==stat.ino||check.dev!==stat.dev)fail('PROFILE_LOCK_UNKNOWN','Profile lock changed during inspection');
   const quarantine=path.join(dir,'.process-stale-'+randomUUID());await rename(lock,quarantine);
   await unlink(path.join(quarantine,'owner.json'));await rmdir(quarantine);
   await mkdir(lock,{mode:0o700});owned=true;
  }
  const ownedIdentity=await lstat(lock);
  await writeFile(ownerPath,JSON.stringify(owner),{flag:'wx',mode:0o600});
  let releaseTask:Promise<void>|undefined;
  return {release(){
   return releaseTask??=(async()=>{
    try{
     const currentIdentity=await lstat(lock),names=await readdir(lock),info=await lstat(ownerPath);
     if(!currentIdentity.isDirectory()||currentIdentity.isSymbolicLink()||currentIdentity.ino!==ownedIdentity.ino||currentIdentity.dev!==ownedIdentity.dev||names.length!==1||names[0]!=='owner.json'||!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>2048)throw Error();
     const current=JSON.parse(await readFile(ownerPath,'utf8'));if(current.token!==owner.token)throw Error();
     await unlink(ownerPath);await rmdir(lock);
    }catch{fail('PROFILE_LOCK_UNKNOWN','Profile lock ownership changed or cannot be verified; lock state retained for local inspection');}
    finally{await releaseGuard();}
   })();
  }};
 }catch(e){if(owned){try{await rmdir(lock);}catch{/* Unknown nonempty state is retained. */}}await releaseGuard();throw e;}
}
