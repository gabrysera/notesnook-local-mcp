import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import * as sourceImage from '../src/image-storage.js';
import * as sourceDiag from '../src/diagnostics.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=async(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const {imageStorage}=bundle?await load('image-storage'):sourceImage;
const {diagnosticRequest}=bundle?await load('diagnostics'):sourceDiag;
const reset=()=>new TypeError('PRIVATE_URL TOKEN',{cause:Object.assign(new Error('private'),{code:'ECONNRESET'})});
test('connection reset refreshes signed URL, retries body GET without auth and records recovered phase only',async()=>{
 let calls=0;const dir=await mkdtemp(path.join(tmpdir(),'nn-image-retry-'));
 const storage=imageStorage({},(async(url:any,options:any)=>{
  calls++;if(calls%2){assert(options.headers.Authorization);return new Response('https://objects.example/private-signed-url');}
  assert(!options.headers);if(calls===2)throw reset();return new Response('complete cipher');
 }) as typeof fetch);
 await diagnosticRequest(dir,'notes_preview',()=>storage.downloadFile('hash',{url:'https://official.example/download',headers:{Authorization:'PRIVATE_TOKEN'}}).execute());
 assert.equal(calls,4);assert(await storage.exists('hash'));
 const text=await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8'),event=JSON.parse(text);assert.equal(event.failures[0].stage,'DOWNLOAD_IMAGE_BYTES');assert.equal(event.failures[0].code,'ECONNRESET');assert.equal(event.failures[0].recovered,true);assert(!/PRIVATE|private-signed|objects.example/.test(text));
});
test('reset during response stream discards partial body and succeeds only after a complete retry',async()=>{
 let signs=0,objects=0;const storage=imageStorage({},(async()=>{
  if(signs===objects){signs++;return new Response('https://objects.example/image');}
  objects++;if(objects===1)return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2]));c.error(reset());}}));return new Response(new Uint8Array([3,4,5]));
 }) as typeof fetch);
 assert.equal(await storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute(),true);assert.equal(signs,2);assert.equal(objects,2);assert(await storage.exists('h'));
});
test('exhausted resets stop after three attempts without caching a partial image; precise stage remains',async()=>{
 let calls=0;const dir=await mkdtemp(path.join(tmpdir(),'nn-image-exhausted-'));
 const storage=imageStorage({},(async()=>{calls++;throw reset();}) as typeof fetch);
 await assert.rejects(diagnosticRequest(dir,'notes_preview',()=>storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute()));assert.equal(calls,3);assert.equal(await storage.exists('h'),false);
 const row=JSON.parse(await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8'));assert.equal(row.stage,'GET_IMAGE_DOWNLOAD_URL');assert(row.failures.every((f:any)=>!f.recovered));
});
test('authentication/not-found, redirect URL, and oversize failures do not retry; transient HTTP does',async()=>{
 for(const status of [401,403,404,400]){
  let calls=0;const storage=imageStorage({},(async()=>{calls++;return new Response('private',{status});}) as typeof fetch);
  await assert.rejects(storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute(),(e:any)=>e.code.startsWith('IMAGE_HTTP_'));assert.equal(calls,1);
 }
 for(const response of [()=>new Response('http://127.0.0.1/private'),()=>new Response('x',{headers:{'content-length':'999999999'}})]){
  let calls=0;const storage=imageStorage({},(async()=>{calls++;return response();}) as typeof fetch);await assert.rejects(storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute());assert.equal(calls,1);
 }
 let calls=0;const storage=imageStorage({},(async()=>{calls++;return calls===1?new Response('x',{status:503}):calls===2?new Response('https://objects.example/get'):new Response('complete');}) as typeof fetch);
 await storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute();assert.equal(calls,3);
});
test('explicit cancellation stops retries',async()=>{
 let calls=0,transfer:any;const storage=imageStorage({},(async()=>{calls++;await transfer.cancel();throw reset();}) as typeof fetch);
 transfer=storage.downloadFile('h',{url:'https://official.example/get',headers:{}});await assert.rejects(transfer.execute());assert.equal(calls,1);assert.equal(await storage.exists('h'),false);
});

test('a terminal failure at a later phase is not hidden behind the earlier retried reset',async()=>{
 let calls=0;const dir=await mkdtemp(path.join(tmpdir(),'nn-image-phase-'));
 const storage=imageStorage({},(async()=>{calls++;if(calls===1)return new Response('https://objects.example/get');if(calls===2)throw reset();return new Response('denied',{status:403});}) as typeof fetch);
 await assert.rejects(diagnosticRequest(dir,'notes_preview',()=>storage.downloadFile('h',{url:'https://official.example/get',headers:{}}).execute()));
 const row=JSON.parse(await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8'));assert.equal(row.stage,'GET_IMAGE_DOWNLOAD_URL');assert.equal(row.failures[0].retryScheduled,true);assert.equal(row.failures.at(-1).code,'IMAGE_HTTP_AUTH_FAILED');assert.equal(calls,3);
});
