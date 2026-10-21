import {mkdir,writeFile,readFile,rename,readdir,lstat,unlink} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {editorError} from './editor-error.js';
// Local recovery assets use the profile encryption key. Never store decoded images on disk.
const assetName=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/;
function metadataIdentity(hash:string,metadata:any){return JSON.stringify([hash,...['id','key','iv','salt','size','chunkSize','mimeType','alg','hashType'].map(k=>metadata[k]??null)]);}
function assetId(hash:string,metadata:any){const hex=createHash('sha256').update(metadataIdentity(hash,metadata)).digest('hex').slice(0,32);return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}
function validRecord(record:any,hash:string){return record?.hash===hash&&typeof record.data==='string'&&record.digest===createHash('sha256').update(Buffer.from(record.data,'base64')).digest('hex');}
export async function cachedEditorImage(core:any,hash:string,metadata:any){
 const id=assetId(hash,metadata);let sealed:Buffer;
 try{sealed=await readFile(path.join(core.dir,'editor-assets',id+'.enc'));}catch(e:any){if(e.code==='ENOENT')return null;throw e;}
 try{const record=core.storage.unseal(sealed);if(!validRecord(record,hash)||metadataIdentity(hash,record.metadata)!==metadataIdentity(hash,metadata))throw new Error();}
 catch{editorError('IMAGE_RECOVERY_ASSET_UNAVAILABLE','Encrypted image recovery asset is unavailable; no note write was performed');}
 return {id,hash};
}
// Only old UNREFERENCED ciphertext is collected. Every stored record is scanned conservatively.
export async function pruneUnreferencedEditorAssets(core:any,now=Date.now(),activeAssets:{id:string}[]=[]){
 const referenced=new Set<string>(activeAssets.map(a=>a.id));
 const walk=(value:any)=>{if(!value||typeof value!=='object')return;if(typeof value.id==='string'&&assetName.test(value.id+'.enc'))referenced.add(value.id);for(const v of Object.values(value))walk(v);};
 if(core.storage.operationAssetIds){for(const id of await core.storage.operationAssetIds())referenced.add(id);for(const value of Object.values(core.storage.values))walk(value);}
 else for(const key of await core.storage.getAllKeys())walk(await core.storage.read(key));
 const dir=path.join(core.dir,'editor-assets');let entries:string[];try{entries=await readdir(dir);}catch(e:any){if(e.code==='ENOENT')return {removed:0};throw e;}
 let removed=0;for(const name of entries){if(!assetName.test(name)||referenced.has(name.slice(0,-4)))continue;const file=path.join(dir,name),stat=await lstat(file);if(!stat.isFile()||stat.nlink!==1||now-stat.mtimeMs<7*86400000)continue;await unlink(file);removed++;}return {removed};
}
export async function backupEditorImage(core:any,hash:string,image:{mimeType:string;data:string},metadata:any,activeAssets:{id:string}[]=[]){
 await pruneUnreferencedEditorAssets(core,Date.now(),activeAssets);
 const existing=await cachedEditorImage(core,hash,metadata);if(existing)return existing;
 const id=assetId(hash,metadata),dir=path.join(core.dir,'editor-assets');await mkdir(dir,{recursive:true,mode:0o700});
 const record={hash,mimeType:image.mimeType,data:image.data,metadata,digest:createHash('sha256').update(Buffer.from(image.data,'base64')).digest('hex')};
 const tmp=path.join(dir,id+'.tmp'),file=path.join(dir,id+'.enc');
 await writeFile(tmp,core.storage.seal(record),{mode:0o600,flag:'w'});await rename(tmp,file);return {id,hash};
}
export async function verifyEditorAssets(core:any,assets:{id:string;hash:string}[]=[]){
 for(const a of assets){
  if(!/^[0-9a-f-]{36}$/.test(a.id))editorError('IMAGE_RECOVERY_ASSET_INVALID','Image recovery asset locator is invalid');
  try{const record=core.storage.unseal(await readFile(path.join(core.dir,'editor-assets',a.id+'.enc')));
   if(record.hash!==a.hash||record.digest!==createHash('sha256').update(Buffer.from(record.data,'base64')).digest('hex'))throw new Error();
  }catch{editorError('IMAGE_RECOVERY_ASSET_UNAVAILABLE','Encrypted image recovery asset is unavailable; no note write was performed');}
 }
}
