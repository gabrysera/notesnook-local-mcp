import {cp,mkdir,readFile,writeFile,rename,lstat,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {projectRoot,checkRuntime} from './project-runtime.mjs';
import {sourceIdentity,packageIdentity} from './build-identity.mjs';
import {acquireActivationLock} from './activation-lock.mjs';

const digestPattern=/^[a-f0-9]{64}$/;
const validBuildId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
const activePath=root=>path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local');
async function exists(file){try{await lstat(file);return true;}catch(e){if(e.code!=='ENOENT')throw e;return false;}}
async function directoryDigest(directory){
 if(!await exists(directory))return null;
 const stat=await lstat(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('ACTIVATION_PACKAGE_INVALID');
 return packageIdentity(directory);
}
async function saveRecord(file,record){
 const temporary=file+'.tmp-'+randomUUID();
 await writeFile(temporary,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});await rename(temporary,file);
}
async function assertNoPending(root,except){
 const directory=path.join(root,'archive/builds');
 for(const entry of await readdir(directory,{withFileTypes:true})){
  if(!entry.isDirectory()||!entry.name.startsWith('activation-'))continue;
  const file=path.join(directory,entry.name,'ACTIVATION.json');if(file===except||!await exists(file))continue;
  const record=JSON.parse(await readFile(file,'utf8'));
  if(!['prepared','activated','rolling-back','rolled-back'].includes(record.state)||(record.activationVersion!==undefined&&record.activationVersion!==1))throw Error('ACTIVATION_RECORD_UNSUPPORTED: '+file);
  if(['prepared','rolling-back'].includes(record.state))throw Error('ACTIVATION_INCOMPLETE: '+file);
 }
}
async function withLock(root,action){const release=await acquireActivationLock(root);try{return await action();}finally{await release();}}

export async function activateRelease(releaseFile,{root=projectRoot,onPrepared,expectedActiveDigest,upgradeId}={}){
 root=path.resolve(root);releaseFile=path.resolve(releaseFile);
 if(upgradeId!==undefined&&(typeof upgradeId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(upgradeId)))throw Error('ACTIVATION_UPGRADE_ID_INVALID');
 return withLock(root,async()=>{
  await assertNoPending(root);
  const record=JSON.parse(await readFile(releaseFile,'utf8')),identity=await sourceIdentity(root);
  if(record.state!=='verified'||record.sourceDigest!==identity.sourceDigest)throw Error('RELEASE_NOT_VERIFIED_FOR_CURRENT_SOURCE');
  if(!validBuildId(record.buildId))throw Error('BUILD_IDENTITY_MISMATCH');
  const candidate=path.resolve(record.package),relative=path.relative(root,candidate);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('PACKAGE_OUTSIDE_PROJECT');
  if(!digestPattern.test(record.packageDigest)||await directoryDigest(candidate)!==record.packageDigest)throw Error('PACKAGE_VERIFICATION_MISMATCH');
  const build=JSON.parse(await readFile(path.join(candidate,'BUILD.json'),'utf8'));
  if(build.sourceDigest!==record.sourceDigest||build.buildId!==record.buildId)throw Error('BUILD_IDENTITY_MISMATCH');
  const active=activePath(root),id=record.buildId+'-'+randomUUID();
  if(expectedActiveDigest!==undefined&&await directoryDigest(active)!==expectedActiveDigest)throw Error('ACTIVE_BUILD_CHANGED');
  const archive=path.join(root,'archive/builds','activation-'+id),stage=path.join(path.dirname(active),'.candidate-'+id);
  await mkdir(path.dirname(active),{recursive:true});await mkdir(archive);
  await cp(candidate,stage,{recursive:true,mode:constants.COPYFILE_FICLONE});
  if(await directoryDigest(stage)!==record.packageDigest)throw Error('STAGED_PACKAGE_VERIFICATION_MISMATCH');
  if((await sourceIdentity(root)).sourceDigest!==record.sourceDigest)throw Error('SOURCE_CHANGED_BEFORE_ACTIVATION');
  const backupDigest=await directoryDigest(active),backup=backupDigest?path.join(archive,'notesnook-desktop-local'):null;
  if(expectedActiveDigest!==undefined&&backupDigest!==expectedActiveDigest)throw Error('ACTIVE_BUILD_CHANGED');
  const activation={activationVersion:1,...(upgradeId?{upgradeId}:{}),buildId:record.buildId,packageDigest:record.packageDigest,backupDigest,active,backup,stage,releaseFile,activatedAt:new Date().toISOString(),state:'prepared'};
  const log=path.join(archive,'ACTIVATION.json');await saveRecord(log,activation);
  if(onPrepared)await onPrepared(log);
  // Every interrupted layout after this journal is recoverable by rollback.
  if(backup)await rename(active,backup);
  try{await rename(stage,active);}catch(e){if(backup)await rename(backup,active);throw e;}
  activation.state='activated';await saveRecord(log,activation);
  return {...activation,activationRecord:log};
 });
}

// Existing journals have no backup digest. Keep their original conservative
// checks, but do not label their packages as verified by the new contract.
async function rollbackLegacy(file,a,active){
 if(!['activated','prepared'].includes(a.state)||!a.backup)throw Error('INVALID_ROLLBACK_RECORD');
 const displaced=path.join(path.dirname(a.backup),'replaced-build'),present=await exists(active);
 if(await exists(displaced))throw Error('ROLLBACK_LAYOUT_CHANGED');
 if(present){const build=JSON.parse(await readFile(path.join(active,'BUILD.json'),'utf8'));if(build.buildId!==a.buildId)throw Error('ACTIVE_BUILD_CHANGED');}
 if(!await exists(a.backup))throw Error('ROLLBACK_BACKUP_MISSING');
 if(present)await rename(active,displaced);
 try{await rename(a.backup,active);}catch(e){if(present)await rename(displaced,active);throw e;}
 a.state='rolled-back';a.replacedBuild=present?displaced:null;await saveRecord(file,a);return a;
}

export async function rollbackActivation(file,{root=projectRoot}={}){
 root=path.resolve(root);file=path.resolve(file);
 return withLock(root,async()=>{
  const a=JSON.parse(await readFile(file,'utf8')),active=activePath(root),archive=path.dirname(file);
  if(a.active!==active||path.dirname(archive)!==path.join(root,'archive/builds')||!path.basename(archive).startsWith('activation-')||path.basename(file)!=='ACTIVATION.json'||(a.backup!==null&&a.backup!==path.join(archive,'notesnook-desktop-local')))throw Error('INVALID_ROLLBACK_RECORD');
  const archiveStat=await lstat(archive);if(!archiveStat.isDirectory()||archiveStat.isSymbolicLink())throw Error('INVALID_ROLLBACK_RECORD');
  await assertNoPending(root,file);
  if(a.activationVersion===undefined)return rollbackLegacy(file,a,active);
  const expectedStage=path.join(path.dirname(active),'.candidate-'+path.basename(archive).slice('activation-'.length));
  if(a.activationVersion!==1||!validBuildId(a.buildId)||!digestPattern.test(a.packageDigest)||!(a.backupDigest===null||digestPattern.test(a.backupDigest))||(a.backup===null)!==(a.backupDigest===null)||a.stage!==expectedStage||!['prepared','activated','rolling-back','rolled-back'].includes(a.state))throw Error('INVALID_ROLLBACK_RECORD');
  const displaced=path.join(archive,'replaced-build');
  const current=await directoryDigest(active),backup=a.backup?await directoryDigest(a.backup):null,staged=await directoryDigest(a.stage),replaced=await directoryDigest(displaced);
  if(backup!==null&&backup!==a.backupDigest)throw Error('ROLLBACK_BACKUP_CHANGED');
  if((staged!==null&&staged!==a.packageDigest)||(replaced!==null&&replaced!==a.packageDigest)||(staged!==null&&replaced!==null))throw Error('ROLLBACK_LAYOUT_CHANGED');
  // A completed rollback or an interruption after restoring the old package.
  if(backup===null&&current===a.backupDigest){
   if(a.state==='rolled-back'){
    if(a.replacedBuild!==(replaced!==null?displaced:null))throw Error('ROLLBACK_LAYOUT_CHANGED');
    return a;
   }
   if(!['prepared','rolling-back'].includes(a.state)||(staged===null&&replaced===null))throw Error('ROLLBACK_LAYOUT_CHANGED');
  }else{
   if(a.state==='rolled-back')throw Error('ACTIVE_BUILD_CHANGED');
   if(a.backup!==null&&backup===null)throw Error('ROLLBACK_BACKUP_MISSING');
   if(current!==null&&current!==a.packageDigest)throw Error('ACTIVE_BUILD_CHANGED');
   if((current!==null&&(staged!==null||replaced!==null))||(current===null&&staged===null&&replaced===null))throw Error('ROLLBACK_LAYOUT_CHANGED');
   a.state='rolling-back';await saveRecord(file,a);
   if(current!==null)await rename(active,displaced);
   try{if(a.backup)await rename(a.backup,active);}catch(e){
    // For a reported filesystem error keep the candidate usable when possible.
    // If compensation also fails, the rolling-back journal still permits retry.
    if(current!==null||replaced!==null)await rename(displaced,active);
    throw e;
   }
  }
  a.state='rolled-back';a.replacedBuild=await exists(displaced)?displaced:null;await saveRecord(file,a);return a;
 });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 checkRuntime();const rollback=process.argv[2]==='--rollback',file=process.argv[rollback?3:2];
 if(!file)throw Error('RELEASE_RECORD_REQUIRED');
 console.log(JSON.stringify(await (rollback?rollbackActivation(file):activateRelease(file))));
}
