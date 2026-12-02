import {officialCorePin} from './official-core-identity.mjs';
import {toolCatalog} from './tool-catalog.mjs';
import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {desktopProfile} from './desktop-profile.js';
export const connectionMessages={
 runtime:'Plugin runtime files are missing or replaced. Reopen the plugin connection; do not reset the account.',
 keyring:'Local keyring could not unlock the existing profile. Unlock the system keyring; do not re-enter account credentials in chat.',
 scope:'Local account profile exists but notebook authorization needs local setup.',
 database:'Local database could not be opened. Check the request diagnostics; do not reset the account.',
 lock:'Profile lock ownership cannot be verified. Inspect it locally; do not remove an unknown lock or reset the account.',
 busy:'Desktop profile is in use; close its other local session first.',
 setup:'Desktop setup required; run the bundled local setup, never enter credentials in chat.'
};
export function connectionError(stage:string,e:any){
 if(['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND'].includes(e?.code))return connectionMessages.runtime;
 if(['PROFILE_LOCK_UNKNOWN','PROFILE_LOCK_UNAVAILABLE','PROFILE_LOCK_UNSUPPORTED'].includes(e?.code))return connectionMessages.lock;
 if(e?.code==='PROFILE_BUSY')return connectionMessages.busy;
 if(e?.message==='Profile is already open, or a stale process.lock needs local inspection.')return connectionMessages.busy;
 if(stage==='CHECK_LOCAL_PROFILE'&&e?.code==='ENOENT')return connectionMessages.setup;
 if(stage.includes('KEYRING'))return connectionMessages.keyring;
 if(stage==='CHECK_AUTHORIZATION')return connectionMessages.scope;
 return connectionMessages.database;
}
export async function connectionStatus(includeRuntimeInventory=false){
 const profile=desktopProfile(),mode=process.env.NOTESNOOK_RUNTIME_MODE||'package-direct';let version='source',latest:string|undefined;
 try{version=JSON.parse(await readFile(new URL('../../plugin.json',import.meta.url),'utf8')).version;}catch{}
 let profileExists=false,sourceAvailable=true;
 try{await access(path.join(profile,'salt'));profileExists=true;}catch{}
 if(process.env.NOTESNOOK_SOURCE_PLUGIN_ROOT)try{await access(path.join(process.env.NOTESNOOK_SOURCE_PLUGIN_ROOT,'plugin.json'));}catch{sourceAvailable=false;}
 if(process.env.NOTESNOOK_RUNTIME_ROOT)try{latest=JSON.parse(await readFile(path.join(process.env.NOTESNOOK_RUNTIME_ROOT,'current.json'),'utf8')).version;}catch{}
 let runtimeStorage:any={state:'unavailable',code:'RUNTIME_INVENTORY_UNAVAILABLE',automaticCleanup:false};
 try{
  const packaged=new URL('../../runtime-inventory.mjs',import.meta.url);let moduleUrl=packaged;
  try{await access(packaged);}catch{moduleUrl=new URL('../scripts/runtime-inventory.mjs',import.meta.url);}
  const {runtimeStorageHint,inventoryRuntimes}=await import(moduleUrl.href);
  const root=process.env.NOTESNOOK_RUNTIME_ROOT||path.join(path.dirname(profile),'runtimes');
  runtimeStorage=await runtimeStorageHint(root);
  if(includeRuntimeInventory){const runningId=path.basename(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'));runtimeStorage.inventory=await inventoryRuntimes(root,{runningId});}
 }catch{runtimeStorage={state:'unavailable',code:'RUNTIME_INVENTORY_UNAVAILABLE',automaticCleanup:false};}
 let buildIdentity:unknown=null;try{const build=JSON.parse(await readFile(new URL('../../BUILD.json',import.meta.url),'utf8'));buildIdentity={sourceDigest:build.sourceDigest??null,buildId:build.buildId??null};}catch{}
 return {buildIdentity,officialCore:officialCorePin,runtimeStorage,pluginVersion:version,toolCount:toolCatalog.length,runtimeMode:mode,sourcePackageAvailable:sourceAvailable,latestStartedVersion:latest||null,updateDetected:!sourceAvailable||!!(latest&&latest!==version),localProfileExists:profileExists,accountSession:'not-checked',scope:'not-checked',sync:'not-run',message:!sourceAvailable?'The original install cache was replaced. This persistent connection can continue using its snapshot; refresh host tools to use new features.':profileExists?'Local profile exists. This status check does not unlock the keyring or verify the account session.':'Run local setup to initialize this computer.'};
}
