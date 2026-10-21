import {sanitizedError} from './diagnostics.js';

export function syncFailureCode(error:any){
 if(['KEYRING_REQUIRED','MANUAL_UNLOCK_REQUIRED','PROFILE_BUSY'].includes(error?.code))return error.code;
 if(['KEYRING_REQUIRED','MANUAL_UNLOCK_REQUIRED','PROFILE_BUSY'].includes(error?.message))return error.message;
 if(['invalid_token','invalid_grant','invalid_client'].includes(error?.code)||['No token found.','Unauthorized.','invalid_grant','invalid_client'].includes(error?.message))return 'AUTH_SESSION_REJECTED';
 return sanitizedError(error).code;
}

// Explicit diagnosis performs one sync, never retries it or changes note content.
// Injected adapters allow all failure paths to be exercised without real accounts.
export async function runSyncDiagnosis({unlock,open}:{unlock:()=>Promise<string>;open:(secret:string)=>Promise<any>}){
 const report:{reportVersion:number;stage:string;syncCompleted:boolean;success:boolean;failure?:string;coreFailure?:string;cleanupFailures:{stage:string;code:string}[]}={reportVersion:1,stage:'LOCAL_UNLOCK',syncCompleted:false,success:false,cleanupFailures:[]};
 let core:any,logger:any,original:any,hooked=false;
 try{
  let secret:string|undefined=await unlock();
  try{report.stage='OPEN_CORE';core=await open(secret);}finally{secret=undefined;}
  report.stage='OFFICIAL_SYNC';logger=core.db.syncer?.sync?.logger;
  if(logger){original=logger.error;logger.error=(error:unknown)=>{report.coreFailure=syncFailureCode(error);};hooked=true;}
  report.syncCompleted=await core.db.sync({type:'full'})===true;
  if(!report.syncCompleted)report.failure='OFFICIAL_SYNC_INCOMPLETE';
 }catch(error){report.failure=syncFailureCode(error);}
 finally{
  if(hooked)try{logger.error=original;}catch(error){report.cleanupFailures.push({stage:'RESTORE_LOGGER',code:syncFailureCode(error)});}
  if(core){
   try{await core.db.syncer?.sync?.autoSync?.stop();}catch(error){report.cleanupFailures.push({stage:'STOP_AUTO_SYNC',code:syncFailureCode(error)});}
   try{await core.close();}catch(error){report.cleanupFailures.push({stage:'CLOSE_CORE',code:syncFailureCode(error)});}
  }
 }
 report.success=report.syncCompleted&&!report.failure&&!report.cleanupFailures.length;
 return {report,exitCode:report.success?0:1};
}
