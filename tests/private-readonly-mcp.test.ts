import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createPrivateReadonlyMcp,readonlyTools} from '../scripts/private-readonly-mcp.mjs';
test('private read-only relay excludes mutating previews and refuses direct write calls before forwarding',async()=>{
 const calls:any[]=[];
 const image={content:[{type:'image',mimeType:'image/png',data:Buffer.from('synthetic-test-bytes').toString('base64')}]};
 const upstream={listTools:async()=>({tools:[...readonlyTools,'notes_preview','notes_apply','notes_storage_status'].map(name=>({name,inputSchema:{type:'object',properties:{id:{type:'string'}}},annotations:{readOnlyHint:name!=='notes_apply'}}))}),callTool:async(a:any)=>{calls.push(a);if(a.name==='notes_status')return {content:[{type:'text',text:JSON.stringify({pluginVersion:'0.1.36',sync:'not-run',scope:'not-checked'})}]};return a.name==='notes_image'?image:{content:[{type:'text',text:JSON.stringify({note:{id:'synthetic-id'},content:{data:'synthetic response'},fingerprint:'a'.repeat(64)})}]};}};
 const s=await createPrivateReadonlyMcp(upstream),c=new Client({name:'synthetic-readonly-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{
 await s.connect(st);await c.connect(ct);
 const tools=(await c.listTools()).tools;assert.deepEqual(tools.map(t=>t.name),readonlyTools);assert.deepEqual(tools.find(t=>t.name==='notes_read')?.inputSchema,{type:'object',properties:{id:{type:'string'}}});
 for(const name of ['notes_preview','notes_apply','notes_notebooks_apply','notes_storage_status','notes_create_preview','notes_recovery_preview']){const denied=await c.callTool({name,arguments:{}});assert.equal(denied.isError,true);}
 assert.equal(calls.length,0);
 await c.callTool({name:'notes_read',arguments:{id:'synthetic-id',includeBlocks:true}});assert.deepEqual(calls[0],{name:'notes_read',arguments:{id:'synthetic-id',includeBlocks:true}});
 assert.deepEqual(await c.callTool({name:'notes_image',arguments:{id:'synthetic-id',attachmentId:'synthetic-image'}}),image);
 const status=await c.callTool({name:'notes_status',arguments:{}});const info=JSON.parse((status.content as any)[0].text);assert.equal(info.writeAccess,false);assert.equal(info.exposedToolCount,6);assert.equal(info.sync,'not-run');
 }finally{await c.close();await s.close();}
});
test('read-only relay fails closed on changed tool contract and redacts upstream transport exceptions',async()=>{
 await assert.rejects(createPrivateReadonlyMcp({listTools:async()=>({tools:[]})}),/CONTRACT_MISMATCH/);
 const s=await createPrivateReadonlyMcp({listTools:async()=>({tools:readonlyTools.map(name=>({name,inputSchema:{type:'object'},annotations:{readOnlyHint:true}}))}),callTool:async()=>{throw Error('synthetic-secret-do-not-forward');}}),c=new Client({name:'redaction-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{await s.connect(st);await c.connect(ct);const r=await c.callTool({name:'notes_search',arguments:{}});assert.equal(r.isError,true);assert(!JSON.stringify(r).includes('synthetic-secret'));assert(JSON.stringify(r).includes('requestId'));}finally{await c.close();await s.close();}
});
test('note snapshots preserve HTML, image relations and block inventory in identical structured and text responses',async()=>{
 const original={note:{id:'synthetic',title:'Synthetic fixture'},content:{type:'tiptap',data:'<p data-block-id="p">这是合成测试内容。</p><img data-hash="synthetic-image"/>'},fingerprint:'a'.repeat(64),attachmentRefs:[{id:'synthetic-attachment'}],imageRefs:[{hash:'synthetic-image'}],blockInventory:{total:2,blocks:[{kind:'paragraph'},{kind:'image'}]}};
 let snapshot:any=original;
 const s=await createPrivateReadonlyMcp({listTools:async()=>({tools:readonlyTools.map(name=>({name,inputSchema:{type:'object'},annotations:{readOnlyHint:true}}))}),callTool:async()=>({content:[{type:'text',text:JSON.stringify(snapshot)}]})}),c=new Client({name:'snapshot-contract-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{await s.connect(st);await c.connect(ct);await c.listTools();const r=await c.callTool({name:'notes_read',arguments:{id:'synthetic',includeBlocks:true}});assert(!r.isError);const structured:any=r.structuredContent;assert.deepEqual(JSON.parse((r.content as any)[0].text),structured);const {bridgeRequestId,...rest}=structured;assert.match(bridgeRequestId,/^[a-f0-9-]{36}$/);assert.deepEqual(rest,original);
 snapshot={};const bad=await c.callTool({name:'notes_read',arguments:{id:'synthetic'}});assert.equal(bad.isError,true);assert(JSON.stringify(bad).includes('READ_SNAPSHOT_INVALID'));
 }finally{await c.close();await s.close();}
});
test('test-write relay permits only synthetic title plans, persists ownership across sessions and preserves recovery flow',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),path=await import('node:path');
 const {testNoteId,testWriteTools}=await import('../scripts/private-test-write-policy.mjs');
 const directory=await mkdtemp(path.join(tmpdir(),'nn-private-plan-policy-'));
 const plan='11111111-1111-4111-8111-111111111111',undo='22222222-2222-4222-8222-222222222222';
 const calls:any[]=[];
 const upstream={listTools:async()=>({tools:[...readonlyTools,...testWriteTools].map(name=>({name,inputSchema:{type:'object'},annotations:{readOnlyHint:name!=='notes_apply'}}))}),callTool:async(a:any)=>{calls.push(a);return {content:[{type:'text',text:JSON.stringify(a.name==='notes_status'?{pluginVersion:'0.1.36'}:a.name==='notes_apply'?{syncCompleted:false,results:[{id:testNoteId,status:'saved-locally'}]}:{planId:a.name==='notes_preview'?plan:undo,changes:[{id:testNoteId,before:{title:'Synthetic'},after:{id:testNoteId,title:'Synthetic renamed'}}]})}]};}};
 async function connect(){const s=await createPrivateReadonlyMcp(upstream,{testWrites:true,planDirectory:directory}),c=new Client({name:'synthetic-write-scope-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();await s.connect(st);await c.connect(ct);return {s,c};}
 let {s,c}=await connect();
 try{
 assert.equal((await c.listTools()).tools.length,9);
 const denied=[{name:'notes_preview',arguments:{changes:[{id:'another-note',title:'No'}]}},{name:'notes_preview',arguments:{changes:[{id:testNoteId,title:'No',replaceText:{find:'x',replace:'y'}}]}},{name:'notes_preview',arguments:{changes:[{id:testNoteId,title:'One'},{id:testNoteId,title:'Two'}]}},{name:'notes_apply',arguments:{planId:plan,confirmed:true}},{name:'notes_recovery_preview',arguments:{planId:plan}}];
 for(const request of denied)assert.equal((await c.callTool(request)).isError,true);
 assert.equal(calls.length,0);
 assert(!(await c.callTool({name:'notes_preview',arguments:{changes:[{id:testNoteId,title:'Synthetic renamed'}]}})).isError);
 assert.equal((await c.callTool({name:'notes_apply',arguments:{planId:plan,confirmed:false}})).isError,true);
 await c.close();await s.close();({s,c}=await connect());
 assert(!(await c.callTool({name:'notes_apply',arguments:{planId:plan,confirmed:true}})).isError);
 assert(!(await c.callTool({name:'notes_recovery_preview',arguments:{planId:plan}})).isError);
 assert(!(await c.callTool({name:'notes_apply',arguments:{planId:undo,confirmed:true}})).isError);
 const status=await c.callTool({name:'notes_status',arguments:{}});const info=JSON.parse((status.content as any)[0].text);assert.equal(info.exposedToolCount,9);assert.equal(info.accessMode,'test-note-title-only');assert.deepEqual(info.writeScope.fields,['title']);assert.equal(info.writeScope.noteId,testNoteId);
 }finally{await c.close();await s.close();await rm(directory,{recursive:true,force:true});}
});
test('metadata mode advertises only metadata schema and refuses body changes before upstream access',async()=>{
 const {testWriteTools}=await import('../scripts/private-test-write-policy.mjs');let calls=0;
 const s=await createPrivateReadonlyMcp({listTools:async()=>({tools:[...readonlyTools,...testWriteTools].map(name=>({name,inputSchema:{type:'object'},annotations:{readOnlyHint:name!=='notes_apply'}}))}),callTool:async()=>{calls++;return {content:[{type:'text',text:'{}'}]};}},{metadataWrites:true}),c=new Client({name:'metadata-mode-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{await s.connect(st);await c.connect(ct);const tools=(await c.listTools()).tools;assert.equal(tools.length,9);const preview:any=tools.find(t=>t.name==='notes_preview');assert.deepEqual(Object.keys(preview.inputSchema.properties.changes.items.properties),['id','title','tags','notebookIds']);const denied=await c.callTool({name:'notes_preview',arguments:{changes:[{id:'synthetic',archived:true}]}});assert.equal(denied.isError,true);assert.equal(calls,0);const status=await c.callTool({name:'notes_status',arguments:{}});const info=JSON.parse((status.content as any)[0].text);assert.equal(info.accessMode,'authorized-note-metadata');assert.equal(info.exposedToolCount,9);assert.deepEqual(info.writeScope.fields,['title','tags','notebookIds']);}finally{await c.close();await s.close();}
});
test('full access exposes exactly nineteen existing tools, preserves rich schemas and forwards all tool families',async()=>{
 const {fullTools}=await import('../scripts/private-readonly-mcp.mjs');const calls:any[]=[];
 const schema={type:'object',properties:{changes:{type:'array'},document:{type:'object'},richText:{type:'object'}}};
 const s=await createPrivateReadonlyMcp({listTools:async()=>({tools:[...fullTools,'future-unapproved-tool'].map(name=>({name,inputSchema:schema,annotations:{readOnlyHint:true}}))}),callTool:async(a:any)=>{calls.push(a);return {content:[{type:'text',text:JSON.stringify(a.name==='notes_status'?{pluginVersion:'0.1.36'}:{synthetic:true})}]};}},{fullAccess:true}),c=new Client({name:'full-scope-contract-check',version:'1'}),[st,ct]=InMemoryTransport.createLinkedPair();
 try{await s.connect(st);await c.connect(ct);const listed=(await c.listTools()).tools;assert.equal(listed.length,19);assert.deepEqual(listed.map(t=>t.name),fullTools);assert.deepEqual(listed.find(t=>t.name==='notes_preview')?.inputSchema,schema);
 for(const name of ['notes_preview','notes_apply','notes_recovery_preview','notes_notebooks_preview','notes_notebooks_apply','notes_notebooks_recovery_preview','notes_create_preview','notes_create_apply','notes_create_recovery_preview','notes_storage_status','notes_storage_cleanup_preview','notes_storage_cleanup_apply','notes_operation_status']){
 const request={name,arguments:{synthetic:'no real note data'}};assert(!(await c.callTool(request)).isError);assert.deepEqual(calls.at(-1),request);
 }
 const unknown=await c.callTool({name:'future-unapproved-tool',arguments:{}});assert.equal(unknown.isError,true);
 const result=await c.callTool({name:'notes_status',arguments:{}});const info=JSON.parse((result.content as any)[0].text);assert.equal(info.exposedToolCount,19);assert.equal(info.serverToolCount,20);assert.equal(info.authorizedToolCount,19);assert.equal(info.clientVisibleToolCount,null);assert.equal(info.clientContractVerified,false);assert.deepEqual(info.serverAdvertisedTools,fullTools);assert.match(info.toolContractHash,/^[a-f0-9]{64}$/);assert.equal(info.accessMode,'authorized-full');assert.equal(info.writeScope.scope,'local-authorization');
 }finally{await c.close();await s.close();}
});
