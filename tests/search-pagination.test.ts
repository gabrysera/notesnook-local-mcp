import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openCore } from '../src/core.js';
import { Bridge } from '../src/bridge.js';
import { makeMcp } from '../src/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

test('MCP pages enumerate >100 authorized notes once, retain scope and refuse changed results', async () => {
 const core = await openCore('isolated pagination passphrase', await mkdtemp(path.join(tmpdir(), 'nn-pagination-')));
 const bundle = process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
 const BridgeClass = bundle ? (await import(pathToFileURL(path.join(bundle, 'runtime/src/bridge.ts')).href)).Bridge : Bridge;
 const mcpFactory = bundle ? (await import(pathToFileURL(path.join(bundle, 'runtime/src/mcp.ts')).href)).makeMcp : makeMcp;
 const bridge = new BridgeClass(core, true);
 const server = mcpFactory(bridge, true);
 const client = new Client({name:'pagination-test',version:'1'});
 const [ct,st] = InMemoryTransport.createLinkedPair();
 try {
  const db=core.db;
  const a=await db.notebooks.add({title:'A'}), b=await db.notebooks.add({title:'B'}), denied=await db.notebooks.add({title:'Denied'});
  const config={notebookIds:[a,b],allowUnfiled:true,testOnly:true,loginSyncPassedAt:Date.now()};
  await core.storage.write('bridge-config',config);
  const expected:string[]=[];
  for(let i=0;i<105;i++) {
   const id=await db.notes.add({title:`Isolated ${i}`,content:{type:'tiptap',data:'<p>needle</p>'}});expected.push(id);
   if(i<104) await db.notes.addToNotebook(a,id);
   if(i%10===0) await db.notes.addToNotebook(b,id);
  }
  // locked belongs to content, not the notes table. The official sanitizer
  // rejects it in test mode and silently removes it in other modes. Build an
  // actual vault note so this fixture proves exclusion for the intended reason.
  const locked=await db.notes.add({title:'Excluded vault note',content:{type:'tiptap',data:'<p>Isolated locked fixture</p>'}});
  // The upstream auto-lock timer outlives db.close(); this isolated fixture
  // explicitly locks the vault instead of scheduling a background timer.
  await db.settings.setVaultLockAfter(-1);
  await db.notes.addToNotebook(a,locked);await db.vault.create('isolated pagination vault password');await db.vault.add(locked);await db.vault.lock();
  assert.equal((await db.content.findByNoteId(locked))?.locked,true);
  await assert.rejects(bridge.read(locked),/Content unavailable, locked/);
  const local=await db.notes.add({title:'Excluded local note',localOnly:true});await db.notes.addToNotebook(a,local);assert.equal((await db.notes.note(local))?.localOnly,true);
  const trash=await db.notes.add({title:'Excluded deleted note'});await db.notes.addToNotebook(a,trash);await db.notes.collection.update([trash],{deleted:true});
  const unauthorized=await db.notes.add({title:'Excluded unauthorized note'});await db.notes.addToNotebook(denied,unauthorized);
  await server.connect(st);await client.connect(ct);
  const call=async(args:any)=> {const r=await client.callTool({name:'notes_search',arguments:args});assert(!r.isError,JSON.stringify(r));return JSON.parse((r.content as any)[0].text);};
  assert.equal((await call({limit:100})).length,100); // old clients remain compatible
  const p=await call({limit:100,offset:0});assert.equal(p.total,105);assert.equal(p.nextOffset,100);assert(p.hasMore);
  const q=await call({limit:100,offset:p.nextOffset,expectedRevision:p.revision});assert.equal(q.notes.length,5);assert.equal(q.nextOffset,null);assert(!q.hasMore);
  const ids=[...p.notes,...q.notes].map(n=>n.id);assert.deepEqual(ids,[...expected].sort());assert.equal(new Set(ids).size,105);
  const end=await call({offset:500});assert.equal(end.total,105);assert.equal(end.notes.length,0);assert.equal(end.nextOffset,null);
  const none=await call({query:'no-such-term',offset:0});assert.equal(none.total,0);assert(!none.hasMore);
  assert.equal((await call({query:'needle',offset:0})).total,105);
  const bad=await client.callTool({name:'notes_search',arguments:{offset:-1}});assert(bad.isError);
  await db.notes.collection.update([expected[0]],{title:'Changed title'});
  const stale=await client.callTool({name:'notes_search',arguments:{offset:100,expectedRevision:p.revision}});assert(stale.isError);assert.match((stale.content as any)[0].text,/restart from offset 0/);
  const fresh=await call({offset:0});await core.storage.write('bridge-config',{...config,allowUnfiled:false});
  const scope=await client.callTool({name:'notes_search',arguments:{offset:100,expectedRevision:fresh.revision}});assert(scope.isError);
  assert.equal((await call({offset:0})).total,104);
 } finally {await client.close();await server.close();await core.close();}
});
