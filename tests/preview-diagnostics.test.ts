import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openCore} from '../src/core.js';
import {Bridge} from '../src/bridge.js';
import {makeMcp} from '../src/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {pathToFileURL} from 'node:url';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const BridgeClass:typeof Bridge=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/bridge.ts')).href)).Bridge:Bridge;
const serverFactory:typeof makeMcp=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/mcp.ts')).href)).makeMcp:makeMcp;
test('rename plus replacement preview reports fixed refusal reason and exact stage, without mutating note or leaking input',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-preview-diagnostic-')),core=await openCore('isolated preview diagnostic passphrase',dir),b=new BridgeClass(core,true);
 const server=serverFactory(b),client=new Client({name:'preview-diagnostic-test',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{
  const book=await core.db.notebooks.add({title:'Allowed'}),id=await core.db.notes.add({title:'PRIVATE_TITLE',content:{type:'tiptap',data:'<p>PRIVATE_TEXT PRIVATE_TEXT</p>'}});await core.db.notes.addToNotebook(book,id);
  await core.storage.write('bridge-config',{notebookIds:[book],testOnly:true,loginSyncPassedAt:Date.now()});await server.connect(st);await client.connect(ct);
  const call=()=>client.callTool({name:'notes_preview',arguments:{changes:[{id,title:'PRIVATE_NEW_TITLE',replaceText:{find:'PRIVATE_TEXT',replace:'PRIVATE_REPLACEMENT'}}]}});
  let result=await call();assert.equal(result.isError,true);assert(JSON.stringify(result).includes('REPLACE_MATCH_COUNT'));assert(JSON.stringify(result).includes('PREVIEW_REPLACE_TEXT'));assert(JSON.stringify(result).includes('exactly one plain-text match'));
  const original=b.snapshot.bind(b);b.snapshot=async(id:string)=>{const s=await original(id);return {...s,content:{...s.content,data:'<p>PRIVATE_TEXT</p><img data-hash="1234567890abcdef">'}};};
  result=await call();assert.equal(result.isError,true);assert(JSON.stringify(result).includes('REPLACE_UNSUPPORTED_CONTENT'));assert(JSON.stringify(result).includes('PREVIEW_REPLACE_TEXT'));b.snapshot=original;
  assert.equal((await core.db.notes.note(id)).title,'PRIVATE_TITLE');assert.equal((await core.storage.getAllKeys()).filter(k=>k.startsWith('plan:')).length,0);
  const text=await readFile(path.join(dir,'diagnostics/events.jsonl'),'utf8');assert(!text.includes('PRIVATE_'));const rows=text.trim().split('\n').map(s=>JSON.parse(s));assert(rows.every(r=>r.stage==='PREVIEW_REPLACE_TEXT'));assert.equal(rows[0].failures[0].code,'REPLACE_MATCH_COUNT');assert.equal(rows[1].failures[0].code,'REPLACE_UNSUPPORTED_CONTENT');
  const accepted=await b.preview([{id,title:'PRIVATE_NEW_TITLE',replaceText:{find:'PRIVATE_TEXT PRIVATE_TEXT',replace:'New'}}]);assert(accepted.planId);assert.equal((await core.db.notes.note(id)).title,'PRIVATE_TITLE');
 }finally{await client.close();await server.close();await core.close();}
});
