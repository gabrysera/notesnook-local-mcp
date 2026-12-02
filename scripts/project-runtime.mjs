import {assertOfficialCoreIdentity} from '../src/official-core-identity.mjs';
// No dependency rebuild or profile access: always use the shipped Node ABI.
import {spawnSync} from 'node:child_process';
import {existsSync,accessSync,constants,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {dependencyPins} from './dependency-pins.mjs';
export const projectRoot=fileURLToPath(new URL('../',import.meta.url));
export const projectNode=path.join(projectRoot,'tooling/node_modules/node/bin/node');
const prepareHint='Run sh scripts/setup.sh --check first, then sh scripts/setup.sh --prepare in an isolated checkout.';
const fail=(code,hint)=>{const e=new Error(code+': '+hint);e.code=code;throw e;};
export function requireProjectNode(root=projectRoot){
 const node=path.join(root,'tooling/node_modules/node/bin/node');
 if(!existsSync(node))fail('PROJECT_NODE_MISSING','Project Node is missing. '+prepareHint);
 try{accessSync(node,constants.X_OK);}catch{fail('PROJECT_NODE_UNAVAILABLE','Project Node is not executable. Check file permissions and system runtime libraries. '+prepareHint);}
 const response=spawnSync(node,['-p','JSON.stringify({version:process.versions.node,abi:process.versions.modules})'],{encoding:'utf8',timeout:10000,stdio:'pipe'});
 let version;try{if(response.error||response.status!==0)throw Error();version=JSON.parse(response.stdout);}catch{fail('PROJECT_NODE_UNAVAILABLE','Project Node could not start. Check dependencies and Linux runtime libraries. '+prepareHint);}
 if(version.version!==dependencyPins.node)fail('PROJECT_NODE_VERSION_MISMATCH','Required project Node: '+dependencyPins.node+'; preserve existing dependencies rather than overwriting other versions. '+prepareHint);
 return {node,...version};
}
export function checkRuntime(root=projectRoot){
 const {node,abi}=requireProjectNode(root);
 if(process.versions.modules!==abi)fail('PROJECT_NODE_REQUIRED','Use project Node through scripts/project.mjs.');
 checkDependencies(root,node);
}
export function inspectProjectRuntime(root=projectRoot){
 const info=requireProjectNode(root);checkDependencies(root,info.node);return info;
}
function checkDependencies(root,node){
 for(const file of ['node_modules/tsx/dist/cli.mjs','node_modules/typescript/bin/tsc'])if(!existsSync(path.join(root,file)))fail('PROJECT_DEPENDENCIES_MISSING','Development dependencies are missing. '+prepareHint);
 const core=path.join(root,'vendor/notesnook/packages/core/package.json');
 if(!existsSync(core))fail('PROJECT_CORE_MISSING','The pinned official core source is missing. '+prepareHint);
 let version;try{version=JSON.parse(readFileSync(core,'utf8')).version;}catch{fail('PROJECT_CORE_INVALID','The official core manifest could not be read. Preserve and inspect the existing source.');}
 if(version!==dependencyPins.coreVersion)fail('PROJECT_CORE_VERSION_MISMATCH','The official core version does not match the project pin. Preserve and inspect the existing source.');
 // Load the actual encrypted SQLite binding before reporting a healthy runtime.
 const result=spawnSync(node,['--input-type=module','-e',"import {createRequire} from 'node:module';const r=createRequire(new URL('./vendor/notesnook/packages/core/package.json',import.meta.url));const DB=r('better-sqlite3-multiple-ciphers');const db=new DB(':memory:');db.close();"],{cwd:root,stdio:'pipe',timeout:10000});
 if(result.error||result.status!==0)fail('PROJECT_NATIVE_MODULE_UNAVAILABLE','Encrypted SQLite dependencies are missing or ABI-incompatible. Do not rebuild existing dependencies with system Node. '+prepareHint);
 try{assertOfficialCoreIdentity(path.dirname(core));}catch{fail('PROJECT_CORE_IDENTITY_MISMATCH','The official core build does not match the pinned artifact. Preserve existing source and prepare dependencies in an isolated checkout.');}
}
export function runNode(args,env={}){
 const result=spawnSync(projectNode,args,{cwd:projectRoot,stdio:'inherit',env:{...process.env,...env}});
 if(result.error||result.status!==0)throw new Error('PROJECT_COMMAND_FAILED');
}
