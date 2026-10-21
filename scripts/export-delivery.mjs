// Export an immutable verified delivery, including historical builds.
// Uses only Node builtins, Python stdlib and the delivery verifier.
import {cp,mkdir,mkdtemp,readFile,writeFile,readdir,lstat,realpath,link,rm} from 'node:fs/promises';
import {constants,createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {verifyDelivery} from './delivery.mjs';
const execute=promisify(execFile),archiveScript=fileURLToPath(new URL('./delivery-archive.py',import.meta.url));

async function fileDigest(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function canonicalDestination(directory){
 try{return await realpath(directory);}catch(e){if(e.code!=='ENOENT')throw e;return path.join(await canonicalDestination(path.dirname(directory)),path.basename(directory));}
}
function inside(root,directory){const relative=path.relative(root,directory);return !relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep));}
async function assertLayout(root,d){
 const files=new Set(['RELEASE.json','DELIVERY.json',...Object.keys(d.supportFiles),'.agents/plugins/marketplace.json']);
 const containers=new Set(['.agents','.agents/plugins','plugins']);
 async function walk(relative=''){
  for(const entry of await readdir(path.join(root,relative),{withFileTypes:true})){
   const name=path.posix.join(relative,entry.name),file=path.join(root,name),stat=await lstat(file);
   if(stat.isSymbolicLink())throw Error('EXPORT_UNEXPECTED_ENTRY');
   if(name===d.package&&stat.isDirectory())continue; // Full contents are digest-verified separately.
   if(containers.has(name)&&stat.isDirectory())await walk(name);
   else if(!files.has(name)||!stat.isFile())throw Error('EXPORT_UNEXPECTED_ENTRY');
  }
 }
 await walk();
}
async function existingMatches(file,expected){
 try{const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||await fileDigest(file)!==expected)throw Error('EXPORT_DESTINATION_CONFLICT');return true;}
 catch(e){if(e.code==='ENOENT')return false;throw Error('EXPORT_DESTINATION_CONFLICT');}
}
async function publish(file,destination,digest){
 try{await link(file,destination);}catch(e){if(e.code!=='EEXIST'||!await existingMatches(destination,digest))throw Error('EXPORT_PUBLISH_FAILED');}
}

