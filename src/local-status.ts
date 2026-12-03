import {withNotesnook} from './local-access.js';
// Never print usernames, account tokens, note bodies or keys.
try{
 const status=await withNotesnook(async ({scope})=>({connected:true,authorizedNotebooks:scope.notebookIds.length,allowUnfiled:scope.allowUnfiled===true,lastSetupSyncAt:scope.loginSyncPassedAt,liveSyncChecked:false}));
 console.log(JSON.stringify(status,null,2));
}catch{
 console.error('Local session unavailable. Check setup, keyring and profile lock yourself; do not share credentials.');
 process.exitCode=1;
}
