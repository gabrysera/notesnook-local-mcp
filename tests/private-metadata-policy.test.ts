import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import path from 'node:path';import {tmpdir} from 'node:os';
import {metadataPolicy} from '../scripts/private-metadata-policy.mjs';
const plan='33333333-3333-4333-8333-333333333333',undo='44444444-4444-4444-8444-444444444444';
const result=(id:string,ids:string[])=>({content:[{type:'text',text:JSON.stringify({planId:id,changes:ids.map(id=>({id,before:{archived:false},after:{id,title:'Synthetic',tags:[],notebookIds:[],archived:false}}))})}]});
test('metadata policy rejects body/archive/create and foreign plans, supports partial-batch recovery across sessions',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'nn-metadata-policy-'));
 try{let p=metadataPolicy(dir);
 const args={changes:[{id:'synthetic-a',title:'New title',tags:['Synthetic'],notebookIds:['synthetic-book']},{id:'synthetic-b',tags:[]}]};
 assert(await p.permits('notes_preview',args));
 for(const c of [{id:'synthetic-a',richText:{}},{id:'synthetic-a',replaceText:{find:'a',replace:'b'}},{id:'synthetic-a',archived:true},{id:'synthetic-a'}])assert(!await p.permits('notes_preview',{changes:[c]}));
 assert(!await p.permits('notes_apply',{planId:plan,confirmed:true}));assert(!await p.permits('notes_create_preview',{}));
 await p.remember('notes_preview',result(plan,['synthetic-a','synthetic-b']),args);
 const stored=await readFile(path.join(dir,plan+'.json'),'utf8');assert(!stored.includes('synthetic-a'));assert(!stored.includes('New title'));
 p=metadataPolicy(dir);assert(await p.permits('notes_apply',{planId:plan,confirmed:true}));assert(!await p.permits('notes_apply',{planId:plan,confirmed:false}));
 await p.remember('notes_recovery_preview',result(undo,['synthetic-a']),{planId:plan});assert(await p.permits('notes_apply',{planId:undo,confirmed:true}));
 await assert.rejects(p.remember('notes_recovery_preview',result('55555555-5555-4555-8555-555555555555',['foreign-note']),{planId:plan}),/SCOPE_MISMATCH/);
 const body:any=result('66666666-6666-4666-8666-666666666666',['synthetic-a']);const parsed=JSON.parse(body.content[0].text);parsed.changes[0].after.body='<p>No</p>';body.content[0].text=JSON.stringify(parsed);await assert.rejects(p.remember('notes_preview',body,{changes:[{id:'synthetic-a',title:'x'}]}),/SCOPE_MISMATCH/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