export async function exportDelivery(releaseFile,{outputDirectory,python='python3'}={}){
 const result={ready:false,phase:'verify-delivery',account:'not-opened',sync:'not-run'};
 let work;
 try{
  releaseFile=path.resolve(releaseFile);
  if(path.basename(releaseFile)!=='RELEASE.json')throw Error('EXPORT_RELEASE_REQUIRED');
  const verified=await verifyDelivery(path.dirname(releaseFile)),{root,descriptor:d}=verified;
  await assertLayout(root,d);
  const output=await canonicalDestination(path.resolve(outputDirectory||path.join(path.dirname(root),'exports')));
  if(inside(root,output))throw Error('EXPORT_OUTPUT_INSIDE_DELIVERY');
  await mkdir(output,{recursive:true});
  work=await mkdtemp(path.join(output,'.notesnook-export-'));
  const name='notesnook-linux-x64-'+d.version+'-'+d.sourceDigest.slice(0,12),staged=path.join(work,name);
  result.phase='prepare-copy';
  await cp(root,staged,{recursive:true,mode:constants.COPYFILE_FICLONE});
  await assertLayout(staged,d);
  // Public copy keeps identity fields and a relative path, never creator paths
  // or arbitrary fields attached to the local release record.
  const sourceRecord=JSON.parse(await readFile(path.join(staged,'RELEASE.json'),'utf8'));
  const portable={version:d.version,algorithm:'sha256',sourceDigest:d.sourceDigest,state:'verified',package:d.package,packageDigest:d.packageDigest,buildId:d.buildId};
  if(Number.isSafeInteger(sourceRecord.sourceFiles)&&sourceRecord.sourceFiles>=0)portable.sourceFiles=sourceRecord.sourceFiles;
  if(typeof sourceRecord.createdAt==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(sourceRecord.createdAt))portable.createdAt=sourceRecord.createdAt;
  await writeFile(path.join(staged,'RELEASE.json'),JSON.stringify(portable,null,2)+'\n');
  await verifyDelivery(staged);
  const archiveName=name+'.tar.gz',temporaryArchive=path.join(work,archiveName);
  async function archive(args){
   try{await execute(python,[archiveScript,...args],{timeout:300000,maxBuffer:16384});}
   catch(e){throw Error(e.code==='ENOENT'?'EXPORT_PYTHON_MISSING':'EXPORT_ARCHIVE_FAILED');}
  }
  result.phase='create-archive';await archive(['pack',staged,temporaryArchive,name]);
  result.phase='verify-archive';
  const extracted=path.join(work,'extracted');await mkdir(extracted);
  await archive(['extract',temporaryArchive,extracted,name]);
  const checked=await verifyDelivery(path.join(extracted,name));await assertLayout(checked.root,d);
  if(checked.descriptor.buildId!==d.buildId||checked.descriptor.packageDigest!==d.packageDigest)throw Error('EXPORT_ARCHIVE_MISMATCH');
  const archiveSha256=await fileDigest(temporaryArchive),archiveBytes=(await lstat(temporaryArchive)).size;
  const receipt={exportVersion:1,state:'verified',version:d.version,buildId:d.buildId,sourceDigest:d.sourceDigest,packageDigest:d.packageDigest,archive:archiveName,archiveSha256,archiveBytes};
  const checksumName=archiveName+'.sha256',receiptName=name+'.EXPORT.json';
  await writeFile(path.join(work,checksumName),archiveSha256+'  '+archiveName+'\n');
  await writeFile(path.join(work,receiptName),JSON.stringify(receipt,null,2)+'\n');
  const files=await Promise.all([archiveName,checksumName,receiptName].map(async file=>({temporary:path.join(work,file),destination:path.join(output,file),digest:await fileDigest(path.join(work,file))})));
  result.phase='publish';
  const existing=await Promise.all(files.map(file=>existingMatches(file.destination,file.digest)));
  for(const file of files)await publish(file.temporary,file.destination,file.digest);
  // The receipt is published last; interrupted publication can be completed by retry.
  for(const file of files)if(!await existingMatches(file.destination,file.digest))throw Error('EXPORT_PUBLISH_FAILED');
  return {...result,ready:true,phase:'exported',alreadyExported:existing.every(Boolean),...receipt,archive:path.join(output,archiveName),checksum:path.join(output,checksumName),exportRecord:path.join(output,receiptName)};
 }catch(e){return {...result,code:/^(EXPORT|DELIVERY)_[A-Z_]+$/.test(e?.message)?e.message:'EXPORT_FAILED'};}
 finally{if(work)await rm(work,{recursive:true,force:true}).catch(()=>{});}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),json=args.includes('--json'),positionals=args.filter(a=>a!=='--json');
 if(args.includes('--help'))console.log('Usage: npm run export -- /absolute/path/RELEASE.json [--out /output/directory] [--json]\nExports verified deliveries only. Does not install, sign in or synchronize. Requires Node 18+ and Python3.');
 else if(!positionals[0]||positionals[0].startsWith('--')||![1,3].includes(positionals.length)||(positionals.length===3&&(positionals[1]!=='--out'||!positionals[2]||positionals[2].startsWith('--')))){
  process.stderr.write('Provide RELEASE.json and optionally --out directory. See --help.\n');process.exitCode=2;
 }else{
  const result=await exportDelivery(positionals[0],{outputDirectory:positionals[2]});
  if(json)console.log(JSON.stringify(result,null,2));
  else if(result.ready)console.log((result.alreadyExported?'Existing archive verified: ':'Delivery exported and extraction verified: ')+result.archive+'\nChecksum: '+result.checksum+'\nExport record: '+result.exportRecord);
  else console.error('Export incomplete: '+result.code+' ('+result.phase+'). Preserve existing files; check the delivery and output directory before retrying.');
  if(!result.ready)process.exitCode=1;
 }
}
