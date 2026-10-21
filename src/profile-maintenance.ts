import {backupProfile,verifyProfileBackup,restoreProfile} from './profile-backup.js';
const args=process.argv.slice(2);
const help='Usage: profile-maintenance.sh backup --profile /absolute/profile --to /new/backup\n       profile-maintenance.sh verify --backup /backup\n       profile-maintenance.sh restore --backup /backup --to /new/restore\nClose connections using the profile before backup. No keyring key is exported; no unlock, sign-in or synchronization occurs.\nRestore creates a new directory only. Verification checks bytes, not unlockability; the original keyring key or local passphrase is still required.';
if(args.length===1&&args[0]==='--help')console.log(help);
else{
 try{
  const [action,...options]=args,expected=action==='backup'?['--profile','--to']:action==='restore'?['--backup','--to']:action==='verify'?['--backup']:[];
  if(!expected.length||options.length!==expected.length*2||new Set(options.filter((_,i)=>i%2===0)).size!==expected.length||options.some((value,i)=>i%2===0&&!expected.includes(value)))throw Error('BACKUP_ARGUMENTS_INVALID');
  const values=Object.fromEntries(expected.map(name=>[name,options[options.indexOf(name)+1]]));
  const result=action==='backup'?await backupProfile(values['--profile'],values['--to']):action==='restore'?await restoreProfile(values['--backup'],values['--to']):await verifyProfileBackup(values['--backup']).then(v=>({state:'verified',fileCount:v.record.files.length,unlock:'not-verified',keyExported:false}));
  console.log(JSON.stringify(result));
 }catch(e:any){const code=/^(BACKUP|PROFILE)_[A-Z_]+$/.test(e?.code||e?.message)?e.code||e.message:'BACKUP_IO_FAILED';console.error(JSON.stringify({state:'failed',code,account:'not-opened',sync:'not-run'}));process.exitCode=1;}
}
