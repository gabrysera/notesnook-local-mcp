import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,lstat,utimes} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {writeDelivery,verifyDelivery,pluginName,marketplaceName} from '../scripts/delivery.mjs';
import {packageIdentity} from '../scripts/package-identity.mjs';
import {exportDelivery} from '../scripts/export-delivery.mjs';
const execute=promisify(execFile),archiveScript=fileURLToPath(new URL('../scripts/delivery-archive.py',import.meta.url));

async function fixture(t:any){
 const base=await mkdtemp(path.join(tmpdir(),'nn-export-')),root=path.join(base,'完整交付 with spaces'),pkg=path.join(root,'plugins',pluginName);
 t.after(()=>rm(base,{recursive:true,force:true}));await mkdir(pkg,{recursive:true});
 const sourceDigest='c'.repeat(64),version='0.1.39',buildId=version+'-'+sourceDigest.slice(0,16);
 await writeFile(path.join(pkg,'plugin.json'),JSON.stringify({name:pluginName,version}));
 await writeFile(path.join(pkg,'BUILD.json'),JSON.stringify({buildId,sourceDigest,platform:'linux',arch:'x64'}));
 const payload=path.join(pkg,'公式 样例.sh');await writeFile(payload,'#!/bin/sh\necho example\n',{mode:0o755});
 await mkdir(path.join(root,'.agents/plugins'),{recursive:true});
 await writeFile(path.join(root,'.agents/plugins/marketplace.json'),JSON.stringify({name:marketplaceName,plugins:[{name:pluginName,source:{source:'local',path:'./plugins/'+pluginName}}]}));
 const release={state:'verified',version,sourceDigest,buildId,package:pkg,packageDigest:await packageIdentity(pkg),privateTestValue:'PRIVATE_TOKEN'};
 const releaseFile=path.join(root,'RELEASE.json');await writeFile(releaseFile,JSON.stringify(release));await writeDelivery(root,release);
 const output=path.join(base,'exports'),name='notesnook-linux-x64-'+version+'-'+sourceDigest.slice(0,12);
 return {base,root,pkg,payload,release,releaseFile,output,name};
}

test('export preserves an executable Unicode payload and verifies a portable, path-free release copy',async t=>{
 const f=await fixture(t),before=await packageIdentity(f.root),result=await exportDelivery(f.releaseFile,{outputDirectory:f.output});
 assert.equal(result.ready,true);assert.equal(result.alreadyExported,false);
 const unpacked=path.join(f.base,'unpacked');await mkdir(unpacked);
 await execute('python3',[archiveScript,'extract',result.archive,unpacked,f.name]);
 const checked=await verifyDelivery(path.join(unpacked,f.name));assert.equal(checked.descriptor.packageDigest,f.release.packageDigest);
 assert.equal((await lstat(path.join(checked.packageRoot,'公式 样例.sh'))).mode&0o777,0o755);
 const copied=await readFile(path.join(checked.root,'RELEASE.json'),'utf8');assert(!copied.includes('PRIVATE_TOKEN'));assert(!copied.includes(f.base));
 assert.equal(JSON.parse(copied).package,'plugins/'+pluginName);
 assert.equal(await packageIdentity(f.root),before);
 assert.equal(await readFile(result.checksum,'utf8'),result.archiveSha256+'  '+path.basename(result.archive)+'\n');
 assert.equal(JSON.parse(await readFile(result.exportRecord,'utf8')).state,'verified');
});

test('exports are deterministic across output paths and source mtimes, and identical reruns do not overwrite',async t=>{
 const f=await fixture(t),first=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert(first.ready);
 const inode=(await lstat(first.archive)).ino;await utimes(f.payload,new Date(1000),new Date(1000));
 const second=await exportDelivery(f.releaseFile,{outputDirectory:path.join(f.base,'different')});assert(second.ready);assert.equal(second.archiveSha256,first.archiveSha256);
 const repeated=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert.equal(repeated.alreadyExported,true);assert.equal((await lstat(first.archive)).ino,inode);
});

test('retry completes missing metadata after interrupted publication, preserving the existing archive',async t=>{
 const f=await fixture(t),first=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert(first.ready);
 const inode=(await lstat(first.archive)).ino;await rm(first.checksum);await rm(first.exportRecord);
 const retry=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert(retry.ready);assert.equal(retry.alreadyExported,false);assert.equal((await lstat(retry.archive)).ino,inode);
 assert.equal(JSON.parse(await readFile(retry.exportRecord,'utf8')).archiveSha256,retry.archiveSha256);
});

