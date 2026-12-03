// Trusted local scripts only. No MCP, network listener, or AI dependency.
// Import the production environment before loading the pinned official core.
import './desktop-environment.js';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {desktopProfile} from './desktop-profile.js';
import {keyringRequest,keyringSettings} from './keyring.js';
import {AuthorizationService,type AuthorizationConfig} from './authorization-service.js';
import {SyncService} from './sync-service.js';
import type {CoreSession,CoreDatabase,Atomic} from './core-contract.js';

export interface LocalAccess {
 readonly db:CoreDatabase;
 readonly scope:Readonly<AuthorizationConfig>;
 readonly atomic:Atomic;
 sync():Promise<void>;
 assertNotebook(id:string):void;
}
// Factored out for tests; always close the profile even when the script fails.
export async function withSession<T>(core:CoreSession,fn:(session:LocalAccess)=>Promise<T>):Promise<T>{
 try{
  const token=await core.db.tokenManager.getToken(false);
  if(!await core.db.user.getUser()||!await core.storage.getCryptoKey()||!token?.scope?.split(' ').includes('notesnook.sync'))throw Error('Notesnook sign-in required; run sh setup-local.sh locally.');
  const config=await new AuthorizationService(()=>core).config();
  const scope=Object.freeze({...config,notebookIds:Object.freeze([...config.notebookIds])}) as unknown as Readonly<AuthorizationConfig>;
  const allowed=new Set(config.notebookIds);
  const synchronizer=new SyncService(()=>core,()=>false);
  return await fn({db:core.db,scope,atomic:core.atomic,sync:()=>synchronizer.sync(),assertNotebook(id){if(!allowed.has(id))throw Error('Notebook outside saved local scope');}});
 }finally{await core.close();}
}
export async function withNotesnook<T>(fn:(session:LocalAccess)=>Promise<T>):Promise<T>{
 const dir=desktopProfile();
 // Fail closed: this entry point must never initialize a fresh profile or key.
 try{await access(path.join(dir,'salt'));await access(path.join(dir,'storage.enc'));}
 catch{throw Error('Local profile not available; run sh setup-local.sh yourself.');}
 const settings=await keyringSettings(dir);
 if(!settings?.enabled)throw Error('Local keyring not configured; run setup locally.');
 const {secret}=await keyringRequest({action:'lookup',profile:settings.profile});
 if(typeof secret!=='string'||secret.length<12)throw Error('Unlock the system keyring locally.');
 const {openCore}=await import('./core.js');
 return withSession(await openCore(secret,dir),fn);
}
