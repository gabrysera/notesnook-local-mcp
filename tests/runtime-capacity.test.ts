import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,symlink,lstat,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inventoryRuntimes,runtimeStorageHint} from '../scripts/runtime-inventory.mjs';
async function fixture(){
 const root=await mkdtemp(path.join(tmpdir(),'nn-runtime-capacity-')),proc=await mkdtemp(path.join(tmpdir(),'nn-proc-capacity-'));
 const ids=[];
 for(const version of ['0.1.35','0.1.34','0.1.33','0.1.32']){
  const digest='1234567890abcdef',id=version+'-'+digest;ids.push(id);const dir=path.join(root,id);await mkdir(dir);
  await writeFile(path.join(dir,'RUNTIME_READY.json'),JSON.stringify({id,version,digest}));await writeFile(path.join(dir,'synthetic.txt'),'synthetic runtime');
 }
 await writeFile(path.join(root,'current.json'),JSON.stringify({id:ids[0],version:'0.1.35'}));return {root,proc,ids};
}
test('runtime review retains two recent versions, current, calling and referenced runtimes; no writes',async()=>{
 const {root,proc,ids}=await fixture(),before=await readFile(path.join(root,'current.json'));
 const plain=await inventoryRuntimes(root,{procRoot:proc});assert.deepEqual(plain.cleanupPreview.candidates.map((s:any)=>s.id),ids.slice(2));
 assert.equal(plain.cleanupPreview.executionSupported,false);assert.equal(plain.cleanupSupported,false);assert(plain.totalAllocatedBytes>0);
 await mkdir(path.join(proc,'123'));await writeFile(path.join(proc,'123/cmdline'),path.join(root,ids[3])+'\0PRIVATE_TOKEN_NEVER_OUTPUT\0');
 const r=await inventoryRuntimes(root,{procRoot:proc,runningId:ids[2]});assert.equal(r.cleanupPreview.candidates.length,0);
 assert.equal(r.snapshots[2].protection,'calling-runtime');assert.equal(r.snapshots[3].protection,'visible-process');
 assert(!JSON.stringify(r).includes('PRIVATE_TOKEN'));assert.deepEqual(await readFile(path.join(root,'current.json')),before);assert.equal((await readdir(root)).length,5);
});
test('uncertain current pointer, process scan or unknown entries suppress all review candidates',async()=>{
 const {root,proc}=await fixture();
 let r=await inventoryRuntimes(root,{procRoot:path.join(proc,'absent')});assert(r.cleanupPreview.blockedReasons.includes('PROCESS_SCAN_INCOMPLETE'));assert.equal(r.cleanupPreview.candidates.length,0);
 await writeFile(path.join(root,'current.json'),'broken');r=await inventoryRuntimes(root,{procRoot:proc});assert(r.cleanupPreview.blockedReasons.includes('CURRENT_POINTER_UNVERIFIED'));assert.equal(r.cleanupPreview.candidates.length,0);
 const {root:other,proc:otherProc}=await fixture();await mkdir(path.join(other,'.preparing-fixture'));
 r=await inventoryRuntimes(other,{procRoot:otherProc});assert(r.cleanupPreview.blockedReasons.includes('UNKNOWN_ENTRIES_RETAINED'));assert.equal(r.cleanupPreview.candidates.length,0);
});
test('runtime inventory does not follow external symlinks and rejects a symlink root',async()=>{
 const {root,proc}=await fixture(),outside=await mkdtemp(path.join(tmpdir(),'nn-outside-runtime-'));await writeFile(path.join(outside,'account.enc'),'PRIVATE_PROFILE');
 await symlink(outside,path.join(root,'external'));const r=await inventoryRuntimes(root,{procRoot:proc});assert.equal(r.unknown.length,1);assert(!JSON.stringify(r).includes('PRIVATE_PROFILE'));assert.equal(r.cleanupPreview.candidates.length,0);
 const link=path.join(outside,'runtime-link');await symlink(root,link);await assert.rejects(inventoryRuntimes(link,{procRoot:proc}),/Unverifiable runtime root/);
});
test('capacity hint counts only snapshot directories without recursive sizing and never creates an absent root',async()=>{
 const {root}=await fixture();const hint=await runtimeStorageHint(root);assert.equal(hint.snapshotDirectoryCount,4);assert(hint.warnings.includes('RUNTIME_SNAPSHOTS_ACCUMULATING'));assert.equal(hint.automaticCleanup,false);
 const low=await runtimeStorageHint(root,{filesystem:async()=>({bavail:2,bsize:1024})});assert.equal(low.filesystemAvailableBytes,2048);assert(low.warnings.includes('RUNTIME_FILESYSTEM_LOW_SPACE'));
 const unavailable=await runtimeStorageHint(root,{filesystem:async()=>{throw new Error('PRIVATE_FS_ERROR');}});assert.equal(unavailable.filesystemAvailableBytes,null);assert(!JSON.stringify(unavailable).includes('PRIVATE_FS_ERROR'));
 const missing=path.join(root,'not-created');const r=await inventoryRuntimes(missing,{procRoot:'/nonexistent'});assert.equal(r.totalBytes,0);assert.equal(r.cleanupPreview.candidates.length,0);
 assert.equal((await runtimeStorageHint(missing)).state,'not-created');await assert.rejects(access(missing));
});
test('allocated byte totals use file blocks rather than silently labeling logical sizes as reclaimed space',async()=>{
 const {root,proc,ids}=await fixture();const r=await inventoryRuntimes(root,{procRoot:proc});
 let logical=0,allocated=0;for(const id of ids)for(const name of ['RUNTIME_READY.json','synthetic.txt']){const s=await lstat(path.join(root,id,name));logical+=s.size;allocated+=s.blocks*512;}
 assert.equal(r.totalBytes,logical);assert.equal(r.totalAllocatedBytes,allocated);
});
