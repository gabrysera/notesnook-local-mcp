import {cp,mkdir,mkdtemp,readFile,writeFile,rename,rm,access,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
export function profileDirectory(env=process.env){
 if(env.NOTESNOOK_PROFILE_DIR){if(!path.isAbsolute(env.NOTESNOOK_PROFILE_DIR))throw new Error('Profile path must be absolute');return env.NOTESNOOK_PROFILE_DIR;}
 const base=env.XDG_DATA_HOME||path.join(env.HOME||'','/.local/share');if(!path.isAbsolute(base))throw new Error('Data path must be absolute');return path.join(base,'notesnook-desktop-plugin/profile');
}
export async function prepareSnapshot(source,root){
 const manifest=JSON.parse(await readFile(path.join(source,'plugin.json'),'utf8')),version=manifest.version;
 if(!/^\d+\.\d+\.\d+$/.test(version))throw new Error('Invalid runtime version');
 const hash=createHash('sha256');hash.update(JSON.stringify(manifest));
 // Packaging/launcher changes must not silently reuse a source-identical snapshot.
 for(const name of ['BUILD.json','launch.mjs','runtime-snapshot.mjs','runtime-inventory.mjs','.mcp.json','desktop-preflight.mjs','preflight.sh','INSTALL.md']){try{hash.update(name);hash.update(await readFile(path.join(source,name)));}catch(e){if(e.code!=='ENOENT')throw e;}}
 for(const name of (await readdir(path.join(source,'runtime/src'))).sort())hash.update(await readFile(path.join(source,'runtime/src',name)));
 const digest=hash.digest('hex').slice(0,16),id=version+'-'+digest,target=path.join(root,id);
 await mkdir(root,{recursive:true,mode:0o700});
 const ready=async()=>{const marker=JSON.parse(await readFile(path.join(target,'RUNTIME_READY.json'),'utf8'));if(marker.id!==id)throw new Error('Runtime marker mismatch');await access(path.join(target,'runtime/tooling/node_modules/node/bin/node'));return true;};
 let exists=false;try{exists=await ready();}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!exists){
  const stage=await mkdtemp(path.join(root,'.preparing-'));
  try{
   await cp(source,stage,{recursive:true,force:false,errorOnExist:false,mode:constants.COPYFILE_FICLONE});
   await writeFile(path.join(stage,'RUNTIME_READY.json'),JSON.stringify({id,version,digest}),{mode:0o600});
   try{await rename(stage,target);}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code)||!await ready())throw e;}
  }finally{await rm(stage,{recursive:true,force:true});}
 }
 // A pointer helps old connections report that a newer running snapshot exists.
 // Never use it for module loading or downgrade an already newer version.
 try{
  let old;try{old=JSON.parse(await readFile(path.join(root,'current.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const newer=!old||version.split('.').map(Number).some((n,i,parts)=>n>Number(old.version.split('.')[i])&&parts.slice(0,i).every((v,j)=>v===Number(old.version.split('.')[j])));
  if(newer||old.version===version){const tmp=path.join(root,'.current-'+randomUUID());await writeFile(tmp,JSON.stringify({version,id}),{mode:0o600});await rename(tmp,path.join(root,'current.json'));}
 }catch{/* Status hints must not prevent a healthy runtime from starting. */}
 return {path:target,version,id};
}
