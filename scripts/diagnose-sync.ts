import '../src/desktop-environment.js';
// Local-only, sanitized sync diagnosis. Never print error messages or token data.
for(const m of ['log','warn','error','debug','info'] as const)console[m]=()=>{};
const {runSyncDiagnosis}=await import('../src/sync-diagnosis.js');
let dir:string;
const {report,exitCode}=await runSyncDiagnosis({
 unlock:async()=>{
  const {desktopProfile}=await import('../src/desktop-profile.js');dir=desktopProfile();process.env.NOTESNOOK_PROFILE_DIR=dir;
  const {keyringSettings,keyringRequest}=await import('../src/keyring.js');
  const k=await keyringSettings(dir);if(!k?.enabled)throw new Error('KEYRING_REQUIRED');
  const r=await keyringRequest({action:'lookup',profile:k.profile});if(!r.secret)throw new Error('KEYRING_REQUIRED');return r.secret;
 },
 open:async secret=>{const {openCore}=await import('../src/core.js');return openCore(secret,dir);}
});
process.stdout.write(JSON.stringify(report)+'\n',()=>process.exit(exitCode));
