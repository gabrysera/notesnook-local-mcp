import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import {pathToFileURL} from 'node:url';
import {imageStorage} from '../src/image-storage.js';
import {atStage,diagnosticRequest,resolveStageFailures} from '../src/diagnostics.js';
import {makeMcp as sourceMakeMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const Bridge:typeof SourceBridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:SourceBridge;
const makeMcp:typeof sourceMakeMcp=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/mcp.ts')).href)).makeMcp:sourceMakeMcp;
test('stage diagnostics correlate failures without copying credentials, note data or arbitrary error fields',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-log-'));
 await assert.rejects(diagnosticRequest(dir,'notes_read',()=>atStage('READ_CONTENT',async()=>{throw Object.assign(new TypeError('PASSWORD PRIVATE NOTE https://secret.example'),{code:'PRIVATE_TOKEN'});})));
 const file=path.join(dir,'diagnostics/events.jsonl'),text=await readFile(file,'utf8'),row=JSON.parse(text);assert.equal(row.stage,'READ_CONTENT');assert.equal(row.failures[0].type,'TypeError');assert.equal(row.failures[0].code,'UNCLASSIFIED');assert(row.requestId);assert(!/PASSWORD|PRIVATE|secret.example/.test(text));assert.equal((await stat(file)).mode&0o777,0o600);
});
test('real official core creates escaped notes with tags; recovery refuses changes and trashes unchanged creations',async()=>{
 const core=await openCore('isolated capabilities passphrase',await mkdtemp(path.join(tmpdir(),'nn-create-'))),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'Allowed'});await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now(),allowNotebookManagement:true});
  await assert.rejects(b.createPreview({title:'Bad',text:'x',notebookIds:[]}));
  const p=await b.createPreview({title:'Created',text:'<script>x</script>\n第二行',notebookIds:[book],tags:['Test']});assert(!await core.db.notes.exists(p.noteId));
  const result=await b.createApply(p.planId,true);assert.equal(result.status,'saved-locally');const read=await b.read(result.id);assert('fingerprint' in result);assert('fingerprintScope' in result);assert.equal(result.fingerprint,read.fingerprint);assert.equal(result.fingerprintScope,'local-commit');assert(read.content.data.includes('&lt;script&gt;'));assert.equal(read.tags[0].title,'Test');assert.equal(read.books[0].id,book);
  await assert.rejects(b.createApply(p.planId,true));const undo=await b.createRecoveryPreview(p.planId);await b.createApply(undo.planId,true);await assert.rejects(b.read(result.id));
  const p2=await b.createPreview({title:'Changed',text:'Keep',notebookIds:[book]});await b.createApply(p2.planId,true);await core.db.notes.add({id:p2.noteId,title:'User update'});await assert.rejects(b.createRecoveryPreview(p2.planId),/changed/);
 }finally{await core.close();}
});
test('trash existing notebook subtree preserves notes and restores hierarchy, refuses unauthorized descendants',async()=>{
 const core=await openCore('isolated trash notebook passphrase',await mkdtemp(path.join(tmpdir(),'nn-trash-'))),b=new Bridge(core,true),db=core.db;
 try{
  const root=await db.notebooks.add({title:'Root'}),child=await db.notebooks.add({title:'Child'});await db.relations.add({id:root,type:'notebook'},{id:child,type:'notebook'});
  await core.storage.write('bridge-config',{testOnly:true,notebookIds:[root],loginSyncPassedAt:Date.now(),allowNotebookManagement:true});await assert.rejects(b.notebooksPreview([{action:'trash',id:root}]),/authorized/);
  await core.storage.write('bridge-config',{...await b.config(),notebookIds:[root,child]});const note=await db.notes.add({title:'Keep'});await db.notes.addToNotebook(child,note);
  const plan=await b.notebooksPreview([{action:'trash',id:root}]);assert.equal(plan.notebooks.length,2);assert.equal(plan.notes[0].id,note);
  const changed=await b.notebooksPreview([{action:'trash',id:root}]);await db.notebooks.add({id:child,title:'Updated child'});await assert.rejects(b.notebooksApply(changed.planId,true),/changed/);
  const current=await b.notebooksPreview([{action:'trash',id:root}]);plan.planId=current.planId;
  await b.notebooksApply(plan.planId,true);assert.equal((await b.notebooks()).length,0);assert.equal((await db.notes.note(note)).title,'Keep');
  const undo=await b.notebooksRecoveryPreview(plan.planId);await b.notebooksApply(undo.planId,true);assert.equal(await db.notebooks.parentId(child),root);assert.equal((await b.notebooks()).length,2);assert.equal((await b.read(note)).note.title,'Keep');
 }finally{await core.close();}
});
test('official stream image decryption, attachment scope and actual MCP image content',async()=>{
 const core=await openCore('isolated image test passphrase',await mkdtemp(path.join(tmpdir(),'nn-image-'))),b=new Bridge(core,true),db=core.db;
 try{
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2S8AAAAASUVORK5CYII=','base64');
  const crypto=core.storage.crypto,key=await crypto.exportKey('isolated image encryption key'),encrypted=await crypto.createEncryptionStream(key),chunkSize=32;
  const stream=new ReadableStream({start(c){for(let i=0;i<image.length;i+=chunkSize)c.enqueue({data:image.subarray(i,i+chunkSize),final:i+chunkSize>=image.length});c.close();}}).pipeThrough(encrypted.stream);
  const ciphertext=Buffer.from(await new Response(stream).arrayBuffer());let fetches=0;
  const store=imageStorage(crypto,(async(url:any,opts:any)=>{fetches++;if(fetches===1){assert(opts.headers.Authorization);return new Response('https://objects.example/image');}assert(!opts.headers);return new Response(ciphertext);}) as typeof fetch);
  await store.downloadFile('0709f2b8af2d3449',{url:'https://api.example/s3',headers:{Authorization:'dummy'}}).execute();assert.deepEqual(Buffer.from(await store.readEncrypted('0709f2b8af2d3449',key,{chunkSize,size:image.length,iv:encrypted.iv,outputType:'uint8array'})),image);
  const book=await db.notebooks.add({title:'Images'}),note=await db.notes.add({title:'Image note'});await db.notes.addToNotebook(book,note);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  const original=b.snapshot.bind(b);b.snapshot=async(id:string)=>({...await original(id),attachmentRefs:[{id:'attachment',hash:'0709f2b8af2d3449'}]});
  (db.attachments as any).attachment=async()=>({id:'attachment',hash:'0709f2b8af2d3449',mimeType:'image/png',size:image.length,chunkSize});(db.attachments as any).read=async()=>new Uint8Array(image);(db as any).fs=()=>({downloadFile:async()=>true});
  await assert.rejects(b.image(note,'unrelated'),/linked/);
  b.snapshot=async(id:string)=>({...await original(id),attachmentRefs:[],content:{type:'tiptap',data:'<p><img data-hash="0709f2b8af2d3449"></p>'}});
  const legacy=await b.image(note,'0709f2b8af2d3449');assert.equal(legacy.mcpImage,true);assert.equal((await b.read(note)).imageRefs[0].hash,'0709f2b8af2d3449');
  b.snapshot=async(id:string)=>({...await original(id),attachmentRefs:[],content:{type:'tiptap',data:'<p>0709f2b8af2d3449</p><img src="https://example.invalid/0709f2b8af2d3449">'}});
  await assert.rejects(b.image(note,'0709f2b8af2d3449'),/linked/);
  b.snapshot=async(id:string)=>({...await original(id),attachmentRefs:[{id:'attachment',hash:'0709f2b8af2d3449'}]});
  const server=makeMcp(b),client=new Client({name:'image-test',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
  try{const result=await client.callTool({name:'notes_image',arguments:{id:note,attachmentId:'attachment'}});assert.equal(result.isError,undefined);const block:any=(result.content as any)[0];assert.equal(block.type,'image');assert.equal(block.mimeType,'image/png');assert.deepEqual(Buffer.from(block.data,'base64'),image);}finally{await client.close();await server.close();}
  const denied=imageStorage(crypto,(async()=>new Response('http://127.0.0.1/private')) as typeof fetch);
  await assert.rejects(denied.downloadFile('x',{url:'https://api.example/s3',headers:{}}).execute(),/Invalid official attachment URL/);
  const oversized=imageStorage(crypto,(async()=>new Response('x',{headers:{'content-length':'999999999'}})) as typeof fetch);await assert.rejects(oversized.downloadFile('x',{url:'https://api.example/s3',headers:{}}).execute(),/size limit/);
  await store.clearFileStorage();assert.equal(await store.exists('0709f2b8af2d3449'),false);
 }finally{await core.close();}
});

test('recovered profile contention does not hide the actual image failure stage',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-stage-'));
 await assert.rejects(diagnosticRequest(dir,'notes_image',async()=>{
  try{await atStage('OPEN_DATABASE',async()=>{throw new Error('Profile is already open');});}catch{}
  resolveStageFailures('OPEN_DATABASE');await atStage('CHECK_IMAGE_REFERENCE',async()=>{throw new Error('Image not linked to authorized note');});
 }));
 const log=JSON.parse((await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8')).trim());assert.equal(log.stage,'CHECK_IMAGE_REFERENCE');assert.equal(log.failures[0].recovered,true);assert.equal(log.failures.length,2);
});
