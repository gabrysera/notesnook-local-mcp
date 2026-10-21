// Stop at the real cross-journal window without adding production test hooks.
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
const [root,release]=process.argv.slice(2),originalRename=fs.promises.rename;
fs.promises.rename=async(from,to)=>{
 const result=await originalRename(from,to);
 if(path.basename(String(to))==='ACTIVATION.json'){
  const record=JSON.parse(await fs.promises.readFile(to,'utf8'));
  if(record.state==='prepared'){
   process.stdout.write(JSON.stringify({checkpoint:'activation-saved-before-upgrade-link',pid:process.pid,activationRecord:String(to)})+'\n');
   await new Promise(()=>{});
  }
 }
 return result;
};
syncBuiltinESMExports();
const {upgradeRelease}=await import('../../scripts/manage-upgrade.mjs');
const result=await upgradeRelease(release,{root,env:{PATH:'',NOTESNOOK_CODEX_BIN:path.join(root,'host-cli')},check:async()=>({ready:true}),run:async(_file,args)=>{
 if(args[0]==='plugin'&&args[1]==='marketplace')return {stdout:JSON.stringify({marketplaces:[{name:'notesnook-desktop-lab',root:path.join(root,'desktop-marketplace')}]})};
 throw Error('UNEXPECTED_HOST_MUTATION_BEFORE_CHECKPOINT');
}});
process.stdout.write(JSON.stringify(result)+'\n');