for(const kind of ['archive','checksum','symlink']){
 test('conflicting '+kind+' is preserved without publishing any additional files',async t=>{
  const f=await fixture(t);await mkdir(f.output);
  const archive=path.join(f.output,f.name+'.tar.gz'),conflict=kind==='checksum'?archive+'.sha256':archive;
  const foreign=path.join(f.base,'foreign');await writeFile(foreign,'PRIVATE_TOKEN');
  if(kind==='symlink')await symlink(foreign,conflict);else await writeFile(conflict,'PRIVATE_TOKEN');
  const result=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert.equal(result.code,'EXPORT_DESTINATION_CONFLICT');assert(!JSON.stringify(result).includes('PRIVATE_TOKEN'));
  assert.deepEqual(await readdir(f.output),[path.basename(conflict)]);assert.equal(await readFile(conflict,'utf8'),'PRIVATE_TOKEN');
 });
}

for(const unexpected of ['.env','notes.txt','.agents/auth.json','plugins/another-plugin']){
 test('unexpected delivery entry '+unexpected+' is refused before export',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,unexpected),'PRIVATE_TOKEN');
  const result=await exportDelivery(f.releaseFile,{outputDirectory:f.output});assert.equal(result.code,'EXPORT_UNEXPECTED_ENTRY');assert(!JSON.stringify(result).includes('PRIVATE_TOKEN'));
  await assert.rejects(lstat(f.output),{code:'ENOENT'});
 });
}

test('changed payload and a failed release never produce output',async t=>{
 const f=await fixture(t);await writeFile(f.payload,'changed');
 assert.equal((await exportDelivery(f.releaseFile,{outputDirectory:f.output})).code,'DELIVERY_PACKAGE_CHANGED');
 await writeFile(f.releaseFile,JSON.stringify({...f.release,state:'failed'}));
 assert.equal((await exportDelivery(f.releaseFile,{outputDirectory:f.output})).code,'DELIVERY_RELEASE_NOT_VERIFIED');
 await assert.rejects(lstat(f.output),{code:'ENOENT'});
});

test('output inside the delivery is refused even through an existing directory alias',async t=>{
 const f=await fixture(t),alias=path.join(f.base,'alias');await symlink(f.root,alias);
 for(const outputDirectory of [path.join(f.root,'exports'),path.join(alias,'exports')])assert.equal((await exportDelivery(f.releaseFile,{outputDirectory})).code,'EXPORT_OUTPUT_INSIDE_DELIVERY');
 await assert.rejects(lstat(path.join(f.root,'exports')),{code:'ENOENT'});
});

test('missing Python returns a fixed error and removes only its own temporary copy',async t=>{
 const f=await fixture(t),result=await exportDelivery(f.releaseFile,{outputDirectory:f.output,python:path.join(f.base,'missing-python')});
 assert.equal(result.code,'EXPORT_PYTHON_MISSING');assert.deepEqual(await readdir(f.output),[]);assert((await lstat(f.releaseFile)).isFile());
});

test('archive extraction rejects traversal and links before writing files',async t=>{
 const f=await fixture(t),archive=path.join(f.base,'unsafe.tar.gz'),output=path.join(f.base,'unpack');await mkdir(output);
 for(const kind of ['traversal','link']){
  await execute('python3',['-c',"import tarfile,sys; t=tarfile.open(sys.argv[1],'w:gz'); i=tarfile.TarInfo('expected/../outside' if sys.argv[2]=='traversal' else 'expected/link'); i.type=tarfile.REGTYPE if sys.argv[2]=='traversal' else tarfile.SYMTYPE; i.linkname='../../outside'; t.addfile(i); t.close()",archive,kind]);
  await assert.rejects(execute('python3',[archiveScript,'extract',archive,output,'expected']));assert.deepEqual(await readdir(output),[]);
 }
});

test('export CLI explains missing arguments and provides help without project dependencies',async()=>{
 const script=fileURLToPath(new URL('../scripts/export-delivery.mjs',import.meta.url));
 const help=await execute(process.execPath,[script,'--help']);assert(help.stdout.includes('RELEASE.json'));
 await assert.rejects(execute(process.execPath,[script,'--out']),e=>{assert.equal((e as any).code,2);return true;});
});
