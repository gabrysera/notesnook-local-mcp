import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm,symlink,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {developmentStatus,inspectOfficialSource,prepareDevelopment} from '../scripts/developer-setup.mjs';
import {dependencyPins as pins} from '../scripts/dependency-pins.mjs';
import {acquireFileLock} from '../scripts/activation-lock.mjs';
import {projectRoot,projectNode} from '../scripts/project-runtime.mjs';

async function fixture(t:any){
 const root=await mkdtemp(path.join(tmpdir(),'nn-developer-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'scripts'));await mkdir(path.join(root,'patches'));await mkdir(path.join(root,'src'));
 await cp(path.join(projectRoot,'src/official-core-identity.mjs'),path.join(root,'src/official-core-identity.mjs'));
 for(const file of ['project.mjs','project-runtime.mjs','dependency-pins.mjs','activation-lock.mjs','developer-setup.mjs','setup.sh'])await cp(path.join(projectRoot,'scripts',file),path.join(root,'scripts',file));
 await cp(path.join(projectRoot,pins.patch),path.join(root,pins.patch));
 await writeFile(path.join(root,'package.json'),'{}');return root;
}
function command(root:string,args:string[],env=process.env){return spawnSync(process.execPath,args,{cwd:root,env,encoding:'utf8',timeout:15000});}
async function linkedNode(root:string){const node=path.join(root,'tooling/node_modules/node/bin/node');await mkdir(path.dirname(node),{recursive:true});await symlink(projectNode,node);return node;}

test('fresh checkout failures are actionable for every project action, not silent bootstrap exits',async t=>{
 const root=await fixture(t),before=await readdir(root);
 for(const action of ['check','test','verify','probe','login','status','run']){
  const result=command(root,['scripts/project.mjs',action]);assert.equal(result.status,1);assert.match(result.stderr,/PROJECT_NODE_MISSING/);assert.match(result.stderr,/scripts\/setup.sh --check/);assert(!result.stderr.includes('PRIVATE_TOKEN'));
 }
 assert.deepEqual(await readdir(root),before);
});
test('help and invalid actions work without project Node or dependencies',async t=>{
 const root=await fixture(t);
 assert.equal(command(root,['scripts/project.mjs','--help']).status,0);
 const invalid=command(root,['scripts/project.mjs','typo']);assert.equal(invalid.status,2);assert(!invalid.stderr.includes('PROJECT_NODE_MISSING'));
});
test('doctor and setup check on a clean checkout stay offline and do not create profiles or install directories',async t=>{
 const root=await fixture(t),before=await readdir(root),env={...process.env,NOTESNOOK_PROFILE_DIR:path.join(root,'must-not-open-profile'),PRIVATE_TOKEN:'must-not-echo'};
 for(const entry of [['scripts/project.mjs','doctor','--json'],['scripts/developer-setup.mjs','--check','--json']]){
  const result=command(root,entry,env);assert.equal(result.status,1);assert(!result.stdout.includes('must-not-echo'));
  const report=JSON.parse(result.stdout);assert.equal(report.runtimeReady,false);assert.equal(report.network,'not-run');assert.equal(report.account,'not-opened');assert.equal(report.keyring,'not-accessed');assert.equal(report.preparationAllowed,true);
 }
 assert.deepEqual(await readdir(root),before);
});
test('runtime checks distinguish unavailable Node, wrong pinned version and missing project/core dependencies',async t=>{
 const root=await fixture(t),node=path.join(root,'tooling/node_modules/node/bin/node');await mkdir(path.dirname(node),{recursive:true});
 await writeFile(node,'#!/bin/sh\nprintf "wrong"\n',{mode:0o644});assert.match(command(root,['scripts/project.mjs','check']).stderr,/PROJECT_NODE_UNAVAILABLE/);
 await chmod(node,0o755);await writeFile(node,'#!/bin/sh\nprintf \'{"version":"21.0.0","abi":"127"}\'\n');assert.match(command(root,['scripts/project.mjs','check']).stderr,/PROJECT_NODE_VERSION_MISMATCH/);
 await rm(node);await symlink(projectNode,node);
 assert.match(command(root,['scripts/project.mjs','check']).stderr,/PROJECT_DEPENDENCIES_MISSING/);
 for(const file of ['node_modules/tsx/dist/cli.mjs','node_modules/typescript/bin/tsc']){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),'');}
 assert.match(command(root,['scripts/project.mjs','check']).stderr,/PROJECT_CORE_MISSING/);
});
test('native ABI failures keep raw loader errors private and a linked project Node cannot cause recursive bootstrap',async t=>{
 const root=await fixture(t);await linkedNode(root);
 for(const file of ['node_modules/tsx/dist/cli.mjs','node_modules/typescript/bin/tsc']){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),'');}
 const core=path.join(root,'vendor/notesnook/packages/core');await mkdir(path.join(core,'node_modules/better-sqlite3-multiple-ciphers'),{recursive:true});
 await writeFile(path.join(core,'package.json'),JSON.stringify({version:pins.coreVersion}));
 await writeFile(path.join(core,'node_modules/better-sqlite3-multiple-ciphers/index.js'),'throw Error("PRIVATE_NATIVE_LOADER_RESPONSE");');
 const result=command(root,['scripts/project.mjs','check']);assert.equal(result.status,1);assert.match(result.stderr,/PROJECT_NATIVE_MODULE_UNAVAILABLE/);assert(!result.stderr.includes('PRIVATE_NATIVE_LOADER_RESPONSE'));assert.equal(result.error,undefined);
});
test('missing prerequisites and unsupported platforms refuse preparation without invoking commands',async t=>{
 const root=await fixture(t);const missing=await developmentStatus(root,{env:{PATH:''}});assert.equal(missing.preparationAllowed,false);assert.equal(missing.prerequisitesReady,false);
 assert.equal((await developmentStatus('/nonexistent',{platform:'darwin'})).sourceState,'not-checked');
 let calls=0;await assert.rejects(prepareDevelopment(root,{env:{PATH:''},run:async()=>{calls++;}}),/PREPARATION_REFUSED/);assert.equal(calls,0);
});
test('incomplete fetches are resumable only while worktree is empty and origin is the pinned public repository',async t=>{
 const root=await fixture(t),vendor=path.join(root,'vendor/notesnook');await mkdir(vendor,{recursive:true});
 assert.equal((await inspectOfficialSource(root)).state,'empty');
 assert.equal(spawnSync('git',['init'],{cwd:vendor}).status,0);
 assert.equal((await inspectOfficialSource(root)).state,'incomplete-fetch');
 await writeFile(path.join(vendor,'keep-local-file'),'private');assert.equal((await inspectOfficialSource(root)).preparationAllowed,false);await rm(path.join(vendor,'keep-local-file'));
 spawnSync('git',['remote','add','origin','https://example.test/other.git'],{cwd:vendor});assert.equal((await inspectOfficialSource(root)).state,'different-origin');
});
test('same-checkout dependency preparation has a kernel lock and releases it after failures',async t=>{
 const root=await fixture(t),release=await acquireFileLock(path.join(root,'.local/development-preparation.guard'));
 try{await assert.rejects(prepareDevelopment(root),/DEVELOPMENT_BUSY/);}finally{await release();}
 await assert.rejects(prepareDevelopment(root,{env:{PATH:''}}),/PREPARATION_REFUSED/);
 const next=await acquireFileLock(path.join(root,'.local/development-preparation.guard'));await next();
});
test('pinned source accepts only the exact compatibility patch and refuses other edits before dependency writes',async t=>{
 const root=await fixture(t),vendor=path.join(root,'vendor/notesnook');await mkdir(path.dirname(vendor),{recursive:true});
 const run=(args:string[])=>{const r=spawnSync('git',['-C',vendor,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
 const clone=spawnSync('git',['clone','--shared','--no-checkout',path.join(projectRoot,'vendor/notesnook'),vendor],{encoding:'utf8'});assert.equal(clone.status,0,clone.stderr);
 run(['remote','set-url','origin',pins.officialRepository]);run(['sparse-checkout','init','--cone']);run(['sparse-checkout','set','packages/sodium']);run(['checkout','--detach',pins.officialCommit]);
 assert.equal((await inspectOfficialSource(root)).state,'pinned-clean');
 run(['apply',path.join(root,pins.patch)]);assert.equal((await inspectOfficialSource(root)).state,'pinned-with-known-patch');
 const file=path.join(vendor,pins.patchedFile),before=await readFile(file);assert.equal(createHash('sha256').update(before).digest('hex'),pins.patchedFileSha256);
 await writeFile(file,Buffer.concat([before,Buffer.from('\n// preserve local change\n')]));assert.equal((await inspectOfficialSource(root)).state,'modified');
 let called=false;await assert.rejects(prepareDevelopment(root,{run:async()=>{called=true;}}),/PREPARATION_REFUSED/);assert.equal(called,false);assert.deepEqual(await readFile(file),Buffer.concat([before,Buffer.from('\n// preserve local change\n')]));
});
