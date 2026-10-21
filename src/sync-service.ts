import type {CoreSession} from './core-contract.js';
import {atStage,recordFailure} from './diagnostics.js';
// Providers follow lazy profile opening/closing; never retain a closed core.
export class SyncService {
 constructor(private readonly core:()=>CoreSession,private readonly offline:()=>boolean){}
 async sync(){
  if(this.offline())return;
  const core=this.core();
  if(!await core.db.user.getUser())throw new Error('Local login required');
  const logger=core.db.syncer?.sync?.logger,original=logger?.error;
  if(logger)logger.error=(e:unknown)=>recordFailure(e,'OFFICIAL_SYNC');
  let failed=false;
  try{await atStage('OFFICIAL_SYNC',async()=>{if(await core.db.sync({type:'full'})!==true)throw new Error('Sync did not complete');});}
  catch(error){failed=true;throw error;}
  finally{
   if(logger)logger.error=original;
   try{await atStage('STOP_AUTO_SYNC',async()=>{await core.db.syncer.sync.autoSync.stop();});}
   catch(error){if(!failed)throw error;}
  }
 }
}
