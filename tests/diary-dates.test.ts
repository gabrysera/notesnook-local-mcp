import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDiaryTitle,diaryDateChange,DiaryDates} from '../src/diary-dates.js';
import {makeDiaryMcp} from '../src/diary-mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {openCore} from '../src/core.js';
import {Bridge} from '../src/bridge.js';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';

test('strict date parsing and civil-day comparison',()=>{
 for(const t of ['2024-02-29','29/02/2024','29.2.2024','29-02-2024'])assert.deepEqual(parseDiaryTitle(t),{year:2024,month:2,day:29});
 for(const t of ['29/02/2025','31/04/2024','2024-13-01','3/2-2024','2024-01-01 story','hello'])assert.equal(parseDiaryTitle(t),undefined);
 assert.equal(diaryDateChange('01/01/2024',Date.parse('2023-12-31T22:00:00Z'),'Europe/Istanbul'),undefined);
 assert.equal(diaryDateChange('31/03/2024',Date.parse('2026-01-01T00:00:00Z'),'Europe/Rome'),Date.parse('2024-03-31T10:00:00Z'));
 assert.equal(diaryDateChange('29/02/2024',Date.parse('2026-01-01T00:00:00Z'),'Europe/Istanbul'),Date.parse('2024-02-29T09:00:00Z'));
});
test('Italian and English month names, capitalization and spacing',()=>{
 for(const t of ['23 dicembre 2024','23 DICEMBRE 2024','23 dic. 2024','23  dicembre   2024','23 December 2024','December 23, 2024','23 Dec 2024'])assert.deepEqual(parseDiaryTitle(t),{year:2024,month:12,day:23});
 const names=['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
 names.forEach((m,i)=>assert.deepEqual(parseDiaryTitle('1 '+m+' 2024'),{year:2024,month:i+1,day:1}));
 assert.deepEqual(parseDiaryTitle('1° gennaio 2024'),{year:2024,month:1,day:1});
 for(const t of ['31 febbraio 2024','29 febbraio 2025','23 dicembre','23 dic 24','23 foobar 2024','23 dicembre 2024 - viaggio','1  dicembre 2024 2 gennaio 2025'])assert.equal(parseDiaryTitle(t),undefined);
 assert.equal(diaryDateChange('23 dicembre 2024',Date.parse('2026-01-01T00:00:00Z'),'Europe/Rome'),Date.parse('2024-12-23T11:00:00Z'));
});
test('dedicated MCP exposes no body tools',async()=>{
 const server=makeDiaryMcp({} as Bridge),client=new Client({name:'diary-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
 await server.connect(a);await client.connect(b);
 try{assert.deepEqual((await client.listTools()).tools.map(t=>t.name),['diary_dates_preview','diary_dates_apply','diary_dates_recovery_preview']);}
 finally{await client.close();await server.close();}
});
test('isolated core: dates only, exclusive notebook, stale preview and recovery',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-diary-dates-'));
 const core=await openCore('synthetic diary local password',dir);
 try{
  const db=core.db;
  const diary=await db.notebooks.add({title:'Diario'}),other=await db.notebooks.add({title:'Storie'});
  await core.storage.write('bridge-config',{testOnly:true,notebookIds:[diary],loginSyncPassedAt:Date.now()});
  const before=Date.parse('2026-01-01T12:00:00Z'),target=Date.parse('2024-02-29T12:00:00Z');
  async function add(title:string,dateCreated=before,book=diary){const id=await db.notes.add({title,dateCreated,content:{type:'tiptap',data:'<p>synthetic body</p>'}});await db.notes.addToNotebook(book,id);return id;}
  const changed=await add('29 febbraio 2024'),same=await add('2026-01-01'),invalid=await add('not a date'),outside=await add('01/01/2020',before,other),shared=await add('02/01/2020');
  await db.notes.addToNotebook(other,shared);
  const initial=await db.notes.note(changed);const body=await db.content.get(initial!.contentId!);
  const service=new DiaryDates(new Bridge(core,true));
  const preview=await service.preview('UTC');
  assert.deepEqual(preview.changes.map(c=>c.id),[changed]);assert.equal(preview.skipped.shared,1);
  await assert.rejects(service.apply(preview.planId!,false));assert.equal((await db.notes.note(changed))!.dateCreated,before);
  const applied=await service.apply(preview.planId!,true);assert.equal(applied.updated,1);assert.equal(applied.syncCompleted,false);
  const updated=await db.notes.note(changed);
  assert.equal(updated!.dateCreated,target);assert.equal(updated!.title,initial!.title);assert.equal(updated!.dateEdited,initial!.dateEdited);assert.equal(updated!.contentId,initial!.contentId);assert.deepEqual(await db.content.get(updated!.contentId!),body);
  for(const id of [same,invalid,outside,shared])assert.equal((await db.notes.note(id))!.dateCreated,before);
  await assert.rejects(service.apply(preview.planId!,true));
  const recovery=await service.recoveryPreview(preview.planId!);await service.apply(recovery.planId,true);assert.equal((await db.notes.note(changed))!.dateCreated,before);
  const stale=await service.preview('UTC');await db.notes.add({id:changed,title:'01/03/2024'});
  await assert.rejects(service.apply(stale.planId!,true));assert.equal((await db.notes.note(changed))!.dateCreated,before);
 }finally{await core.close();await rm(dir,{recursive:true,force:true});}
});
