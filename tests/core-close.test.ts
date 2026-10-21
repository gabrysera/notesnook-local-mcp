import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {scryptSync} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import * as source from '../src/core.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const {openCore,Storage}:typeof source=bundle?await import(pathToFileURL(path.join(bundle,'runtime/src/core.ts')).href):source;
test('retrying close after uncertain lock release cannot resave encrypted storage with a cleared key',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-close-retry-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const pass='isolated close retry passphrase',core=await openCore(pass,dir);
 const expected={token:'SYNTHETIC_ACCOUNT_STATE'};await core.storage.write('isolated-session',expected);
 await writeFile(path.join(dir,'process.lock/owner.json'),'retained corrupt owner');
 await assert.rejects(core.close(),(e:any)=>e.code==='PROFILE_LOCK_UNKNOWN');
 const file=path.join(dir,'storage.enc'),before=await readFile(file);
 await assert.rejects(core.close(),(e:any)=>e.code==='PROFILE_LOCK_UNKNOWN');
 const after=await readFile(file);assert.deepEqual(after,before);
 const key=scryptSync(pass,await readFile(path.join(dir,'salt')),32);
 try{assert.deepEqual(new Storage(dir,key).unseal(after)['isolated-session'],expected);}finally{key.fill(0);}
 assert.equal(await readFile(path.join(dir,'process.lock/owner.json'),'utf8'),'retained corrupt owner');
});
test('an early transient close failure can be retried while the original key and database remain available',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-close-early-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const pass='isolated early close passphrase',core=await openCore(pass,dir),auto=core.db.syncer.sync.autoSync,stop=auto.stop;
 const failure=new Error('isolated temporary stop failure');auto.stop=async()=>{throw failure;};
 try{await assert.rejects(core.close(),e=>e===failure);}finally{auto.stop=stop;}
 await core.storage.write('isolated-session',{retained:true});await Promise.all([core.close(),core.close()]);
 const reopened=await openCore(pass,dir);
 try{assert.deepEqual(await reopened.storage.read('isolated-session'),{retained:true});}finally{await reopened.close();}
});
