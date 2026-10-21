import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,access,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {acquireProfileLock as sourceAcquire} from '../src/profile-lock.js';
import {pathToFileURL} from 'node:url';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const acquire:typeof sourceAcquire=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/profile-lock.ts')).href)).acquireProfileLock:sourceAcquire;
const temp=()=>mkdtemp(path.join(tmpdir(),'nn-profile-lock-'));
async function child(dir:string){const p=spawn(process.execPath,['node_modules/tsx/dist/cli.mjs','tests/fixtures/profile-lock-child.ts',dir],{stdio:['pipe','pipe','pipe']});await once(p.stdout,'data');return p;}
async function retry(dir:string){for(let i=0;i<30;i++){try{return await acquire(dir);}catch(e:any){if(e.code!=='PROFILE_BUSY')throw e;await new Promise(r=>setTimeout(r,20));}}throw new Error('Child guard did not release');}
test('live owner excludes parallel clients and release is idempotent',async()=>{
 const dir=await temp(),lock=await acquire(dir);await assert.rejects(acquire(dir),(e:any)=>e.code==='PROFILE_BUSY');
 const owner=JSON.parse(await readFile(path.join(dir,'process.lock/owner.json'),'utf8'));assert.equal(owner.pid,process.pid);assert(owner.start);assert(owner.boot);assert(owner.pidNamespace);await lock.release();await lock.release();await assert.rejects(access(path.join(dir,'process.lock')));
 const next=await acquire(dir);await next.release();
});
test('unknown legacy, corrupt and foreign namespace locks are retained',async()=>{
 for(const mode of ['empty','corrupt','foreign']){const dir=await temp();
  if(mode==='foreign'){const l=await acquire(dir),file=path.join(dir,'process.lock/owner.json'),owner=JSON.parse(await readFile(file,'utf8'));await l.release();await mkdir(path.dirname(file));await writeFile(file,JSON.stringify({...owner,pidNamespace:'unverifiable'}));}
  else{await mkdir(path.join(dir,'process.lock'));if(mode==='corrupt')await writeFile(path.join(dir,'process.lock/owner.json'),'invalid');}
  const before=await readdir(path.join(dir,'process.lock'));await assert.rejects(acquire(dir),(e:any)=>e.code==='PROFILE_LOCK_UNKNOWN');assert.deepEqual(await readdir(path.join(dir,'process.lock')),before);
 }
});
test('SIGKILL recovery and racing acquirers produce exactly one owner',async()=>{
 const dir=await temp(),p=await child(dir);const done=once(p,'exit');p.kill('SIGKILL');await done;
 const first=await retry(dir);await first.release();
 const results=await Promise.allSettled(Array.from({length:8},()=>acquire(dir))),winners=results.filter((r:any)=>r.status==='fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof acquire>>>[];
 assert.equal(winners.length,1);for(const result of results)if(result.status==='rejected')assert.equal(result.reason.code,'PROFILE_BUSY');await winners[0].value.release();
 assert(!(await readdir(dir)).some(n=>n.startsWith('.process-stale-')));
});
test('a live process remains protected even if the helper lock is not held; PID reuse identity recovers',async()=>{
 const dir=await temp(),l=await acquire(dir),file=path.join(dir,'process.lock/owner.json'),owner=JSON.parse(await readFile(file,'utf8'));await l.release();
 await mkdir(path.dirname(file));await writeFile(file,JSON.stringify(owner));await assert.rejects(acquire(dir),(e:any)=>e.code==='PROFILE_BUSY');
 await writeFile(file,JSON.stringify({...owner,start:'0'}));const recovered=await acquire(dir);await recovered.release();
});
test('a prior boot identity recovers without trusting a reused live PID; unexpected lock content stays untouched',async()=>{
 const dir=await temp(),l=await acquire(dir),file=path.join(dir,'process.lock/owner.json'),owner=JSON.parse(await readFile(file,'utf8'));await l.release();
 await mkdir(path.dirname(file));await writeFile(file,JSON.stringify({...owner,boot:'previous-isolated-boot'}));const next=await acquire(dir);await next.release();
 await mkdir(path.dirname(file));await writeFile(file,JSON.stringify({...owner,start:'0'}));await writeFile(path.join(dir,'process.lock/unknown'),'keep');
 await assert.rejects(acquire(dir),(e:any)=>e.code==='PROFILE_LOCK_UNKNOWN');assert.equal(await readFile(path.join(dir,'process.lock/unknown'),'utf8'),'keep');
});
test('concurrent release of the same owned lock completes once and permits reopening',async t=>{
 const dir=await temp();t.after(()=>rm(dir,{recursive:true,force:true}));const lock=await acquire(dir);
 await Promise.all([lock.release(),lock.release(),lock.release()]);const next=await acquire(dir);await next.release();
});
for(const mode of ['corrupt','token','missing','extra','replaced'])test('release retains '+mode+' lock state, reports unknown ownership and exits without a live helper',async t=>{
 const dir=await temp();t.after(()=>rm(dir,{recursive:true,force:true}));
 const {stdout}=await promisify(execFile)(process.execPath,['node_modules/tsx/dist/cli.mjs','tests/fixtures/profile-lock-release.ts',dir,mode],{timeout:5000,killSignal:'SIGKILL',maxBuffer:4096});
 assert.deepEqual(JSON.parse(stdout),[{status:'rejected',code:'PROFILE_LOCK_UNKNOWN'},{status:'rejected',code:'PROFILE_LOCK_UNKNOWN'}]);
 // Probe only the kernel guard: acquiring the profile could recover a dead PID
 // and would change the very uncertain metadata this test must retain.
 await promisify(execFile)('/usr/bin/flock',['--exclusive','--nonblock',path.join(dir,'.process.guard'),'/bin/true'],{timeout:3000});
 if(mode==='corrupt')assert.equal(await readFile(path.join(dir,'process.lock/owner.json'),'utf8'),'retained corrupt owner');
 if(mode==='extra'){
  assert.equal(await readFile(path.join(dir,'process.lock/keep'),'utf8'),'retained unknown file');
  assert(JSON.parse(await readFile(path.join(dir,'process.lock/owner.json'),'utf8')).token);
 }
 if(mode==='replaced')assert(JSON.parse(await readFile(path.join(dir,'original-lock/owner.json'),'utf8')).token);
});
