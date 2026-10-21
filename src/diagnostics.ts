import {EditorError} from './editor-error.js';
import {createHash} from 'node:crypto';
import {knownOperationError} from './operation-errors.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {mkdir,appendFile,stat,rename} from 'node:fs/promises';
import path from 'node:path';
type Context={requestId:string;tool:string;stage:string;started:number;failures:any[];seen:WeakSet<object>;timings:Record<string,{count:number;durationMs:number}>};
const context=new AsyncLocalStorage<Context>();
export function sanitizedError(e:any){
 const m=typeof e?.message==='string'?e.message:'';
 const raw=e?.code||e?.cause?.code;
 const code=knownOperationError(e)?.code||(e?.name==='ZodError'?'INVALID_OPERATION_INPUT':e?.name==='AbortError'?'REQUEST_ABORTED':e?.name==='TimeoutError'?'REQUEST_TIMEOUT':undefined)||(['ENOTFOUND','EAI_AGAIN','ECONNRESET','EPIPE','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ETIMEDOUT','ECONNREFUSED','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','EACCES','EPERM','ENOENT','ENOSPC','SQLITE_BUSY','SQLITE_CORRUPT','SQLITE_ERROR','MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND'].includes(raw)?raw:
 /already open|profile.*in use/i.test(m)?'PROFILE_BUSY':/expired|consumed|unavailable|outside|scope|authorization|locked|refus|cycle|changed|setup required/i.test(m)?'OPERATION_REFUSED':/sync|connect|network|fetch|timeout/i.test(m)?'SYNC_OR_CONNECTION_FAILED':'UNCLASSIFIED');
 const type=['Error','TypeError','RangeError','SyntaxError','AbortError'].includes(e?.name)?e.name:'Error';return {type,code};
}
export function recordFailure(e:any,stage?:string){const c=context.getStore();if(!c)return;if(e&&typeof e==='object'){if(c.seen.has(e))return;c.seen.add(e);}if(c.failures.length<20)c.failures.push({stage:stage||c.stage,...sanitizedError(e),...(e instanceof EditorError?{operationIndex:e.location.operationIndex,opType:e.location.opType,blockRef:e.location.blockId?createHash('sha256').update(e.location.blockId).digest('hex').slice(0,16):undefined}:{})});}
export function resolveStageFailures(stage:string){const c=context.getStore();if(c)for(const f of c.failures)if(f.stage===stage)f.recovered=true;}
export function retryStageFailures(stage:string){const c=context.getStore();if(c)for(const f of c.failures)if(f.stage===stage&&!f.recovered)f.retryScheduled=true;}
export function diagnosticSummary(){const c=context.getStore();return c?.failures.find(f=>!f.recovered&&!f.retryScheduled);}
export async function atStage<T>(stage:string,fn:()=>Promise<T>):Promise<T>{const c=context.getStore(),previous=c?.stage,started=performance.now();if(c)c.stage=stage;try{return await fn();}catch(e){recordFailure(e,stage);throw e;}finally{if(c&&/^[A-Z_]{1,64}$/.test(stage)&&(stage in c.timings||Object.keys(c.timings).length<40)){const timing=c.timings[stage]??={count:0,durationMs:0};timing.count++;timing.durationMs+=Math.max(0,Math.round(performance.now()-started));}if(c&&previous)c.stage=previous;}}
let logTail:Promise<any>=Promise.resolve();
async function writeLog(dir:string,event:any){
 const next=logTail.then(async()=>{
  const folder=path.join(dir,'diagnostics'),file=path.join(folder,'events.jsonl');await mkdir(folder,{recursive:true,mode:0o700});
  try{if((await stat(file)).size>1024*1024){for(let i=2;i>=0;i--){try{await rename(i?file+'.'+i:file,file+'.'+(i+1));}catch(e:any){if(e.code!=='ENOENT')throw e;}}}}catch(e:any){if(e.code!=='ENOENT')throw e;}
  await appendFile(file,JSON.stringify(event)+'\n',{mode:0o600});
 });logTail=next.catch(()=>{});try{await next;}catch{process.stderr.write('Notesnook diagnostic log unavailable.\n');}
}
export async function diagnosticRequest<T>(dir:string,tool:string,fn:()=>Promise<T>){
 const c:Context={requestId:randomUUID(),tool,stage:'REQUEST',started:Date.now(),failures:[],seen:new WeakSet(),timings:Object.create(null)};
 return context.run(c,async()=>{let ok=false;try{const result=await fn();ok=!(result as any)?.isError;return result;}catch(e){recordFailure(e);throw e;}finally{
  await writeLog(dir,{time:new Date().toISOString(),requestId:c.requestId,tool,stage:c.failures.find(f=>!f.recovered&&!f.retryScheduled)?.stage||c.stage,outcome:ok?(c.failures.length?'completed_with_errors':'completed'):'failed',durationMs:Date.now()-c.started,failures:c.failures,stageTimings:c.timings,timingMeaning:'inclusive durations; nested stages overlap'});
 }});
}
export function diagnosticId(){return context.getStore()?.requestId;}
