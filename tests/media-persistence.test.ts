import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {NoteReader as SourceReader} from '../src/note-reader.js';
import {openCore as sourceCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=(n:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',n+'.ts')).href);
const Reader:typeof SourceReader=bundle?(await load('note-reader')).NoteReader:SourceReader;
const openCore:typeof sourceCore=bundle?(await load('core')).openCore:sourceCore,Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2S8AAAAASUVORK5CYII=','base64'),hash='0709f2b8af2d3449';
function readerFixture(metadata:any={},bytes:any=png){
 let downloads=0,reads=0;
 const bridge:any={sync:async()=>{},snapshot:async()=>({attachmentRefs:[{id:'attachment',hash}]}),core:{db:{attachments:{attachment:async()=>({id:'attachment',hash,size:png.length,chunkSize:32,mimeType:'image/png',...metadata}),read:async()=>{reads++;return bytes;}},fs:()=>({downloadFile:async()=>{downloads++;return true;}})}}};
 return {reader:new Reader(bridge,()=>''),get downloads(){return downloads;},get reads(){return reads;}};
}
test('image metadata must match the authorized hash and contain bounded integer sizes before download',async()=>{
 for(const metadata of [{hash:'another-image'},...[0,-1,NaN,Infinity,undefined,8*1024**2+1].map(size=>({size})),...[0,-1,1.5,undefined,8*1024**2+1].map(chunkSize=>({chunkSize})),{mimeType:'image/svg+xml'}]){
  const f=readerFixture(metadata);await assert.rejects(f.reader.image('note','attachment'));assert.equal(f.downloads,0);assert.equal(f.reads,0);
 }
});
test('decrypted bytes must match declared size and signature and cannot bypass the image limit',async()=>{
 for(const bytes of [png.subarray(0,png.length-1),Buffer.alloc(8*1024**2+1),png.toString('base64'),Buffer.alloc(png.length)]){
  const f=readerFixture({},bytes);await assert.rejects(f.reader.image('note','attachment'));assert.equal(f.downloads,1);assert.equal(f.reads,1);
 }
 const valid=await readerFixture().reader.image('note','attachment');assert.equal(valid.mimeType,'image/png');assert.deepEqual(Buffer.from(valid.data,'base64'),png);
});
const p=(id:string,text:string)=>`<p data-block-id="${id}">${text}</p>`;
const body=p('lead','原文 <strong>保留格式</strong> <span class="math-inline math-node" data-block-id="inline">a_1</span>')+
 '<div class="math-block math-node" data-block-id="formula">x^2</div>'+
 '<table data-block-id="table"><tbody><tr><th data-block-id="cell" rowspan="2" style="background-color: pink">'+p('cell-p','合并单元格')+'</th><td>'+p('untouched','未改的表格文字')+'</td></tr><tr><td>'+p('tail-cell','尾格')+'</td></tr></tbody></table>'+
 '<ul data-block-id="list"><li data-block-id="item">'+p('item-p','列表原文')+'<ul data-block-id="nested"><li>'+p('nested-p','保留嵌套列表')+'</li></ul></li></ul>'+
 `<img data-block-id="image" data-hash="${hash}"/>`+p('end','结尾保持不变');
async function fixture(t:any){
 const dir=await mkdtemp(path.join(tmpdir(),'nn-media-persistence-')),pass='isolated media persistence passphrase';let core=await openCore(pass,dir),bridge=new Bridge(core,true);
 t.after(async()=>{await core.close();await rm(dir,{recursive:true,force:true});});
 const bind=()=>{(core.db.attachments as any).read=async()=>new Uint8Array(png);(core.db as any).fs=()=>({downloadFile:async()=>true});};
 bind();await (core.db.attachments.collection as any).upsert({id:core.newNotebookId(),type:'attachment',hash,mimeType:'image/png',size:png.length,chunkSize:32,iv:'fixture-iv',salt:'fixture-salt',key:JSON.stringify({data:'isolated-encrypted-key',iv:'fixture',format:'base64'}),alg:'xchacha20poly1305',hashType:'sha256',dateCreated:Date.now()});
 const book=await core.db.notebooks.add({title:'隔离媒体样本'}),id=await core.db.notes.add({title:'混合图片公式表格',content:{type:'tiptap',data:body}});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
 return {dir,id,get core(){return core;},get b(){return bridge;},reopen:async()=>{await core.close();core=await openCore(pass,dir);bridge=new Bridge(core,true);bind();}};
}
test('mixed image, formula, merged table and nested-list edits persist and recover exactly across repeated core reopen',async t=>{
 const f=await fixture(t),before=await f.b.read(f.id,true);
 const inventory=before.blockInventory;assert(inventory&&'blocks' in inventory);assert(inventory.blocks.some((b:any)=>b.kind==='image'));assert.deepEqual(Buffer.from((await f.b.image(f.id,hash)).data,'base64'),png);
 const plan=await f.b.preview([{id:f.id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'formulaUpdate',blockId:'formula',tex:'\\frac{x^2}{y}'},{action:'tableCellUpdate',blockId:'cell',runs:[{text:'新单元格',bold:true}]},{action:'listItemUpdate',blockId:'item',runs:[{text:'新列表'}]},{action:'imageToText',blockId:'image',transcription:'\\sqrt{x}',as:'formula'}]}}]);
 assert.equal((await f.b.read(f.id)).content.data,before.content.data);await f.reopen();
 const applied=await f.b.apply(plan.planId,true);assert.equal(applied.results[0].status,'saved-locally');await f.reopen();
 const after=await f.b.read(f.id);assert(after.content.data.includes('\\sqrt{x}'));assert(after.content.data.includes('\\frac{x^2}{y}'));assert(after.content.data.includes('rowspan="2"'));assert(after.content.data.includes('保留嵌套列表'));assert(after.content.data.includes('未改的表格文字'));assert(after.attachmentRefs.some((a:any)=>a.hash===hash));assert.equal((await f.core.db.attachments.orphaned.items()).length,0);
 await assert.rejects(f.b.apply(plan.planId,true),/consumed/);
 const recovery=await f.b.recoveryPreview(plan.planId);await f.reopen();assert.equal((await f.b.apply(recovery.planId,true)).results[0].status,'saved-locally');await f.reopen();
 const restored=await f.b.read(f.id);assert.equal(restored.content.data,before.content.data);assert.deepEqual(restored.attachmentRefs,before.attachmentRefs);assert.deepEqual(Buffer.from((await f.b.image(f.id,hash)).data,'base64'),png);
});
test('corrupt media recovery ciphertext after reopen blocks writes to a mixed-content note',async t=>{
 const f=await fixture(t),before=await f.b.read(f.id);
 const plan=await f.b.preview([{id:f.id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'imageToText',blockId:'image',transcription:'图片原文',as:'text'},{action:'formulaUpdate',blockId:'formula',tex:'x^3'}]}}]);
 const record=await f.core.storage.read('plan:'+plan.planId),asset=record.items[0].change.editorPolicy.assets[0],file=path.join(f.dir,'editor-assets',asset.id+'.enc');assert(!(await readFile(file)).includes(png));
 await f.reopen();const {writeFile}=await import('node:fs/promises');await writeFile(file,'isolated corrupt ciphertext');
 const result=await f.b.apply(plan.planId,true);assert.equal(result.results[0].status,'skipped-unavailable');assert.equal((await f.b.read(f.id)).content.data,before.content.data);
});
