import {readdir,lstat,chmod} from 'node:fs/promises';
import path from 'node:path';

// Stable distribution modes, independent of the build checkout's umask.
// Full modes remain part of packageIdentity; do not weaken integrity checks.
export async function normalizePackagePermissions(root){
 async function walk(directory){
  for(const entry of await readdir(directory,{withFileTypes:true})){
   const file=path.join(directory,entry.name),stat=await lstat(file);
   if(stat.isSymbolicLink())throw Error('PACKAGE_MUST_BE_MATERIALIZED');
   if(stat.isDirectory())await walk(file);
   else if(stat.isFile())await chmod(file,stat.mode&0o111?0o755:0o644);
   else throw Error('PACKAGE_ENTRY_UNSUPPORTED');
  }
  await chmod(directory,0o755);
 }
 await walk(root);
}
