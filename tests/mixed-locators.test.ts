import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as sourceEdit from '../src/block-editor.js';
import {openCore as sourceCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE,load=(n:string)=>import(pathToFileURL(path.join(bundle!,'runtime/src',n+'.ts')).href);
const {assertStableSourceLocators}=bundle?await load('block-editor'):sourceEdit;
const openCore:typeof sourceCore=bundle?(await load('core')).openCore:sourceCore,Bridge:typeof SourceBridge=bundle?(await load('bridge')).Bridge:SourceBridge;
const p=(id:string,text:string)=>`<p data-block-id="${id}">${text}</p>`;
test('mixed inline text edits and client-stripped list/link/cell IDs commit once and recover exact original',async()=>{
 const core=await openCore('isolated mixed locator fixture',await mkdtemp(path.join(tmpdir(),'nn-mixed-'))),bridge=new Bridge(core,true);
 try{const book=await core.db.notebooks.add({title:'Allowed'}),id=await core.db.notes.add({title:'Mixed',content:{type:'tiptap',data:p('text','<span style="font-family: serif;">甲</span><b>乙</b><span style="color: red;">丙丁</span>')+'<ul data-block-id="list"><li>'+p('item','Item')+'</li></ul>'+p('link','<a href="https://example.test">Link</a>')+'<table data-block-id="table"><tbody><tr><td>'+p('cell','10')+'</td></tr></tbody></table>'}});await core.db.notes.addToNotebook(book,id);await core.storage.write('bridge-config',{testOnly:true,notebookIds:[book],loginSyncPassedAt:Date.now()});
 const before=await bridge.read(id,true);assert('blocks' in before.blockInventory);const blocks=before.blockInventory.blocks,li=blocks.find(b=>b.kind==='li'),link=blocks.find(b=>b.kind==='a'),cell=blocks.find(b=>b.kind==='td');for(const b of [li,link,cell])assert(b.blockId.startsWith('@source:'));
 const preview=await bridge.preview([{id,richText:{expectedFingerprint:before.fingerprint,operations:[{blockId:'text',textEdits:[{find:'乙丙',replace:'新'}]}],blockEdits:[{action:'listItemUpdate',blockId:li.blockId,runs:[{text:'Changed item'}]},{action:'linkUpdate',blockId:link.blockId,href:'https://example.test/changed'},{action:'tableCellUpdate',blockId:cell.blockId,runs:[{text:'20'}]}]}}]);
 assert.equal((await bridge.read(id)).content.data,before.content.data);assert.equal((await bridge.apply(preview.planId,true)).results[0].status,'saved-locally');const after=await bridge.read(id);for(const text of ['新','Changed item','example.test/changed','20'])assert(after.content.data.includes(text));
 const undo=await bridge.recoveryPreview(preview.planId);await bridge.apply(undo.planId,true);assert.equal((await bridge.read(id)).content.data,before.content.data);
 }finally{await core.close();}
});
test('mixed source locators refuse index/type/content changes, including anchors and image-copy references',async()=>{
 const before=p('a','Alpha')+'<ul><li>'+p('item','Item')+'</li></ul>'+p('link','<a href="https://example.test">Link</a>');const {inspectBlocks}=await import('../src/richtext.js'),rows=inspectBlocks(before),li=rows.find(b=>b.kind==='li').blockId;
 const edits=[{action:'listItemUpdate' as const,blockId:li,runs:[{text:'New'}]}];
 assertStableSourceLocators(before,before.replace('Alpha','Beta'),edits);
 for(const changed of [p('new','Inserted')+before,before.replace('Item','Changed'),before.replace('<ul>','<ol>').replace('</ul>','</ol>')])assert.throws(()=>assertStableSourceLocators(before,changed,edits),(e:any)=>e.code==='BLOCK_LOCATOR_CHANGED');
 assert.throws(()=>assertStableSourceLocators(before,before.replace('Item','Changed'),[{action:'insert',position:{anchorBlockId:li,side:'after'},blocks:[{type:'paragraph',runs:[{text:'x'}]}]}]),(e:any)=>e.code==='BLOCK_LOCATOR_CHANGED');
 assert.throws(()=>assertStableSourceLocators(before,before.replace('Item','Changed'),[{action:'insert',position:{anchorBlockId:null,side:'after'},blocks:[{type:'image',sourceBlockId:li}]}]),(e:any)=>e.code==='BLOCK_LOCATOR_CHANGED');
 const nested='<blockquote>'+p('first','One')+'</blockquote>'+p('second','Two')+'<ul><li>'+p('nested-item','Item')+'</li></ul>',nestedLi=inspectBlocks(nested).find(b=>b.kind==='li').blockId;
 const reparented='<blockquote>'+p('first','One')+p('second','Two')+'</blockquote><ul><li>'+p('nested-item','Item')+'</li></ul>';
 assert.throws(()=>assertStableSourceLocators(nested,reparented,[{action:'listItemDelete',blockId:nestedLi}]),(e:any)=>e.code==='BLOCK_LOCATOR_CHANGED');
 // Locator-looking text does not become an address or cause unnecessary refusal.
 assertStableSourceLocators(before,p('new','Inserted')+before,[{action:'insert',position:{anchorBlockId:'a',side:'after'},blocks:[{type:'paragraph',runs:[{text:'@source:literal'}]}]}]);
});
