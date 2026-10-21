// Existing-machine upgrade: keep the registered source, preserve both packages,
// and verify a fresh MCP connection. Never unlock an account or sync notes.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir,rename,realpath,lstat,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectRoot} from './project-runtime.mjs';
import {sourceIdentity,packageIdentity} from './build-identity.mjs';
import {activateRelease,rollbackActivation} from './activate-desktop.mjs';
import {acquireFileLock} from './activation-lock.mjs';
import {findHostCli,verifyInstalledCache,verifyRegisteredDesktop} from './install-desktop.mjs';
import {preflight} from './desktop-preflight.mjs';

const execute=promisify(execFile),selector='notesnook-desktop-local@notesnook-desktop-lab';
const active=root=>path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local');
const fail=code=>{throw Error(code);};
const code=e=>/^(UPGRADE|INSTALL|ACTIVATION|ROLLBACK|RELEASE|PACKAGE|BUILD|SOURCE|ACTIVE)_[A-Z_]+$/.test(e?.message)?e.message:'UPGRADE_IO_FAILED';
const privateState={account:'not-opened',sync:'not-run'};
const validUpgradeId=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
async function save(file,value){const tmp=file+'.tmp-'+randomUUID();await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,file);}
async function json(file){const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>65536)fail('UPGRADE_RECORD_INVALID');return JSON.parse(await readFile(file,'utf8'));}
const valid=d=>d&&/^\d+\.\d+\.\d+$/.test(d.version)&&/^[a-f0-9]{64}$/.test(d.sourceDigest)&&/^[a-f0-9]{64}$/.test(d.packageDigest)&&d.buildId===d.version+'-'+d.sourceDigest.slice(0,16);
async function descriptor(pkg){
 const s=await lstat(pkg);if(!s.isDirectory()||s.isSymbolicLink())fail('UPGRADE_PACKAGE_INVALID');
 const manifest=await json(path.join(pkg,'plugin.json')),b=await json(path.join(pkg,'BUILD.json'));
 const d={version:manifest.version,buildId:b.buildId,sourceDigest:b.sourceDigest,packageDigest:await packageIdentity(pkg)};
 if(manifest.name!=='notesnook-desktop-local'||!valid(d))fail('UPGRADE_PACKAGE_INVALID');return d;
}
async function host(cli,args,root,options){try{return JSON.parse((await options.run(cli,args,{cwd:root,env:{...options.env},timeout:120000,maxBuffer:1024*1024,encoding:'utf8'})).stdout);}catch{fail('UPGRADE_HOST_REQUEST_FAILED');}}
async function registered(root,options){
 const cli=await findHostCli(options.env);if(!cli)fail('INSTALL_HOST_CLI_MISSING');
 const listed=await host(cli,['plugin','marketplace','list','--json'],root,options),markets=listed?.marketplaces;
 if(!Array.isArray(markets))fail('UPGRADE_HOST_RESPONSE_INVALID');
 const matches=markets.filter(m=>m?.name==='notesnook-desktop-lab');
 if(matches.length!==1||typeof matches[0].root!=='string'||await realpath(matches[0].root)!==await realpath(path.join(root,'desktop-marketplace')))fail('UPGRADE_MARKETPLACE_CONFLICT');
 return cli;
}
function optionsWith(options){return {root:projectRoot,env:process.env,run:execute,check:preflight,...options};}
export async function checkUpgrade(releaseFile,options={}){
 options=optionsWith(options);const root=await realpath(options.root),r=await json(path.resolve(releaseFile));
 const relative=path.relative(root,path.resolve(r.package||''));
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))fail('UPGRADE_PACKAGE_OUTSIDE_PROJECT');
 if(r.state!=='verified'||!valid(r)||(await sourceIdentity(root)).sourceDigest!==r.sourceDigest)fail('RELEASE_NOT_VERIFIED_FOR_CURRENT_SOURCE');
 const candidate=await descriptor(r.package);
 if(JSON.stringify(candidate)!==JSON.stringify({version:r.version,buildId:r.buildId,sourceDigest:r.sourceDigest,packageDigest:r.packageDigest}))fail('UPGRADE_CANDIDATE_CHANGED');
 const current=await descriptor(active(root)),environment=await options.check(r.package,{env:options.env});
 if(environment.ready!==true)fail('INSTALL_DEPENDENCIES_MISSING');
 await registered(root,options);
 return {ready:true,state:'checked',current,candidate,...privateState};
}
async function installAndVerify(root,d,options){
 if((await descriptor(active(root))).packageDigest!==d.packageDigest)fail('ACTIVE_BUILD_CHANGED');
 const cli=await registered(root,options),result=await host(cli,['plugin','add',selector,'--json'],root,options);
 if(result?.pluginId!==selector||result.version!==d.version||typeof result.installedPath!=='string'||!path.isAbsolute(result.installedPath))fail('UPGRADE_HOST_RESPONSE_INVALID');
 await verifyInstalledCache(result.installedPath,d);
 const checked=await verifyRegisteredDesktop(path.join(root,'desktop-marketplace'),d,options);
 if((await descriptor(active(root))).packageDigest!==d.packageDigest)fail('ACTIVE_BUILD_CHANGED');
 return checked.runtime;
}
async function correlatedActivation(root,upgradeId){
 const base=path.join(root,'archive/builds'),matches=[];
 try{
  const stat=await lstat(base);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error();
  for(const entry of await readdir(base,{withFileTypes:true})){
   if(!entry.name.startsWith('activation-'))continue;
   if(!entry.isDirectory())throw Error();
   const file=path.join(base,entry.name,'ACTIVATION.json');let record;
   try{record=await json(file);}catch{throw Error();}
   if(!record||typeof record!=='object'||Array.isArray(record)||(record.upgradeId!==undefined&&!validUpgradeId(record.upgradeId)))throw Error();
   if(record.upgradeId===upgradeId)matches.push(file);
  }
 }catch(e){if(e.code!=='ENOENT')fail('UPGRADE_RECOVERY_SCAN_INCOMPLETE');}
 if(matches.length===0)fail('UPGRADE_ACTIVATION_NOT_RECORDED');
 if(matches.length!==1)fail('UPGRADE_ACTIVATION_AMBIGUOUS');
 return matches[0];
}
async function readUpgradeRecord(file,root){
 file=path.resolve(file);const parent=path.dirname(file);
 if(path.basename(file)!=='UPGRADE.json'||path.dirname(parent)!==path.join(root,'archive/upgrades')||!/^upgrade-[a-f0-9-]{36}$/.test(path.basename(parent)))fail('UPGRADE_RECORD_INVALID');
 if(await realpath(parent)!==parent)fail('UPGRADE_RECORD_INVALID');
 const r=await json(file);
 if(r.upgradeVersion!==1||!valid(r.current)||!valid(r.candidate)||!['prepared','activating-source','source-activated','installing','verified','rolling-back','rolled-back','rollback-incomplete','failed'].includes(r.state))fail('UPGRADE_RECORD_INVALID');
 if(r.upgradeId!==undefined&&(!validUpgradeId(r.upgradeId)||path.basename(parent)!=='upgrade-'+r.upgradeId))fail('UPGRADE_RECORD_INVALID');
 return r;
}
async function loadRecord(file,root){
 const r=await readUpgradeRecord(file,root);
 // The activation journal is durable before onPrepared can link it here. Only
 // recover that gap using its explicit transaction identity, never a build guess.
 if(r.activationRecord===undefined&&r.state==='prepared'&&r.upgradeId!==undefined)r.activationRecord=await correlatedActivation(root,r.upgradeId);
 if(typeof r.activationRecord!=='string'||!path.isAbsolute(r.activationRecord)||path.basename(r.activationRecord)!=='ACTIVATION.json'||path.dirname(path.dirname(r.activationRecord))!==path.join(root,'archive/builds')||!path.basename(path.dirname(r.activationRecord)).startsWith('activation-'))fail('UPGRADE_RECORD_INVALID');
 const a=await json(r.activationRecord);
 if(a.packageDigest!==r.candidate.packageDigest||a.backupDigest!==r.current.packageDigest||(r.upgradeId!==undefined&&a.upgradeId!==r.upgradeId))fail('UPGRADE_RECORD_INVALID');
 return r;
}
// Observation only: no maintenance lock, journal rewrite, host invocation or
// account access. A recorded success never substitutes for a fresh host check.
export async function inspectUpgrade(file,options={}){
 options=optionsWith(options);const root=await realpath(options.root);
 const r=await readUpgradeRecord(file,root);
 const digest=async directory=>{
  let s;try{s=await lstat(directory);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!s.isDirectory()||s.isSymbolicLink())fail('UPGRADE_PACKAGE_INVALID');
  return packageIdentity(directory);
 };
 let sourcePackage;
 const currentDigest=await digest(active(root));
 sourcePackage=currentDigest===null?'missing':currentDigest===r.current.packageDigest?'previous':currentDigest===r.candidate.packageDigest?'candidate':'changed';
 let activation={state:'not-recorded',link:'absent'},recoveryPackages;
 if(r.activationRecord!==undefined||(r.state==='prepared'&&r.upgradeId!==undefined)){
  try{
   const linked=await loadRecord(file,root),a=await json(linked.activationRecord),archive=path.dirname(linked.activationRecord);
   if(a.activationVersion!==1||!['prepared','activated','rolling-back','rolled-back'].includes(a.state)||a.active!==active(root)||a.backup!==path.join(archive,'notesnook-desktop-local')||a.stage!==path.join(path.dirname(active(root)),'.candidate-'+path.basename(archive).slice('activation-'.length))||await realpath(archive)!==archive)fail('UPGRADE_RECORD_INVALID');
   const observe=async(directory,expected)=>{
    const actual=await digest(directory);return actual===null?'missing':actual===expected?'matching':'changed';
   };
   recoveryPackages={backup:await observe(a.backup,r.current.packageDigest),staged:await observe(a.stage,r.candidate.packageDigest),displaced:await observe(path.join(archive,'replaced-build'),r.candidate.packageDigest)};
   activation={state:a.state,link:r.activationRecord===undefined?'correlated-not-saved':'recorded'};
  }catch(e){activation={state:'unconfirmed',link:r.activationRecord===undefined?'absent':'recorded',code:code(e)};}
 }
 const identity=d=>({version:d.version,buildId:d.buildId,sourceDigest:d.sourceDigest,packageDigest:d.packageDigest});
 return {ready:true,state:'inspected',recordState:r.state,current:identity(r.current),candidate:identity(r.candidate),sourcePackage,activation,...(recoveryPackages?{recoveryPackages}:{}),
  ...(r.failure?{recordedFailure:code({message:r.failure})}:{}),...(r.rollbackFailure?{recordedRollbackFailure:code({message:r.rollbackFailure})}:{}),
  observation:'point-in-time; revalidate before recovery',host:'not-checked',rollback:'not-attempted',...privateState};
}
async function revert(file,r,root,options){
 r.state='rolling-back';await save(file,r);
 await rollbackActivation(r.activationRecord,{root});
 const runtime=await installAndVerify(root,r.current,options);
 r.state='rolled-back';r.rollbackRuntime=runtime;await save(file,r);
 return {ready:true,state:r.state,version:r.current.version,buildId:r.current.buildId,rollbackVerified:true,record:file,...privateState};
}
export async function rollbackUpgrade(file,options={}){
 options=optionsWith(options);const root=await realpath(options.root),release=await acquireFileLock(path.join(root,'archive/upgrades/.upgrade.guard'),'UPGRADE');let r;
 try{r=await loadRecord(file,root);return await revert(file,r,root,options);}
 catch(e){if(r){r.state='rollback-incomplete';r.rollbackFailure=code(e);await save(file,r);}return {ready:false,state:'rollback-incomplete',code:code(e),record:file,...privateState};}
 finally{await release();}
}
export async function upgradeRelease(file,options={}){
 options=optionsWith(options);const root=await realpath(options.root),release=await acquireFileLock(path.join(root,'archive/upgrades/.upgrade.guard'),'UPGRADE');let r,log;
 try{
  const checked=await checkUpgrade(file,{...options,root});
  if(checked.current.packageDigest===checked.candidate.packageDigest){await verifyRegisteredDesktop(path.join(root,'desktop-marketplace'),checked.candidate,options);return {ready:true,state:'already-current',version:checked.candidate.version,...privateState};}
  const upgradeId=randomUUID(),directory=path.join(root,'archive/upgrades','upgrade-'+upgradeId);await mkdir(directory,{mode:0o700});log=path.join(directory,'UPGRADE.json');
  r={upgradeVersion:1,upgradeId,state:'prepared',createdAt:new Date().toISOString(),current:checked.current,candidate:checked.candidate};await save(log,r);
  await activateRelease(file,{root,upgradeId,expectedActiveDigest:r.current.packageDigest,onPrepared:async activationRecord=>{r.activationRecord=activationRecord;r.state='activating-source';await save(log,r);if(options.onRecord)await options.onRecord(log);}});
  r.state='source-activated';await save(log,r);
  r.state='installing';await save(log,r);const runtime=await installAndVerify(root,r.candidate,options);
  r.state='verified';r.runtime=runtime;await save(log,r);
  return {ready:true,state:'verified',version:r.candidate.version,buildId:r.candidate.buildId,record:log,...privateState};
 }catch(e){
  const failure=code(e);
  if(r?.activationRecord){
   r.failure=failure;
   try{const reverted=await revert(log,r,root,options);return {...reverted,ready:false,code:failure};}
   catch(rollbackError){r.state='rollback-incomplete';r.rollbackFailure=code(rollbackError);await save(log,r);return {ready:false,state:r.state,code:failure,rollbackCode:r.rollbackFailure,record:log,...privateState};}
  }
  if(r){r.state='failed';r.failure=failure;await save(log,r);}return {ready:false,state:'failed',code:failure,...(log?{record:log}:{}),...privateState};
 }finally{await release();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help')console.log('Usage: sh upgrade.sh --check /verified/build/RELEASE.json\n       sh upgrade.sh --upgrade /verified/build/RELEASE.json\n       sh upgrade.sh --inspect /project/archive/upgrades/upgrade-ID/UPGRADE.json\n       sh upgrade.sh --rollback /project/archive/upgrades/upgrade-ID/UPGRADE.json\nUses the registered source. Checks before upgrading, retains the old package and verifies a new connection. Failures attempt rollback and verification.\n--inspect reads record links and current package digests without writing, installing or probing the host.\nAfter interruption use the recovery record printed before the change. Account data is preserved.');
 else if(args.length!==2||!['--check','--upgrade','--rollback','--inspect'].includes(args[0])||!path.isAbsolute(args[1])){console.error('Invalid arguments. See --help.');process.exitCode=2;}
 else try{
  const result=await (args[0]==='--check'?checkUpgrade(args[1]):args[0]==='--inspect'?inspectUpgrade(args[1]):args[0]==='--rollback'?rollbackUpgrade(args[1]):upgradeRelease(args[1],{onRecord:file=>process.stderr.write('Recovery record: '+file+'\n')}));
  console.log(JSON.stringify(result,null,2));if(!result.ready)process.exitCode=1;
 }catch(e){console.error(JSON.stringify({ready:false,code:code(e),...privateState}));process.exitCode=1;}
}
