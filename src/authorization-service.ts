import type {CoreSession} from './core-contract.js';
export interface AuthorizationConfig {testOnly:true;notebookIds:string[];loginSyncPassedAt:number;allowUnfiled?:boolean;allowNotebookManagement?:boolean;[key:string]:unknown;}
export class AuthorizationService {
 constructor(private readonly core:()=>CoreSession){}
 async config():Promise<AuthorizationConfig>{
  const config=await this.core().storage.read('bridge-config');
  if(config?.testOnly!==true||!Array.isArray(config.notebookIds)||config.notebookIds.some((id:unknown)=>typeof id!=='string')||(!config.notebookIds.length&&config.allowUnfiled!==true)||!config.loginSyncPassedAt)throw new Error('Run local test-account login first');
  return config;
 }
 static assertNoteScope(config:AuthorizationConfig,books:readonly {id:string}[]){
  if(!(books.some(n=>config.notebookIds.includes(n.id))||(config.allowUnfiled===true&&books.length===0)))throw new Error('Note outside test notebook scope');
 }
}
