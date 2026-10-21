// Bootstrap uses Node builtins only, before any project dependencies exist.
import {spawn,spawnSync} from 'node:child_process';
import {access,lstat,mkdir,readdir,readFile,realpath,writeFile,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {dependencyPins as pins} from './dependency-pins.mjs';
import {projectRoot,requireProjectNode,inspectProjectRuntime} from './project-runtime.mjs';
import {acquireFileLock} from './activation-lock.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
async function present(file){try{await lstat(file);return true;}catch(e){if(e.code!=='ENOENT')throw e;return false;}}
export async function locateCommand(name,env=process.env){
 for(const directory of (env.PATH||'').split(path.delimiter).filter(p=>path.isAbsolute(p))){
  const file=path.join(directory,name);try{await access(file,constants.X_OK);if((await lstat(await realpath(file))).isFile())return file;}catch{}
 }return null;
}
function git(dir,args){return spawnSync('git',['-C',dir,...args],{stdio:'pipe',encoding:'utf8',timeout:10000});}
export async function inspectOfficialSource(root){
 const dir=path.join(root,'vendor/notesnook');
 if(!await present(dir))return {state:'missing',preparationAllowed:true};
 const info=await lstat(dir);if(!info.isDirectory()||info.isSymbolicLink())return {state:'unknown',preparationAllowed:false};
 const names=await readdir(dir);if(!names.length)return {state:'empty',preparationAllowed:true};
 if(!await present(path.join(dir,'.git')))return {state:'not-a-repository',preparationAllowed:false};
 const gitDirectory=await lstat(path.join(dir,'.git'));
 if(!gitDirectory.isDirectory()||gitDirectory.isSymbolicLink())return {state:'unknown-repository',preparationAllowed:false};
 const origin=git(dir,['config','--get','remote.origin.url']);
 if(origin.status===0&&origin.stdout.trim()!==pins.officialRepository)return {state:'different-origin',preparationAllowed:false};
 const head=git(dir,['rev-parse','--verify','HEAD']);
 if(head.status!==0){const refs=git(dir,['show-ref','--head']);const empty=names.every(n=>n==='.git')&&refs.status===1;return {state:empty?'incomplete-fetch':'incomplete-with-files',preparationAllowed:empty};}
 if(head.stdout.trim()!==pins.officialCommit)return {state:'different-commit',preparationAllowed:false};
 const staged=git(dir,['diff','--cached','--quiet']),changed=git(dir,['diff','HEAD','--name-only','-z']),untracked=git(dir,['ls-files','--others','--exclude-standard','-z']);
 if(staged.status!==0||changed.status!==0||untracked.status!==0)return {state:'modified',preparationAllowed:false};
 const files=changed.stdout.split('\0').filter(Boolean);
 if(untracked.stdout||files.some(file=>file!==pins.patchedFile))return {state:'modified',preparationAllowed:false};
 if(files.length&&sha(await readFile(path.join(dir,pins.patchedFile)))!==pins.patchedFileSha256)return {state:'modified',preparationAllowed:false};
 return {state:files.length?'pinned-with-known-patch':'pinned-clean',preparationAllowed:true};
}

export async function developmentStatus(root=projectRoot,{env=process.env,platform=process.platform,arch=process.arch}={}){
 const checks=[],add=(id,state,hint)=>checks.push({id,state,hint});
 const supported=platform==='linux'&&arch==='x64';
 add('platform',supported?'passed':'failed','Development preparation currently supports Linux x64 only.');
 if(!supported)return {runtimeReady:false,prerequisitesReady:false,preparationAllowed:false,sourceState:'not-checked',checks,account:'not-opened',keyring:'not-accessed',network:'not-run'};
 const commands={};
 for(const name of ['npm','git','python3','make','c++','flock']){
  commands[name]=await locateCommand(name,env);add('command-'+name,commands[name]?'passed':'failed','Required command: '+name+'; install it through your system package manager first.');
 }
 let source={state:'not-checked',preparationAllowed:false};
 if(commands.git)try{source=await inspectOfficialSource(root);}catch{}
 add('official-source',source.preparationAllowed?'passed':'warning',source.preparationAllowed?'The pinned official source can be prepared. Missing or incomplete downloads are fetched during preparation.':'The existing official source version, origin or modifications need review. Preparation will not reset or overwrite them.');
 let patchValid=false;try{patchValid=sha(await readFile(path.join(root,pins.patch)))===pins.patchSha256;}catch{}
 add('compatibility-patch',patchValid?'passed':'failed','The compatibility patch must match its pinned digest.');
 let runtimeReady=false,runtimeBlocksPreparation=false;
 try{inspectProjectRuntime(root);runtimeReady=true;add('project-runtime','passed','Project Node, development dependencies and encrypted in-memory SQLite checks passed.');}
 catch(e){add('project-runtime','failed',e.message);runtimeBlocksPreparation=['PROJECT_NODE_VERSION_MISMATCH','PROJECT_NODE_UNAVAILABLE','PROJECT_CORE_INVALID','PROJECT_CORE_VERSION_MISMATCH'].includes(e.code);}
 const prerequisitesReady=supported&&Object.values(commands).every(Boolean)&&patchValid;
 return {runtimeReady,prerequisitesReady,preparationAllowed:prerequisitesReady&&source.preparationAllowed&&!runtimeBlocksPreparation,sourceState:source.state,pins:{node:pins.node,core:pins.coreVersion,officialCommit:pins.officialCommit},checks,account:'not-opened',keyring:'not-accessed',network:'not-run'};
}
export function printDevelopmentStatus(status,json=false){
 if(json){console.log(JSON.stringify(status,null,2));return;}
 console.log(status.runtimeReady?'Development runtime checks passed.':'Development runtime dependencies are not ready.');
 for(const c of status.checks)if(c.state!=='passed')console.log(c.id+': '+c.hint);
 console.log(status.preparationAllowed?'Run sh scripts/setup.sh --prepare to prepare dependencies. This requires network access.':'Resolve the preparation conditions above first. Existing source and account data were preserved.');
}
function execute(file,args,{cwd,env}){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{cwd,env,stdio:'inherit'});child.once('error',()=>reject(Error('DEVELOPMENT_COMMAND_FAILED')));child.once('exit',code=>code===0?resolve():reject(Error('DEVELOPMENT_COMMAND_FAILED')));
 });
}
export async function prepareDevelopment(root=projectRoot,{env=process.env,run=execute}={}){
 root=path.resolve(root);
 const release=await acquireFileLock(path.join(root,'.local/development-preparation.guard'));
 try{return await prepareLocked(root,{env,run});}finally{await release();}
}
async function prepareLocked(root,{env,run}){
 root=path.resolve(root);const status=await developmentStatus(root,{env});
 if(!status.preparationAllowed){const e=Error('DEVELOPMENT_PREPARATION_REFUSED: Preparation conditions failed. Run sh scripts/setup.sh --check first. Existing source was not reset.');e.status=status;throw e;}
 const commands={};for(const name of ['npm','git'])commands[name]=await locateCommand(name,env);
 const stateDir=path.join(root,'.local'),recordFile=path.join(stateDir,'development-preparation.json');await mkdir(stateDir,{recursive:true,mode:0o700});
 const record={recordVersion:1,state:'running',phase:'start',node:pins.node,officialCommit:pins.officialCommit,startedAt:new Date().toISOString()};
 async function save(){const tmp=recordFile+'.tmp-'+randomUUID();await writeFile(tmp,JSON.stringify(record,null,2)+'\n',{mode:0o600});await rename(tmp,recordFile);}
 async function step(phase,fn){record.phase=phase;await save();console.log('Preparing development dependencies: '+phase);return fn();}
 let childEnv={...env,NODE_ENV:'development',npm_config_include:'dev',npm_config_cache:env.npm_config_cache||path.join(stateDir,'npm-cache')};
 const runAt=(file,args,cwd=root)=>run(file,args,{cwd,env:childEnv});
 try{
  await step('project-node',async()=>{
   const node=path.join(root,'tooling/node_modules/node/bin/node');
   if(!await present(node)){await mkdir(path.join(root,'tooling'),{recursive:true});await runAt(commands.npm,['install','--prefix','tooling','--save-exact','node@'+pins.node,'--no-audit','--no-fund']);}
   requireProjectNode(root);
  });
  const node=path.join(root,'tooling/node_modules/node/bin/node');childEnv={...childEnv,PATH:path.dirname(node)+path.delimiter+(env.PATH||'')};
  const vendor=path.join(root,'vendor/notesnook');
  await step('official-source',async()=>{
   const current=await inspectOfficialSource(root);if(!current.preparationAllowed)throw Error('DEVELOPMENT_SOURCE_CHANGED');
   await mkdir(vendor,{recursive:true});
   if(!await present(path.join(vendor,'.git')))await runAt(commands.git,['init'],vendor);
   const origin=git(vendor,['config','--get','remote.origin.url']);
   if(origin.status!==0)await runAt(commands.git,['remote','add','origin',pins.officialRepository],vendor);
   const head=git(vendor,['rev-parse','--verify','HEAD']);
   if(head.status!==0){await runAt(commands.git,['fetch','--depth','1','origin',pins.officialCommit],vendor);await runAt(commands.git,['checkout','--detach',pins.officialCommit],vendor);}
   if(!((await inspectOfficialSource(root)).preparationAllowed))throw Error('DEVELOPMENT_SOURCE_CHANGED');
  });
  await step('compatibility-patch',async()=>{
   if(sha(await readFile(path.join(root,pins.patch)))!==pins.patchSha256)throw Error('DEVELOPMENT_PATCH_CHANGED');
   const file=path.join(vendor,pins.patchedFile);
   if(sha(await readFile(file))!==pins.patchedFileSha256)await runAt(commands.git,['apply',path.join(root,pins.patch)],vendor);
   if(sha(await readFile(file))!==pins.patchedFileSha256)throw Error('DEVELOPMENT_PATCH_CHANGED');
  });
  await step('project-dependencies',()=>runAt(commands.npm,['ci','--include=dev','--no-audit','--no-fund']));
  await step('official-dependencies',()=>runAt(commands.npm,['ci','--include=dev','--ignore-scripts','--legacy-peer-deps','--no-audit','--no-fund'],vendor));
  childEnv={...childEnv,CI:'1',THREADS:'1'};
  await step('official-bootstrap',()=>runAt(node,['scripts/bootstrap.mjs','--scope','core'],vendor));
  await step('official-build',()=>runAt(node,['scripts/execute.mjs','core:build'],vendor));
  inspectProjectRuntime(root);
  childEnv={...childEnv,NODE_ENV:'production'};
  await step('isolated-probe',()=>runAt(node,['node_modules/tsx/dist/cli.mjs','src/probe.ts']));
  childEnv={...childEnv,NODE_ENV:'test'};
  await step('verify',()=>runAt(node,['scripts/project.mjs','verify']));
  record.state='complete';record.phase='verified';record.completedAt=new Date().toISOString();await save();return record;
 }catch(e){record.state='failed';record.failure=/^DEVELOPMENT_[A-Z_]+$/.test(e.message)?e.message:'DEVELOPMENT_PREPARATION_FAILED';await save();const failure=Error(record.failure+': stage '+record.phase+' did not complete. Keep existing directories and records; run --check before retrying.');failure.record=record;throw failure;}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);
 try{
  if(args.includes('--help'))console.log('Usage: sh scripts/setup.sh --check [--json]  Offline preflight\n       sh scripts/setup.sh --prepare         Download pinned dependencies and verify (network required)\nThis prepares development dependencies, not account sign-in. It does not open an account or the keyring.');
  else if(args.length===0||args.length===1&&args[0]==='--prepare')console.log(JSON.stringify(await prepareDevelopment()));
  else if(args[0]==='--check'&&args.every(a=>['--check','--json'].includes(a))){const r=await developmentStatus();printDevelopmentStatus(r,args.includes('--json'));if(!r.runtimeReady)process.exitCode=1;}
  else {process.stderr.write('Invalid arguments. See sh scripts/setup.sh --help.\n');process.exitCode=2;}
 }catch(e){if(e.status)printDevelopmentStatus(e.status);process.stderr.write(e.message+'\n');process.exitCode=1;}
}
