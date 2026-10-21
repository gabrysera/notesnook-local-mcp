import {open,mkdir,readdir,lstat,realpath,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {acquireProfileLock} from './profile-lock.js';

const fail=(code:string):never=>{throw Object.assign(new Error(code),{code});};
const manifestName='PROFILE-BACKUP.json',marker='.restore-incomplete';
const ignored=new Set(['.process.guard','process.lock']);
const safe=(name:string)=>typeof name==='string'&&name.length>0&&!name.includes('\\')&&!name.includes('\0')&&!path.posix.isAbsolute(name)&&name.split('/').every(p=>p&&p!=='.'&&p!=='..'&&!ignored.has(p)&&!p.startsWith('.process-stale-')&&p!==marker);
const inside=(a:string,b:string)=>{const r=path.relative(a,b);return !r||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
async function directory(dir:string){const s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink())fail('BACKUP_UNSAFE_PATH');return realpath(dir);}
async function newPath(value:string){
 if(!path.isAbsolute(value)||value===path.parse(value).root)fail('BACKUP_ABSOLUTE_PATH_REQUIRED');
 const result=path.join(await directory(path.dirname(value)),path.basename(value));
 try{await lstat(result);fail('BACKUP_DESTINATION_EXISTS');}catch(e:any){if(e.code!=='ENOENT')throw e;}
 return result;
}
async function tree(root:string,profile=false,restoring=false){
 const files:string[]=[],directories:string[]=[];
 async function walk(dir:string,relative=''){
  for(const entry of (await readdir(dir)).sort()){
   if(!relative&&((profile&&ignored.has(entry))||(restoring&&entry===marker)))continue;
   const name=relative?relative+'/'+entry:entry;if(!safe(name))fail('BACKUP_UNSAFE_PATH');
   const file=path.join(dir,entry),s=await lstat(file);
   if(s.isSymbolicLink())fail('BACKUP_UNSAFE_PATH');
   if(s.isDirectory()){directories.push(name);await walk(file,name);}
   else if(s.isFile()&&s.nlink===1){if(/\.tmp(?:-|$)/.test(entry))fail('BACKUP_UNFINISHED_WRITE');files.push(name);}
   else fail('BACKUP_UNSAFE_PATH');
  }
 }
 await walk(root);return {files,directories};
}
async function transfer(file:string,destination?:string){
 const input=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW),hash=createHash('sha256');let output:any;
 try{
  const before=await input.stat();if(!before.isFile()||before.nlink!==1)fail('BACKUP_UNSAFE_PATH');
  if(destination)output=await open(destination,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  const buffer=Buffer.alloc(1024*1024);let size=0;
  for(;;){const {bytesRead}=await input.read(buffer,0,buffer.length,null);if(!bytesRead)break;const chunk=buffer.subarray(0,bytesRead);hash.update(chunk);if(output)await output.writeFile(chunk);size+=bytesRead;}
  const after=await input.stat();if(size!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)fail('BACKUP_SOURCE_CHANGED');
  if(output)await output.sync();return {size,sha256:hash.digest('hex')};
 }finally{await input.close();if(output)await output.close();}
}
async function snapshot(root:string,profile=false,restoring=false){
 const inventory=await tree(root,profile,restoring),files=[];
 for(const name of inventory.files)files.push({path:name,...await transfer(path.join(root,name))});
 return {directories:inventory.directories,files};
}
async function atomicJson(file:string,value:any){const tmp=file+'.tmp-'+randomUUID();await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,file);}
async function copyTree(source:string,target:string,inventory:{directories:string[];files:{path:string;size:number;sha256:string}[]}){
 for(const name of inventory.directories)await mkdir(path.join(target,name),{mode:0o700});
 for(const item of inventory.files){const actual=await transfer(path.join(source,item.path),path.join(target,item.path));if(actual.size!==item.size||actual.sha256!==item.sha256)fail('BACKUP_SOURCE_CHANGED');}
}
export async function backupProfile(profile:string,destination:string){
 if(!path.isAbsolute(profile))fail('BACKUP_ABSOLUTE_PATH_REQUIRED');
 const source=await directory(profile),target=await newPath(destination);
 if(inside(source,target)||inside(target,source))fail('BACKUP_PATHS_OVERLAP');
 try{await lstat(path.join(source,marker));fail('BACKUP_RESTORE_INCOMPLETE');}catch(e:any){if(e.code!=='ENOENT')throw e;}
 const lock=await acquireProfileLock(source);
 try{
  const salt=await lstat(path.join(source,'salt')),storage=await lstat(path.join(source,'storage.enc'));
  if(!salt.isFile()||salt.isSymbolicLink()||salt.size!==32||!storage.isFile()||storage.isSymbolicLink()||storage.size<28)fail('BACKUP_PROFILE_INVALID');
  const inventory=await snapshot(source,true);
  await mkdir(target,{mode:0o700});await atomicJson(path.join(target,manifestName),{backupVersion:1,state:'incomplete'});
  const data=path.join(target,'data');await mkdir(data,{mode:0o700});await copyTree(source,data,inventory);
  if(JSON.stringify(await snapshot(source,true))!==JSON.stringify(inventory))fail('BACKUP_SOURCE_CHANGED');
  const record={backupVersion:1,state:'complete',createdAt:new Date().toISOString(),unlock:'original-keyring-or-passphrase',keyExported:false,...inventory};
  await atomicJson(path.join(target,manifestName),record);await verifyProfileBackup(target);
  return {state:'backed-up',fileCount:inventory.files.length,bytes:inventory.files.reduce((n,f)=>n+f.size,0),keyExported:false,account:'not-opened',sync:'not-run'};
 }finally{await lock.release();}
}
export async function verifyProfileBackup(backup:string){
 if(!path.isAbsolute(backup))fail('BACKUP_ABSOLUTE_PATH_REQUIRED');
 const root=await directory(backup),file=path.join(root,manifestName),s=await lstat(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8*1024*1024)fail('BACKUP_RECORD_INVALID');
 let record:any;try{record=JSON.parse(await readFile(file,'utf8'));}catch{fail('BACKUP_RECORD_INVALID');}
 if(!record||record.backupVersion!==1||record.state!=='complete'||record.unlock!=='original-keyring-or-passphrase'||record.keyExported!==false||!Array.isArray(record.files)||!Array.isArray(record.directories)||record.files.length>100000||record.directories.length>100000)fail('BACKUP_RECORD_INVALID');
 const names=[...record.directories,...record.files.map((f:any)=>f?.path)];
 if(names.some(n=>!safe(n))||new Set(names).size!==names.length||record.files.some((f:any)=>!f||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{64}$/.test(f.sha256)))fail('BACKUP_RECORD_INVALID');
 if(!record.files.some((f:any)=>f.path==='salt'&&f.size===32)||!record.files.some((f:any)=>f.path==='storage.enc'&&f.size>=28))fail('BACKUP_RECORD_INVALID');
 if((await readdir(root)).sort().join('\0')!==[manifestName,'data'].sort().join('\0'))fail('BACKUP_CONTENT_CHANGED');
 const data=await directory(path.join(root,'data')),actual=await snapshot(data);
 if(JSON.stringify(actual)!==JSON.stringify({directories:record.directories,files:record.files}))fail('BACKUP_CONTENT_CHANGED');
 return {root,data,record};
}
export async function restoreProfile(backup:string,destination:string){
 const verified=await verifyProfileBackup(backup),target=await newPath(destination);
 if(inside(verified.root,target)||inside(target,verified.root))fail('BACKUP_PATHS_OVERLAP');
 await mkdir(target,{mode:0o700});await writeFile(path.join(target,marker),'Restore not yet complete\n',{flag:'wx',mode:0o600});
 const lock=await acquireProfileLock(target);
 try{
  await copyTree(verified.data,target,verified.record);await verifyProfileBackup(backup);
  if(JSON.stringify(await snapshot(target,true,true))!==JSON.stringify({directories:verified.record.directories,files:verified.record.files}))fail('BACKUP_CONTENT_CHANGED');
  await unlink(path.join(target,marker));
  return {state:'restored',fileCount:verified.record.files.length,unlock:'not-verified',requiresOriginalKey:true,account:'not-opened',sync:'not-run'};
 }finally{await lock.release();}
}
