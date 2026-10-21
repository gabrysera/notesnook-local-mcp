// Linux flock is also a prerequisite of the existing profile lock. The helper
// releases its kernel lock when this process exits, including SIGKILL.
import {spawn} from 'node:child_process';
import {mkdir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';

export async function acquireActivationLock(root){
 return acquireFileLock(path.join(root,'archive/builds/.activation.guard'),'ACTIVATION');
}
export async function acquireFileLock(file,prefix='DEVELOPMENT'){
 if(!['ACTIVATION','DEVELOPMENT','UPGRADE'].includes(prefix))throw Error('INVALID_LOCK_KIND');
 if(process.platform!=='linux')throw Error(prefix+'_LOCK_UNSUPPORTED');
 await mkdir(path.dirname(file),{recursive:true});
 const handle=await open(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
 try{if(!(await handle.stat()).isFile())throw Error(prefix+'_LOCK_INVALID');}finally{await handle.close();}
 const child=spawn('/usr/bin/flock',['--exclusive','--nonblock','--no-fork',file,'/bin/sh','-c','printf READY; cat >/dev/null'],{stdio:['pipe','pipe','ignore']});
 child.stdin.on('error',()=>{});
 const closed=new Promise(resolve=>child.once('close',resolve));
 let timer;
 try{
  await new Promise((resolve,reject)=>{
   timer=setTimeout(()=>reject(Error(prefix+'_LOCK_UNAVAILABLE')),3000);
   child.once('error',()=>reject(Error(prefix+'_LOCK_UNAVAILABLE')));
   child.once('exit',code=>reject(Error(code===1?prefix+'_BUSY':prefix+'_LOCK_UNAVAILABLE')));
   child.stdout.once('data',data=>data.toString()==='READY'?resolve():reject(Error(prefix+'_LOCK_UNAVAILABLE')));
  });
 }catch(e){child.stdin.end();child.kill();await closed;throw e;}finally{clearTimeout(timer);}
 let released=false;
 return async()=>{if(released)return;released=true;child.stdin.end();await closed;};
}
