import test from 'node:test';
import assert from 'node:assert/strict';
import {formatRichText as sourceFormatRichText} from '../src/richtext.js';
import {openCore} from '../src/core.js';
import {Bridge as SourceBridge} from '../src/bridge.js';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const formatRichText:typeof sourceFormatRichText=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/richtext.ts')).href)).formatRichText:sourceFormatRichText;
const Bridge:typeof SourceBridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:SourceBridge;
const html='<p data-block-id="p"><span style="color: red;"><strong>old words</strong></span> and <em>other</em></p>';
test('literal text edits retain bold, color, italic and unrelated markup; cross-mark edits inherit the start marks',()=>{
 const result=formatRichText(html,[{blockId:'p',textEdits:[{find:'old',replace:'new $& <tag>'}]}]).body;
 assert.equal(result,html.replace('old words',()=> 'new $&amp; &lt;tag&gt; words'));
 assert.equal(formatRichText(html,[{blockId:'p',textEdits:[{find:'words and',replace:'x'}]}]).body,'<p data-block-id="p"><span style="color: red;"><strong>old x</strong></span> <em>other</em></p>');
 assert.throws(()=>formatRichText(html,[{blockId:'p',flattenFontSpans:true}]),/Only font-family/);
});
test('whitespace cleanup keeps nested inline tags and explicit line breaks',()=>{
 const input='<p data-block-id="p"><strong>  A  </strong><em>   B  </em><br/><span style="color: red;">  C  </span></p>';
 const out=formatRichText(input,[{blockId:'p',normalizeWhitespace:true}]).body;
 assert.equal(out,'<p data-block-id="p"><strong>A </strong><em>B</em><br/><span style="color: red;">C</span></p>');
 assert.throws(()=>formatRichText('<p data-block-id="p"><a href="https://example.test">words</a></p>',[{blockId:'p',textEdits:[{find:'words',replace:'new'}]}]),/protected/);
});
test('official core previews, applies and recovers marked text edits without flattening formatting',async()=>{
 const core=await openCore('isolated marked text passphrase',await mkdtemp(path.join(tmpdir(),'nn-inline-'))),b=new Bridge(core,true);
 try{
  const book=await core.db.notebooks.add({title:'Test'}),id=await core.db.notes.add({title:'Old',content:{type:'tiptap',data:html}});await core.db.notes.addToNotebook(book,id);
  await core.storage.write('bridge-config',{notebookIds:[book],testOnly:true,loginSyncPassedAt:Date.now()});
  const before=await b.read(id),block=(await b.blocks(id)).blocks[0].blockId;
  const p=await b.preview([{id,title:'New',richText:{expectedFingerprint:before.fingerprint,operations:[{blockId:block,textEdits:[{find:'old',replace:'new'}]}]}}]);
  assert.equal((await b.read(id)).content.data,before.content.data);
  assert.equal((await b.apply(p.planId,true)).results[0].status,'saved-locally');const after=await b.read(id);
  assert(after.content.data.includes('<strong>new words</strong>'));assert(after.content.data.includes('<em>other</em>'));assert(after.content.data.includes('color: red'));
  const undo=await b.recoveryPreview(p.planId);await b.apply(undo.planId,true);assert.equal((await b.read(id)).content.data,before.content.data);
 }finally{await core.close();}
});
