// Test-only fault injection around the actual maintenance CLI, never shipped.
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const [action,source,target,fault]=process.argv.slice(2);
if(!['backup','restore'].includes(action)||!['partial-copy','sync-failure'].includes(fault)||![source,target].every(p=>p&&path.isAbsolute(p)))throw Error('INVALID_FIXTURE_ARGUMENTS');
const output=path.join(target,...(action==='backup'?['data']:[]),'payload.bin');
const originalOpen=fs.promises.open;
(fs.promises as any).open=async(...args:any[])=>{
 const handle=await (originalOpen as any)(...args);
 if(path.resolve(String(args[0]))!==output)return handle;
 if(fault==='sync-failure')handle.sync=async()=>{throw Object.assign(new Error('isolated simulated ENOSPC'),{code:'ENOSPC'});};
 else{
  const write=handle.writeFile.bind(handle);let paused=false;
  (handle as any).writeFile=async(...values:any[])=>{
   const result=await (write as any)(...values);
   if(!paused){
    paused=true;process.stdout.write(JSON.stringify({checkpoint:'partial-copy',action,pid:process.pid,bytes:(await handle.stat()).size})+'\n');
    await new Promise<void>(()=>{});
   }
   return result;
  };
 }
 return handle;
};
syncBuiltinESMExports();
const cli=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE?path.join(process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,'runtime/src/profile-maintenance.ts'):path.resolve('src/profile-maintenance.ts');
process.argv=[process.execPath,cli,action,action==='backup'?'--profile':'--backup',source,'--to',target];
await import(pathToFileURL(cli).href);
