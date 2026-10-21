import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,utimes,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCore as sourceCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import * as sourceBlocks from '../src/block-editor.js';
import * as sourceStructured from '../src/structured-content.js';
import * as sourceRich from '../src/richtext.js';
import * as sourceAssets from '../src/editor-assets.js';
import {makeMcp as sourceMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=async(name:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',name+'.ts')).href);
const openCore:typeof sourceCore=bundle?(await load('core')).openCore:sourceCore;
const Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const {inspectBlocks}=bundle?await load('richtext'):sourceRich;
const {editBlocks}=bundle?await load('block-editor'):sourceBlocks;
const {renderDocument}=bundle?await load('structured-content'):sourceStructured;
const {backupEditorImage,cachedEditorImage,pruneUnreferencedEditorAssets,verifyEditorAssets}=bundle?await load('editor-assets'):sourceAssets;
const makeMcp:typeof sourceMcp=bundle?(await load('mcp')).makeMcp:sourceMcp;
const p=(id:string,text:string)=>`<p data-block-id="${id}">${text}</p>`;
const runs=(text:string)=>[{text}];
const complex=p('start','Start')+'<ul data-block-id="list"><li data-block-id="one">'+p('one-p','<strong>First</strong>')+'<ul data-block-id="sub"><li data-block-id="sub-one">'+p('sub-p','Nested')+'</li></ul></li><li data-block-id="two">'+p('two-p','Second')+'</li><li data-block-id="three">'+p('three-p','Third')+'</li></ul>'+
 '<ol data-block-id="destination" start="4"><li data-block-id="dest-one">'+p('dest-p','Destination')+'</li></ol>'+
 '<table data-block-id="table" style="border-color: red"><tbody><tr data-block-id="r0"><th data-block-id="cell" rowspan="2" style="background-color: pink">'+p('cell-p','Cell')+'</th><td data-block-id="other">'+p('other-p','Untouched')+'</td></tr><tr><td>'+p('tail-cell','Tail')+'</td></tr></tbody></table>'+
 '<div class="math-block math-node" data-block-id="formula">x_1</div>'+p('links','<a data-block-id="link" href="https://old.example?q=1&amp;x=2"><em>Old text</em></a> suffix');
async function fixture(fn:(core:any,b:any,id:string,book:string)=>Promise<void>){
 const core=await openCore('isolated phase two passphrase',await mkdtemp(path.join(tmpdir(),'nn-phase2-'))),b=new Bridge(core,true);
 try{const book=await core.db.notebooks.add({title:'Allowed'});await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});const id=await core.db.notes.add({title:'Original',content:{type:'tiptap',data:complex}});await core.db.notes.addToNotebook(book,id);await fn(core,b,id,book);}finally{await core.close();}
}
test('controlled rendering supports headings, styled links, inline/block native TeX, lists and merged-cell tables; no arbitrary HTML or unsafe URL',()=>{
 const html=renderDocument({blocks:[{type:'heading',level:2,runs:[{text:'Title',bold:true}]},{type:'paragraph',runs:[{text:'Link <&',link:{href:'https://example.test/?x=1&y=2'}},{tex:'x^2'}]},{type:'formula',tex:'\\frac{a}{b}'},{type:'bulletList',items:[{runs:runs('One')}]},{type:'orderedList',start:3,items:[{runs:runs('Three')}]},{type:'table',rows:[{cells:[{runs:runs('Header'),header:true,rowspan:2},{runs:runs('A')}]},{cells:[{runs:runs('B')}]}]}]});
 const fullySpanned=renderDocument({blocks:[{type:'table',rows:[{cells:[{runs:runs('Merged'),rowspan:2}]},{cells:[]}]}]});assert(fullySpanned.includes('rowspan="2"'));
 assert(html.includes('<h2'));assert(html.includes('Link &lt;&amp;'));assert(html.includes('math-inline math-node'));assert(html.includes('math-block math-node'));assert(html.includes('start="3"'));assert(html.includes('rowspan="2"'));
 for(const href of ['javascript:alert(1)','data:text/html,hello','file:///etc/passwd','https://user:password@example.test','https://example.test/\nsecret'])assert.throws(()=>renderDocument({blocks:[{type:'paragraph',runs:[{text:'x',link:{href}}]}]}),(e:any)=>e.code==='LINK_URL_UNSUPPORTED');
 assert(renderDocument({blocks:[{type:'paragraph',runs:[{text:'canonical',link:{href:'NN://NOTE/ABCDEF0123456789ABCDEF01'}}]}]}).includes('nn://note/abcdef0123456789abcdef01'));
 assert.throws(()=>renderDocument({blocks:[{type:'image',sourceBlockId:'other-note-image'}]}),(e:any)=>e.code==='NEW_IMAGE_UNSUPPORTED');
 assert.throws(()=>renderDocument({blocks:[{type:'table',rows:[{cells:[{runs:runs('A'),rowspan:2}]}]}]}),(e:any)=>e.code==='TABLE_GRID_UNSUPPORTED');
});
test('precise formula/link/list/cell edits preserve other raw cells, styles, nested lists and untouched marks',()=>{
 const result=editBlocks(complex,[{action:'formulaUpdate',blockId:'formula',tex:'\\frac{a_1}{b^2}'},{action:'linkUpdate',blockId:'link',href:'https://new.example/path'},{action:'listItemUpdate',blockId:'one',runs:[{text:'Revised first',italic:true}]},{action:'listItemDelete',blockId:'two'},{action:'listItemInsert',blockId:'list',index:3,runs:runs('Fourth')},{action:'listItemMove',blockId:'three',listId:'destination',index:1},{action:'tableCellUpdate',blockId:'cell',runs:[{text:'Updated',bold:true}]}]);
 assert(result.body.includes('rowspan="2" style="background-color: pink"'));assert(result.body.includes(p('other-p','Untouched')));assert(result.body.includes(p('sub-p','Nested')));assert(result.body.includes('<em>Old text</em>'));assert(result.body.includes('https://new.example/path'));assert(!result.body.includes('>Second</p>'));assert(result.body.indexOf('>Third</p>')>result.body.indexOf('>Destination</p>'));assert(result.body.includes('\\frac{a_1}{b^2}'));
 assert.throws(()=>editBlocks(complex,[{action:'tableCellUpdate',blockId:'formula',runs:runs('Wrong')}]),(e:any)=>e.code==='TABLE_CELL_TARGET_UNSUPPORTED'&&e.location.operationIndex===0);
 assert.throws(()=>editBlocks(complex,[{action:'listItemInsert',blockId:'list',index:99,runs:runs('Wrong')}]),(e:any)=>e.code==='LIST_INDEX_INVALID');
 assert.throws(()=>editBlocks(complex,[{action:'listItemUpdate',blockId:'one',runs:runs('x')},{action:'replace',blockId:'one-p',blocks:[{type:'paragraph',runs:runs('Conflict')}]}]),(e:any)=>e.code==='BLOCK_OPERATION_OVERLAP');
 const final=editBlocks('<ul data-block-id="l"><li data-block-id="i">'+p('ip','Only')+'</li></ul>',[{action:'listItemDelete',blockId:'i'}]);assert(final.body.startsWith('<p'));assert(!final.body.includes('Only'));
});
test('source locators support legacy links/inline formulas and invalid spans or protected link media fail with location',()=>{
 const html=p('p','before <a href="https://old.test"><b>label</b></a> <span class="math-inline math-node">x_1</span> after');
 // Read locator IDs from the same source, never invent one.
 const inventory=inspectBlocks(html),link=inventory.find((n:any)=>n.kind==='a'),formula=inventory.find((n:any)=>n.kind==='formula');
 const after=editBlocks(html,[{action:'linkUpdate',blockId:link.blockId,href:'mailto:example@example.test'},{action:'formulaUpdate',blockId:formula.blockId,tex:'x^2'}]).body;assert(after.includes('mailto:example@example.test'));assert(after.includes('>x^2</span>'));assert(after.endsWith(' after</p>'));
 assert.throws(()=>editBlocks('<table><tr><td data-block-id="c" colspan="0">'+p('p','x')+'</td></tr></table>',[{action:'tableCellUpdate',blockId:'c',runs:runs('x')}]),(e:any)=>e.code==='TABLE_GRID_UNSUPPORTED');
 assert.throws(()=>editBlocks(p('p','<a data-block-id="a" href="https://x"><img data-hash="0709f2b8af2d3449"/></a>'),[{action:'linkUpdate',blockId:'a',runs:runs('replacement')}]),(e:any)=>e.code==='LINK_MEDIA_PROTECTED');
});
test('official core creates a rich note in one exact preview/apply; recovery trashes it; creation rejects mixed methods and unauthorized internal links',async()=>fixture(async(core,b,id,book)=>{
 const document={blocks:[{type:'heading',level:1,runs:runs('Heading')},{type:'paragraph',runs:[{text:'link',link:{href:'nn://note/'+id}},{tex:'a_1'}]},{type:'formula',tex:'x^2'},{type:'orderedList',start:2,items:[{runs:runs('Item')}]},{type:'table',rows:[{cells:[{header:true,runs:runs('Header')},{runs:runs('Value')}]}]}]};
 const preview=await b.createPreview({title:'Rich creation',document,notebookIds:[book]});assert(!(await core.db.notes.exists(preview.noteId)));assert(preview.after.body.includes('math-inline'));const saved=await b.createApply(preview.planId,true);assert.equal(saved.status,'saved-locally');const after=await b.read(saved.id);assert.equal(after.content.data,preview.after.body);assert.deepEqual(after.internalLinkIds,[id]);
 const undo=await b.createRecoveryPreview(preview.planId);await b.createApply(undo.planId,true);await assert.rejects(b.read(saved.id));
 await assert.rejects(b.createPreview({title:'Invalid',text:'plain',document,notebookIds:[book]}),(e:any)=>e.code==='CREATE_BODY_METHOD_CONFLICT');
 const outside=await core.db.notes.add({title:'Outside'});await assert.rejects(b.createPreview({title:'Refuse',document:{blocks:[{type:'paragraph',runs:[{text:'link',link:{href:'nn://note/'+outside}}]}]},notebookIds:[book]}),/outside test notebook/);
}));
test('official nested formatting and formula/list/cell/link batch applies once and recovers byte-identical source',async()=>fixture(async(core,b,id)=>{
 const before=await b.read(id);
 const preview=await b.preview([{id,richText:{expectedFingerprint:before.fingerprint,operations:[{blockId:'other-p',textEdits:[{find:'Untouched',replace:'Formatted'}],alignment:'right'}],blockEdits:[{action:'formulaUpdate',blockId:'formula',tex:'x^3'},{action:'linkUpdate',blockId:'link',runs:[{text:'New link',bold:true}]},{action:'tableCellUpdate',blockId:'cell',runs:runs('New cell')},{action:'listItemUpdate',blockId:'one',runs:runs('New first')},{action:'listItemDelete',blockId:'two'},{action:'listItemInsert',blockId:'list',index:3,runs:runs('Inserted')} ]}}]);
 assert.equal((await b.read(id)).content.data,before.content.data);const applied=await b.apply(preview.planId,true);assert.equal(applied.results[0].status,'saved-locally');assert((await b.read(id)).content.data.includes('Formatted'));assert((await b.read(id)).content.data.includes('x^3'));
 const undo=await b.recoveryPreview(preview.planId);assert.equal((await b.apply(undo.planId,true)).results[0].status,'saved-locally');assert.equal((await b.read(id)).content.data,before.content.data);
}));
test('native link retargeting checks target scope, updates exact relations and restores old relation',async()=>fixture(async(core,b,id,book)=>{
 const a=await core.db.notes.add({title:'A'}),c=await core.db.notes.add({title:'B'}),outside=await core.db.notes.add({title:'Outside'});await core.db.notes.addToNotebook(book,a,c);
 await core.db.notes.add({id,content:{type:'tiptap',data:p('p',`<a data-block-id="a" href="nn://note/${a}">link</a>`)}});
 const before=await b.read(id);assert.deepEqual(before.internalLinkIds,[a]);
 await assert.rejects(b.preview([{id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'linkUpdate',blockId:'a',href:'nn://note/'+outside}]}}]),/outside test notebook/);
 const preview=await b.preview([{id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'linkUpdate',blockId:'a',href:'nn://note/'+c}]}}]);assert.equal((await b.apply(preview.planId,true)).results[0].status,'saved-locally');assert.deepEqual((await b.read(id)).internalLinkIds,[c]);const undo=await b.recoveryPreview(preview.planId);assert.equal((await b.apply(undo.planId,true)).results[0].status,'saved-locally');assert.deepEqual((await b.read(id)).internalLinkIds,[a]);
}));
test('late structural write failure rolls back all formula, list, cell and link changes',async()=>fixture(async(core,b,id)=>{
 const before=await b.read(id),plan=await b.preview([{id,tags:['Trigger'],richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'formulaUpdate',blockId:'formula',tex:'z^2'},{action:'tableCellUpdate',blockId:'cell',runs:runs('Must rollback')} ]}}]);
 const add=core.db.tags.add;core.db.tags.add=async()=>{throw new Error('Injected late failure');};assert.equal((await b.apply(plan.planId,true)).results[0].status,'rolled-back');core.db.tags.add=add;assert.equal((await b.read(id)).content.data,before.content.data);
}));
test('encrypted image backups deduplicate; garbage collection retains every referenced asset and recent orphan',async()=>fixture(async(core,b)=>{
 const hash='0709f2b8af2d3449',metadata={id:'dummy',hash,key:{data:'encrypted-key'},iv:'iv',salt:'salt',size:3,chunkSize:3,mimeType:'image/png',alg:'dummy'},image={mimeType:'image/png',data:Buffer.from('isolated secret image').toString('base64')};
 const a=await backupEditorImage(core,hash,image,metadata),again=await backupEditorImage(core,hash,image,metadata);assert.equal(a.id,again.id);assert.equal((await cachedEditorImage(core,hash,metadata)).id,a.id);await verifyEditorAssets(core,[a]);
 const file=path.join(core.dir,'editor-assets',a.id+'.enc');assert(!(await readFile(file)).includes(Buffer.from('isolated secret image')));const old=new Date(Date.now()-8*86400000);await utimes(file,old,old);
 await core.storage.write('plan:retain',{status:'consumed',items:[{change:{editorPolicy:{assets:[a]}}}]});assert.equal((await pruneUnreferencedEditorAssets(core)).removed,0);await access(file);
 const bAsset=await backupEditorImage(core,'0709f2b8af2d3450',image,{...metadata,id:'other',hash:'0709f2b8af2d3450'});assert.equal((await pruneUnreferencedEditorAssets(core)).removed,0);
 await core.storage.remove('plan:retain');assert.equal((await pruneUnreferencedEditorAssets(core,Date.now(),[a])).removed,0);assert.equal((await pruneUnreferencedEditorAssets(core)).removed,1);await assert.rejects(access(file));await access(path.join(core.dir,'editor-assets',bAsset.id+'.enc'));
}));
test('actual MCP schemas expose rich creation and all advanced editing actions',async()=>fixture(async(core,b,id,book)=>{
 const server=makeMcp(b),client=new Client({name:'structured-schema-test',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();await server.connect(st);await client.connect(ct);
 try{const tools=(await client.listTools()).tools;assert.equal(tools.length,19);const update=JSON.stringify(tools.find(t=>t.name==='notes_preview').inputSchema),create=JSON.stringify(tools.find(t=>t.name==='notes_create_preview').inputSchema);for(const op of ['formulaUpdate','linkUpdate','listItemInsert','listItemDelete','listItemMove','tableCellUpdate'])assert(update.includes(op));assert(create.includes('document'));
 const result=await client.callTool({name:'notes_create_preview',arguments:{title:'Via MCP',document:{blocks:[{type:'heading',level:2,runs:runs('Title')},{type:'formula',tex:'x^2'}]},notebookIds:[book]}});assert(!result.isError);const plan=JSON.parse((result.content as any)[0].text);assert(plan.after.body.includes('math-block'));assert(!await core.db.notes.exists(plan.noteId));
 }finally{await client.close();await server.close();}
}));

test('recovery restores an original out-of-scope pointer without reading or granting access to its target',async()=>fixture(async(core,b,id)=>{
 const outside=await core.db.notes.add({title:'Out of scope'});await core.db.notes.add({id,content:{type:'tiptap',data:p('p',`<a data-block-id="a" href="nn://note/${outside}">original pointer</a>`)}});
 const before=await b.read(id),preview=await b.preview([{id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'linkUpdate',blockId:'a',href:'https://example.test'}]}}]);
 assert.equal((await b.apply(preview.planId,true)).results[0].status,'saved-locally');const undo=await b.recoveryPreview(preview.planId);assert.equal((await b.apply(undo.planId,true)).results[0].status,'saved-locally');assert.deepEqual((await b.read(id)).internalLinkIds,[outside]);await assert.rejects(b.read(outside),/outside test notebook/);
}));

