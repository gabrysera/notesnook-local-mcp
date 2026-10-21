import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {prepareSnapshot} from '../scripts/runtime-snapshot.mjs';
import {connectionError,connectionMessages} from '../src/connection-status.js';
async function fixture(root:string,version:string){
 const dir=path.join(root,'source-'+version);await mkdir(path.join(dir,'runtime/src'),{recursive:true});await mkdir(path.join(dir,'runtime/tooling/node_modules/node/bin'),{recursive:true});
 await writeFile(path.join(dir,'plugin.json'),JSON.stringify({version}));await writeFile(path.join(dir,'runtime/src/late.js'),'export default "late dependency"');await writeFile(path.join(dir,'runtime/tooling/node_modules/node/bin/node'),'fixture');return dir;
}
test('persistent runtime survives source removal, supports concurrent preparation and keeps old versions usable',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'nn-runtime-test-')),cache=path.join(root,'runtimes'),source=await fixture(root,'0.1.19');
 try{
  const [one,two]=await Promise.all([prepareSnapshot(source,cache),prepareSnapshot(source,cache)]);assert.equal(one.path,two.path);assert.deepEqual((await prepareSnapshot(source,cache)).id,one.id);
  const next=await fixture(root,'0.1.20'),newer=await prepareSnapshot(next,cache);assert.notEqual(newer.path,one.path);
  await prepareSnapshot(source,cache);assert.equal(JSON.parse(await readFile(path.join(cache,'current.json'),'utf8')).version,'0.1.20');
  await rm(source,{recursive:true});assert.equal(await readFile(path.join(one.path,'runtime/src/late.js'),'utf8'),'export default "late dependency"');
  assert.equal(JSON.parse(await readFile(path.join(newer.path,'plugin.json'),'utf8')).version,'0.1.20');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('connection errors distinguish missing setup, removed runtime, keyring, busy profile, scope and database',()=>{
 assert.equal(connectionError('CHECK_LOCAL_PROFILE',{code:'ENOENT'}),connectionMessages.setup);
 assert.equal(connectionError('OPEN_DATABASE',{code:'MODULE_NOT_FOUND'}),connectionMessages.runtime);
 assert.equal(connectionError('LOOKUP_KEYRING',new Error('private')),connectionMessages.keyring);
 assert.equal(connectionError('OPEN_DATABASE',new Error('Profile is already open, or a stale process.lock needs local inspection.')),connectionMessages.busy);
 assert.equal(connectionError('CHECK_AUTHORIZATION',new Error('private')),connectionMessages.scope);
 assert.equal(connectionError('OPEN_DATABASE',{code:'SQLITE_CORRUPT'}),connectionMessages.database);
});

test('packaging metadata and launcher changes create new snapshots even with the same version and source',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'nn-runtime-content-')),cache=path.join(root,'runtimes'),source=await fixture(root,'0.1.30');
 try{const first=await prepareSnapshot(source,cache);await writeFile(path.join(source,'BUILD.json'),JSON.stringify({packagingPolicy:'fixture-v2'}));const second=await prepareSnapshot(source,cache);assert.notEqual(first.id,second.id);
  await writeFile(path.join(source,'launch.mjs'),'// changed synthetic launcher');const third=await prepareSnapshot(source,cache);assert.notEqual(second.id,third.id);
  await writeFile(path.join(source,'desktop-preflight.mjs'),'// synthetic preflight');const fourth=await prepareSnapshot(source,cache);assert.notEqual(third.id,fourth.id);
  assert.equal(await readFile(path.join(first.path,'runtime/src/late.js'),'utf8'),'export default "late dependency"');
 }finally{await rm(root,{recursive:true,force:true});}
});
