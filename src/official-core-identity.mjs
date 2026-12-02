import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
export const officialCorePin=Object.freeze({version:'8.1.3',commit:'642b3cc091378db0073e1e8222aa109d7c840247',tag:'v3.4.14',algorithm:'core-cjs-sha256-v1',artifactDigest:'77f57e57c38b79b3ebc8ef51094cac6e12a1d72c6722d9de35b2e3359d590277'});
// Match the distributed core runtime: built tests and source maps are omitted.
// Package-level integrity additionally covers the complete delivered bundle.
export function officialCoreDigest(root){
 const files=['package.json'];
 const walk=relative=>{for(const e of readdirSync(path.join(root,relative),{withFileTypes:true})){
  const file=path.posix.join(relative,e.name);
  if(e.isDirectory()&&e.name!=='__tests__')walk(file);
  else if(e.isFile()&&/\.(?:js|json)$/.test(e.name)&&! /\.(?:test|spec)\.js$/.test(e.name))files.push(file);
 }};
 walk('dist/cjs');const hash=createHash('sha256');
 for(const file of files.sort()){hash.update(file+'\0');hash.update(readFileSync(path.join(root,file)));hash.update('\0');}
 return hash.digest('hex');
}
export function assertOfficialCoreIdentity(root=fileURLToPath(new URL('../vendor/notesnook/packages/core',import.meta.url))){
 try{if(officialCoreDigest(root)===officialCorePin.artifactDigest)return officialCorePin;}catch{}
 const error=new Error('Official core build does not match the verified bridge revision');error.code='CORE_IDENTITY_UNSUPPORTED';throw error;
}