test('a legacy paragraph-wrapped image can move to an ordinary block position without flattening its surrounding text',()=>{
 const image='<img data-block-id="image" data-hash="0709f2b8af2d3449"/>',html=p('p','Prefix '+image+' suffix')+p('end','End');
 const after=editBlocks(html,[{action:'move',blockId:'image',position:{anchorBlockId:'end',side:'after'}}]).body;assert(after.startsWith(p('p','Prefix  suffix')));assert(after.endsWith(image));
});

test('fully legacy bodies without native IDs refuse unrecoverable body previews before any write',async()=>fixture(async(core,b,id)=>{
 const note=await core.db.notes.note(id),get=core.db.content.get.bind(core.db.content),actual=await get(note.contentId);
 // Simulate an adapter returning unmigrated legacy data; the pinned core normally migrates on get.
 core.db.content.get=async(contentId:string)=>contentId===note.contentId?{...actual,data:'<p>Legacy content</p>'}:get(contentId);
 const before=await b.read(id),inventory=await b.blocks(id);assert.equal(inventory.writeConstraint,'LEGACY_BLOCK_IDS_REQUIRED');
 await assert.rejects(b.preview([{id,richText:{expectedFingerprint:before.fingerprint,blockEdits:[{action:'replace',blockId:inventory.blocks[0].blockId,blocks:[{type:'paragraph',runs:runs('Replacement')}]}]}}]),(e:any)=>e.code==='LEGACY_BLOCK_IDS_REQUIRED');assert.equal((await b.read(id)).content.data,before.content.data);core.db.content.get=get;assert.equal((await get(note.contentId)).data,actual.data);
}));
