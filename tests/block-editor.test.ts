import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as sourceRich from '../src/richtext.js';
import * as sourceBlocks from '../src/block-editor.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import {openCore as sourceOpenCore} from '../src/core.js';
import {preflightRichText as sourcePreflight} from '../src/richtext-core.js';
import {makeMcp as sourceMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const load=async(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const {formatRichText,inspectBlocks,richTextSchema}=bundle?await load('richtext'):sourceRich;
const {editBlocks}=bundle?await load('block-editor'):sourceBlocks;
const Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const openCore:typeof sourceOpenCore=bundle?(await load('core')).openCore:sourceOpenCore;
const preflightRichText:typeof sourcePreflight=bundle?(await load('richtext-core')).preflightRichText:sourcePreflight;
const makeMcp:typeof sourceMcp=bundle?(await load('mcp')).makeMcp:sourceMcp;
const p=(id:string,text:string)=>`<p data-block-id="${id}">${text}</p>`;
const imageHash='0709f2b8af2d3449',img=`<img data-block-id="image" data-hash="${imageHash}" src="https://invalid.example/never-fetch"/>`;
const pos=(anchorBlockId:string|null,side='after')=>({anchorBlockId,side});
test('complete inventory covers nested structures, formulas, images and fingerprint-bound legacy locators without rewriting source',()=>{
 const html=p('a','A')+img+'<div class="math-block math-node">x_1</div><ul><li>'+p('li','item')+'</li></ul><table><tr><td>'+p('cell','x')+'</td></tr></table>'+p('a','duplicate')+'<p>legacy</p>';
 const rows=inspectBlocks(html);for(const kind of ['paragraph','image','formula','ul','li','table','tr','td'])assert(rows.some((r:any)=>r.kind===kind));
 assert(rows.every((r:any,i:number)=>r.order===i));assert.equal(rows.find((r:any)=>r.nativeBlockId==='cell').capabilities.replace,true);
 assert.equal(rows.find((r:any)=>r.kind==='formula').tex,'x_1');assert.equal(new Set(rows.map((r:any)=>r.blockId)).size,rows.length);
 const legacy=rows.at(-1).blockId;assert(legacy.startsWith('@source:'));assert(!editBlocks(html,[{action:'delete',blockId:legacy}]).body.endsWith('<p>legacy</p>'));
});
test('generic paragraph/heading/image insert replace move delete retain unrelated raw source and reject overlaps',()=>{
 const tail='<table data-block-id="table"><tr><td>unchanged</td></tr></table>',html=p('a','A')+p('b','B')+img+p('c','C')+tail;
 const out=editBlocks(html,[{action:'replace',blockId:'a',blocks:[{type:'heading',level:2,runs:[{text:'Summary',bold:true}]}]},{action:'delete',blockId:'b'},{action:'move',blockId:'image',position:pos('c')},{action:'insert',position:pos(null,'before'),blocks:[{type:'paragraph',runs:[{text:'Start <&'}]}]}]);
 assert(out.body.endsWith(tail));assert(out.body.includes('<strong>Summary</strong>'));assert(out.body.includes('Start &lt;&amp;'));assert(!out.body.includes('>B</p>'));assert(out.body.indexOf(img)>out.body.indexOf('>C</p>'));
 assert.throws(()=>editBlocks(html,[{action:'delete',blockId:'a'},{action:'replace',blockId:'a',blocks:[{type:'paragraph',runs:[]}]}]),(e:any)=>e.code==='BLOCK_OPERATION_CONFLICT'&&e.location.operationIndex===1);
 assert.throws(()=>editBlocks(html,[{action:'delete',blockId:'c'},{action:'move',blockId:'a',position:pos('c')}]),(e:any)=>e.code==='BLOCK_OPERATION_CONFLICT');
 assert.throws(()=>editBlocks(p('parent',img),[{action:'delete',blockId:'parent'},{action:'delete',blockId:'image'}]));
 assert.equal(editBlocks('<blockquote>'+p('nested','N')+'</blockquote>',[{action:'replace',blockId:'nested',blocks:[{type:'paragraph',runs:[{text:'Updated'}]}]}]).body.includes('Updated'),true);
});
test('image substitution keeps original position, supports inline text/native TeX and denies arbitrary HTML or foreign images',async()=>{
 const html=p('before','Before')+img+p('after','After');
 const text=editBlocks(html,[{action:'imageToText',blockId:'image',transcription:'x < y & z',as:'text'}]);assert(text.body.indexOf('x &lt; y &amp; z')>text.body.indexOf('Before'));assert.deepEqual(text.removedImageHashes,[imageHash]);assert.equal(text.summaries[0].originalImage.hash,imageHash);
 const formula=editBlocks(html,[{action:'imageToText',blockId:'image',transcription:'\\frac{a}{b}',as:'formula'}]);assert(formula.body.includes('class="math-block math-node"'));
 assert.throws(()=>editBlocks(html,[{action:'imageToText',blockId:'image',transcription:'\\frac{',as:'formula'}]),(e:any)=>e.code==='FORMULA_INVALID'&&e.location.operationIndex===0);
 assert.equal(await preflightRichText(html,formula.body,[{hash:imageHash}],[],true),formula.body);
 const inline=editBlocks(p('para','prefix '+img+' suffix'),[{action:'imageToText',blockId:'image',transcription:'x_1',as:'formula'}]);assert.match(inline.body,/prefix <span class="math-inline math-node" data-block-id="[a-f0-9]+">x_1<\/span> suffix/);
 assert.throws(()=>editBlocks(html,[{action:'insert',position:pos(null),blocks:[{type:'image',sourceBlockId:'foreign'}]}]),(e:any)=>e.code==='BLOCK_NOT_FOUND');
 assert.equal(richTextSchema.safeParse({expectedFingerprint:'a'.repeat(64),blockEdits:[{action:'replace',blockId:'before',blocks:[{type:'html',html:'<script/>'}]}]}).success,false);
});
test('formatted empty paragraphs can be removed; links, media, native formulas and meaningful content cannot',()=>{
 for(const inner of ['<span style="font-family: SimSun"></span>','<span><strong> </strong><em>&nbsp;</em></span>','<br/>','<u><s></s></u>'])assert.equal(formatRichText(p('empty',inner),[{blockId:'empty',removeEmpty:true}]).body,'');
 for(const inner of ['<a href="https://example.test"></a>','<span class="math-inline math-node"></span>','<span>。</span>',img,'<iframe></iframe>'])assert.throws(()=>formatRichText(p('keep',inner),[{blockId:'keep',removeEmpty:true}]));
});
test('cross-format ranges inherit only starting marks or explicitly plain, retain outside bytes and reject protected/ambiguous/break ranges',()=>{
 const html=p('a','<span style="font-family: SimSun"><b>甲乙</b></span><span style="font-family: Calibri;color: red">丙丁</span>戊');
 assert.equal(formatRichText(html,[{blockId:'a',textEdits:[{find:'乙丙',replace:'新'}]}]).body,p('a','<span style="font-family: SimSun"><b>甲新</b></span><span style="font-family: Calibri;color: red">丁</span>戊'));
 const plain=formatRichText(html,[{blockId:'a',textEdits:[{find:'乙丙',replace:'新',format:'plain'}]}]).body;assert(plain.includes('甲</b></span>新<span style="font-family: SimSun"><b>'));
 for(const inner of ['甲<a href="https://test">乙</a>丙','甲<a href="https://test"></a>乙','甲<span class="math-inline math-node">乙</span>丙','甲<br/>乙'])assert.throws(()=>formatRichText(p('a',inner),[{blockId:'a',textEdits:[{find:inner.includes('br')?'甲\n乙':inner.includes('></a>')?'甲乙':'甲乙丙',replace:'新'}]}]));
 assert.throws(()=>formatRichText(p('a','<b>甲</b>甲甲'),[{blockId:'a',textEdits:[{find:'甲甲',replace:'新'}]}]),(e:any)=>e.code==='BLOCK_TEXT_MATCH_COUNT');
});
async function fixture(fn:(core:any,b:any,id:string,book:string)=>Promise<void>){
 const core=await openCore('isolated structural edit passphrase',await mkdtemp(path.join(tmpdir(),'nn-blocks-'))),b=new Bridge(core,true);
 try{const book=await core.db.notebooks.add({title:'Isolated'});await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
 const id=await core.db.notes.add({title:'Original',content:{type:'tiptap',data:p('a','<span style="font-family: SimSun">甲乙</span><b>丙丁</b>')+p('empty','<span> </span>')+p('arrows','A→B→A→B')}});await core.db.notes.addToNotebook(book,id);await fn(core,b,id,book);
 }finally{await core.close();}
}
test('official core whole-note formatting and structural preview commits once and recovers exactly; conflicts and stale plans refuse',async()=>fixture(async(core,b,id)=>{
 const original=await b.read(id);
 const plan=await b.preview([{id,title:'Summary',richText:{expectedFingerprint:original.fingerprint,operations:[{blockId:'a',textEdits:[{find:'乙丙',replace:'新'}]},{blockId:'empty',removeEmpty:true}],blockEdits:[{action:'replace',blockId:'arrows',blocks:[{type:'paragraph',runs:[{text:'A→B'}]}]}]}}]);
 assert.equal((await b.read(id)).content.data,original.content.data);assert.equal((await b.apply(plan.planId,true)).results[0].status,'saved-locally');assert((await b.read(id)).content.data.includes('甲新'));assert(!(await b.read(id)).content.data.includes('data-block-id="empty"'));
 const undo=await b.recoveryPreview(plan.planId);assert.equal((await b.apply(undo.planId,true)).results[0].status,'saved-locally');assert.equal((await b.read(id)).content.data,original.content.data);
 const stale=await b.preview([{id,richText:{expectedFingerprint:(await b.read(id)).fingerprint,blockEdits:[{action:'delete',blockId:'arrows'}]}}]);await core.db.notes.add({id,title:'Remote change'});assert.equal((await b.apply(stale.planId,true)).results[0].status,'skipped-changed');
}));
test('official image body removal retains relation, excludes orphan cleanup, encrypts backup and restores after profile reopen',async()=>{
 let dir='',planId='',id='',original='',pass='isolated retained attachment passphrase';
 let core=await openCore(pass,await mkdtemp(path.join(tmpdir(),'nn-retained-'))),b=new Bridge(core,true);dir=core.dir;
 try{
  // Actual SQL metadata/relations; image transfer is separately covered by authenticated crypto protocol tests.
  const attachmentId=core.newNotebookId();await (core.db.attachments.collection as any).upsert({id:attachmentId,type:'attachment',hash:imageHash,mimeType:'image/png',size:8,chunkSize:8,iv:'iv',salt:'salt',key:JSON.stringify({data:'encrypted-test-key',iv:'iv',format:'base64'}),alg:'xchacha20poly1305',hashType:'sha256',dateCreated:Date.now()});
  const book=await core.db.notebooks.add({title:'Images'});id=await core.db.notes.add({title:'Image test',content:{type:'tiptap',data:p('a','Before')+img+p('z','After')}});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
  original=(await b.read(id)).content.data;const bytes=Buffer.from('isolated image bytes');b.image=async()=>({mcpImage:true,mimeType:'image/png',data:bytes.toString('base64')});
  const plan=await b.preview([{id,richText:{expectedFingerprint:(await b.read(id)).fingerprint,blockEdits:[{action:'imageToText',blockId:'image',transcription:'x squared',as:'text'}]}}]);planId=plan.planId;
  const record=await core.storage.read('plan:'+planId),asset=record.items[0].change.editorPolicy.assets[0],file=path.join(dir,'editor-assets',asset.id+'.enc');assert(!(await readFile(file)).includes(bytes));assert.equal((await stat(file)).mode&0o777,0o600);
  assert.equal((await b.apply(planId,true)).results[0].status,'saved-locally');assert.equal((await b.read(id)).attachmentRefs[0].hash,imageHash);assert.equal((await core.db.attachments.orphaned.items()).length,0);await core.db.attachments.removeOrphaned();assert(await core.db.attachments.attachment(imageHash));
  await core.close();core=await openCore(pass,dir);b=new Bridge(core,true);
  const undo=await b.recoveryPreview(planId);assert.equal((await b.apply(undo.planId,true)).results[0].status,'saved-locally');assert.equal((await b.read(id)).content.data,original);
  // A missing/corrupt encrypted recovery asset prevents note writes, rather than producing an unrecoverable edit.
  const next=await b.preview([{id,richText:{expectedFingerprint:(await b.read(id)).fingerprint,blockEdits:[{action:'move',blockId:'image',position:pos('a','before')} ]}}]);
  const n=await core.storage.read('plan:'+next.planId);n.items[0].change.editorPolicy.assets=[asset];await core.storage.write('plan:'+next.planId,n);await writeFile(file,'corrupt');assert.equal((await b.apply(next.planId,true)).results[0].status,'skipped-unavailable');assert.equal((await b.read(id)).content.data,original);
 }finally{await core.close();}
});
test('MCP exposes structural schema and precise errors; logs never include replacement text or raw block IDs',async()=>fixture(async(core,b,id)=>{
 const server=makeMcp(b),client=new Client({name:'editor-test',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
 try{const tools=await client.listTools();assert(JSON.stringify(tools.tools.find(t=>t.name==='notes_preview')!.inputSchema).includes('imageToText'));
 const result=await client.callTool({name:'notes_preview',arguments:{changes:[{id,richText:{expectedFingerprint:(await b.read(id)).fingerprint,blockEdits:[{action:'delete',blockId:'PRIVATE-BLOCK-LOCATOR'}]}}]}});assert.equal(result.isError,true);const resultText=JSON.stringify(result);assert(resultText.includes('BLOCK_NOT_FOUND'));assert(resultText.includes('operationIndex'));assert(resultText.includes('PRIVATE-BLOCK-LOCATOR'));
 const logs=await readFile(path.join(core.dir,'diagnostics/events.jsonl'),'utf8');assert(!logs.includes('PRIVATE-BLOCK-LOCATOR'));assert(logs.includes('BLOCK_NOT_FOUND'));
 }finally{await client.close();await server.close();}
}));

test('structural write failure rolls back body, title and receipt; no half-finished note remains',async()=>fixture(async(core,b,id)=>{
 const before=await b.read(id),plan=await b.preview([{id,title:'Must rollback',richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'delete',blockId:'arrows'},{action:'insert',position:pos('a'),blocks:[{type:'paragraph',runs:[{text:'Inserted'}]}]}]}}]);
 const original=core.db.notes.add.bind(core.db.notes);core.db.notes.add=async(input:any)=>{await original(input);throw new Error('Injected post-content failure');};
 assert.equal((await b.apply(plan.planId,true)).results[0].status,'rolled-back');core.db.notes.add=original;
 const after=await b.read(id);assert.equal(after.content.data,before.content.data);assert.equal(after.note.title,before.note.title);assert.equal((await b.operationStatus(plan.planId)).localCommittedUnits.length,0);
}));

test('limits, hidden ancestors, semantic empty spans, legacy image copying and insertion ordering are deterministic',()=>{
 assert.throws(()=>inspectBlocks('<span>'.repeat(101)+'x'+'</span>'.repeat(101)),(e:any)=>e.code==='DOCUMENT_COMPLEXITY_LIMIT');
 for(const inner of ['<span data-type="mention"></span>','<span style="background-image:url(test)"></span>'])assert.throws(()=>formatRichText(p('keep',inner),[{blockId:'keep',removeEmpty:true}]));
 assert.equal(inspectBlocks('<div data-hidden="true">'+p('x','secret')+'</div>').find((r:any)=>r.blockId==='x').restrictionCode,'BLOCK_HIDDEN');
 const legacy=`<img data-hash="${imageHash}"/>`,rows=inspectBlocks(legacy),copied=editBlocks(legacy,[{action:'insert',position:pos(null),blocks:[{type:'image',sourceBlockId:rows[0].blockId}]}]).body;
 assert.equal(inspectBlocks(copied).filter((r:any)=>r.kind==='image').length,2);assert(!copied.includes('/ data-block-id'));
 const out=editBlocks(p('a','A'),[{action:'insert',position:pos('a'),blocks:[{type:'paragraph',runs:[{text:'First'}]}]},{action:'insert',position:pos('a'),blocks:[{type:'paragraph',runs:[{text:'Second'}]}]}]).body;assert(out.indexOf('First')<out.indexOf('Second'));
});
