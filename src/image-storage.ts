import type {DataFormat} from '../vendor/notesnook/packages/core/node_modules/@notesnook/crypto/dist/index.js';
import type {Output} from '../vendor/notesnook/packages/core/dist/types/interfaces.js';
import {setTimeout as delay} from 'node:timers/promises';
import {atStage,resolveStageFailures,retryStageFailures} from './diagnostics.js';
import {EditorError} from './editor-error.js';
// Official attachment protocol, encrypted bytes kept only for this core session.
export const MAX_IMAGE_BYTES=8*1024*1024;
async function bounded(response:Response,max:number){
 if(!response.ok){await response.body?.cancel().catch(()=>{});throw new EditorError([408,429,500,502,503,504].includes(response.status)?'IMAGE_HTTP_RETRYABLE':response.status===401||response.status===403?'IMAGE_HTTP_AUTH_FAILED':response.status===404?'IMAGE_HTTP_NOT_FOUND':'IMAGE_HTTP_FAILED','Official image download returned an unsuccessful HTTP status');}
 if(!response.body)throw new Error('Image download unavailable');
 if(Number(response.headers.get('content-length'))>max)throw new Error('Image exceeds size limit');
 const reader=response.body.getReader(),chunks:Buffer[]=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max)throw new Error('Image exceeds size limit');chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(chunks);
}
export function imageStorage(crypto:any,fetcher:typeof fetch=fetch){
 const cache=new Map<string,Buffer>();
 return {
  exists:async(name:string)=>cache.has(name),bulkExists:async(names:string[])=>names.filter(n=>cache.has(n)),
  downloadFile:(name:string,options:any)=>{
   const controller=new AbortController();return {cancel:async()=>controller.abort(),execute:async()=>{
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
    const endpoint=new URL(options.url);if(endpoint.protocol!=='https:')throw new Error('Official image endpoint must use HTTPS');
    // One shared deadline, at most three GET attempts. No write or sync retries.
    for(let attempt=0;;attempt++){
     try{
      const signed=await atStage('GET_IMAGE_DOWNLOAD_URL',async()=> (await bounded(await fetcher(endpoint,{headers:options.headers,signal,redirect:'error'}),16384)).toString().trim());
      resolveStageFailures('GET_IMAGE_DOWNLOAD_URL');
      const data=await atStage('DOWNLOAD_IMAGE_BYTES',async()=>{
       const url=new URL(signed);if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid official attachment URL');
       // Never forward the Notesnook access token to signed object storage.
       return bounded(await fetcher(url,{signal,redirect:'error'}),MAX_IMAGE_BYTES+1024*1024);
      });
      resolveStageFailures('DOWNLOAD_IMAGE_BYTES');
      cache.set(name,data);return true;
     }catch(e:any){
      const code=e?.code||e?.cause?.code;
      const transient=['ECONNRESET','EPIPE','ETIMEDOUT','EAI_AGAIN','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(code)||e instanceof EditorError&&e.code==='IMAGE_HTTP_RETRYABLE';
      if(!transient||attempt>=2||signal.aborted)throw e;
      // Refresh the signed URL on every attempt and discard any partial body.
      retryStageFailures('GET_IMAGE_DOWNLOAD_URL');retryStageFailures('DOWNLOAD_IMAGE_BYTES');
      await delay(attempt===0?250:750,undefined,{signal});
     }
    }
   }};
  },
  readEncrypted:async<T extends DataFormat>(name:string,key:any,metadata:{chunkSize:number;size:number;iv:string;outputType:T}):Promise<Output<T>|undefined>=>{
   const data=cache.get(name);if(!data)return;
   if(!Number.isInteger(metadata.chunkSize)||metadata.chunkSize<=0||metadata.chunkSize>MAX_IMAGE_BYTES||metadata.size>MAX_IMAGE_BYTES)throw new Error('Image exceeds size limit');
   const chunkSize=metadata.chunkSize+17;
   const stream=new ReadableStream<Uint8Array>({start(c){for(let i=0;i<data.length;i+=chunkSize)c.enqueue(data.subarray(i,i+chunkSize));c.close();}});
   const decrypted=stream.pipeThrough(await crypto.createDecryptionStream(key,metadata.iv));
   const out=await bounded(new Response(decrypted),MAX_IMAGE_BYTES);
   if(out.length!==metadata.size)throw new Error('Image size mismatch');
   return (metadata.outputType==='base64'?out.toString('base64'):metadata.outputType==='text'?out.toString():new Uint8Array(out)) as Output<T>;
  },
  clearFileStorage:async()=>{for(const b of cache.values())b.fill(0);cache.clear();}
 };
}
