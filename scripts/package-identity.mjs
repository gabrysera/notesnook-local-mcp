import {readdir,readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

// Shared by the release gate and standalone installer; no project dependencies.
export async function packageIdentity(directory){
 const hash=createHash('sha256');
 async function walk(dir,relative=''){
  for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
   const name=path.posix.join(relative,entry.name),file=path.join(dir,entry.name);hash.update(name+'\0');
   if(entry.isDirectory())await walk(file,name);
   else if(entry.isFile()){hash.update(String((await lstat(file)).mode&0o777)+'\0');hash.update(await readFile(file));hash.update('\0');}
   else throw Error('PACKAGE_MUST_BE_MATERIALIZED');
  }
 }
 await walk(directory);return hash.digest('hex');
}
