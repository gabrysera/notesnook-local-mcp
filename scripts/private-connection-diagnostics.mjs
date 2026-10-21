import {mkdir,stat,rename,appendFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const diagnosticsDir=fileURLToPath(new URL('../.local/secure-tunnel-diagnostics/',import.meta.url));
let tail=Promise.resolve();
export async function recordReadDiagnostic(row){const next=tail.then(()=>writeDiagnostic(row));tail=next.catch(()=>{});await tail;}
async function writeDiagnostic(row){
 try{await mkdir(diagnosticsDir,{recursive:true,mode:0o700});const file=diagnosticsDir+'events.jsonl';try{if((await stat(file)).size>1048576)await rename(file,diagnosticsDir+'events.previous.jsonl');}catch{}
 await appendFile(file,JSON.stringify(row)+'\n',{mode:0o600});}catch{}
}
