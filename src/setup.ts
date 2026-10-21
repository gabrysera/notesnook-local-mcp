import './desktop-environment.js';
// Credentials and official-core diagnostic output stay out of chat and logs.
for (const method of ['log','info','warn','debug','error'] as const) console[method]=()=>{};
const { desktopProfile } = await import('./desktop-profile.js');
process.env.NOTESNOOK_PROFILE_DIR=desktopProfile();
const { DATA,openCore }=await import('./core.js');
const { keyringSettings,keyringRequest,rememberProfile }=await import('./keyring.js');
const { access,mkdir,rmdir }=await import('node:fs/promises');
const { randomBytes }=await import('node:crypto');
const { setTimeout:wait }=await import('node:timers/promises');
const path=await import('node:path');
const { SetupService }=await import('./setup-service.js');
const { startSetupServer }=await import('./setup-server.js');
async function exists(file:string){try{await access(file);return true;}catch(e:any){if(e.code==='ENOENT')return false;throw e;}}
const service=new SetupService(async(create)=>{
 const hasSalt=await exists(path.join(DATA,'salt'));
 if(!hasSalt&&!create)return undefined;
 let initializing=false;
 try {
  if(!hasSalt){
   await mkdir(DATA,{recursive:true,mode:0o700});
   try{await mkdir(path.join(DATA,'initialize.lock'),{mode:0o700});initializing=true;}catch{throw new Error('PROFILE_BUSY');}
  }
  let settings=await keyringSettings(DATA);
  if(!settings?.enabled){
   if(hasSalt||settings)throw new Error('MANUAL_UNLOCK_REQUIRED');
   try{await rememberProfile(DATA,randomBytes(32).toString('base64url'));settings=await keyringSettings(DATA);}catch{throw new Error('KEYRING_REQUIRED');}
  }
  let secret:string;
  try{secret=(await keyringRequest({action:'lookup',profile:settings!.profile})).secret;if(!secret)throw new Error();}catch{throw new Error('KEYRING_REQUIRED');}
  for(let n=0;;n++){
   try{return await openCore(secret,DATA);}catch(e:any){
    if(e.code!=='PROFILE_BUSY')throw e;
    if(n>=20)throw new Error('PROFILE_BUSY');await wait(250);
   }
  }
 } finally{if(initializing)await rmdir(path.join(DATA,'initialize.lock'));}
});
const local=await startSetupServer(service);
// This address contains a one-time local page access token, never an account key.
process.stderr.write('Local setup is running. Enter credentials only in the local browser. It closes after 15 minutes of inactivity.\n');
const { spawn }=await import('node:child_process');
const opener=spawn('xdg-open',[local.url],{stdio:'ignore'});
opener.on('error',()=>process.stderr.write('Could not open the browser automatically. Local setup URL: '+local.url+'\nDo not share this URL in chat.\n'));
opener.on('exit',code=>{if(code)process.stderr.write('Open in a local browser: '+local.url+'\nDo not share this URL in chat.\n');});
local.server.once('close',()=>process.exit(0));
process.once('SIGINT',()=>void local.close());process.once('SIGTERM',()=>void local.close());
