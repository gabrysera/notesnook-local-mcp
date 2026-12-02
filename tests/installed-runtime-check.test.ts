import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {probeInstalledRuntime} from '../scripts/installed-runtime-check.mjs';
const require=createRequire(import.meta.url);

async function fixture(t:any){
 const base=await mkdtemp(path.join(tmpdir(),'nn-runtime-probe-')),runtime=path.join(base,'runtime');
 t.after(()=>rm(base,{recursive:true,force:true}));
 await mkdir(path.join(runtime,'node_modules/@modelcontextprotocol'),{recursive:true});await mkdir(path.join(runtime,'src'));
 await symlink(path.resolve(require.resolve('@modelcontextprotocol/sdk/client/index.js'),'../../../..'),path.join(runtime,'node_modules/@modelcontextprotocol/sdk'));
 await writeFile(path.join(runtime,'package.json'),'{}');
 await writeFile(path.join(runtime,'src/tool-catalog.mjs'),"export const fullTools=['notes_status','notes_search'];\n");
 const log=path.join(base,'calls.jsonl'),server=path.join(base,'server.mjs');
 const sdk=(name:string)=>JSON.stringify(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/'+name)).href);
 await writeFile(server,`
import {Server} from ${sdk('server/index.js')};
import {StdioServerTransport} from ${sdk('server/stdio.js')};
import {ListToolsRequestSchema,CallToolRequestSchema} from ${sdk('types.js')};
import {appendFileSync,writeFileSync} from 'node:fs';
const [mode,log]=process.argv.slice(2);writeFileSync(log+'.pid',String(process.pid));
if(mode==='crash'){process.stderr.write('PRIVATE_TOKEN');process.exit(7);}
const server=new Server({name:'isolated-runtime-fixture',version:'1'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>{
 appendFileSync(log,JSON.stringify('tools/list')+'\\n');
 return {tools:(mode==='tools'?['notes_status','unexpected_tool']:['notes_status','notes_search']).map(name=>({name,inputSchema:{type:'object'}})),...(mode==='paged'?{nextCursor:'next'}:{})};
});
server.setRequestHandler(CallToolRequestSchema,async request=>{
 appendFileSync(log,JSON.stringify(request.params)+'\\n');
 if(mode==='hang')await new Promise(()=>{});
 if(mode==='error')return {isError:true,content:[{type:'text',text:'PRIVATE_TOKEN'}]};
 const status={pluginVersion:'0.1.39',buildIdentity:{buildId:'test-build',sourceDigest:'a'.repeat(64)},runtimeMode:'persistent-snapshot',accountSession:'not-checked',sync:mode==='synced'?'completed':'not-run',toolCount:2,PRIVATE_TOKEN:'private fixture'};
 return {content:[{type:'text',text:mode==='malformed'?'PRIVATE_TOKEN':JSON.stringify(status)}]};
});
await server.connect(new StdioServerTransport());
`);
 return {base,log,transport:(mode:string)=>({command:process.execPath,args:[server,mode,log],cwd:base,env:{}})};
}

test('real stdio acceptance calls only tool discovery and notes_status and projects safe fields',async t=>{
 const f=await fixture(t),result=await probeInstalledRuntime(f.base,f.transport('ok'));
 assert.equal(result.pluginVersion,'0.1.39');assert.equal(result.toolCount,2);assert(!JSON.stringify(result).includes('PRIVATE_TOKEN'));
 const calls=(await readFile(f.log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(calls,['tools/list',{name:'notes_status',arguments:{}}]);
});

test('new builds require the running core identity to match the verified package, even with the same version',async t=>{
 const f=await fixture(t);
 await writeFile(path.join(f.base,'BUILD.json'),JSON.stringify({officialCore:{version:'8.1.3',commit:'a'.repeat(40),tag:'v3.4.14',algorithm:'core-cjs-sha256-v1',artifactDigest:'b'.repeat(64)}}));
 await assert.rejects(probeInstalledRuntime(f.base,f.transport('ok')),/INSTALL_RUNTIME_STATUS_INVALID/);
});

for(const mode of ['tools','paged','malformed','error','synced','crash','hang']){
 test('real stdio acceptance refuses '+mode+' and closes its child without raw error output',async t=>{
  const f=await fixture(t);
  const expected=mode==='tools'||mode==='paged'?'INSTALL_RUNTIME_TOOLS_MISMATCH':['malformed','error','synced'].includes(mode)?'INSTALL_RUNTIME_STATUS_INVALID':'INSTALL_RUNTIME_START_FAILED';
  await assert.rejects(probeInstalledRuntime(f.base,f.transport(mode),{timeoutMs:5000}),e=>{assert(e instanceof Error);assert.equal(e.message,expected);return true;});
  const pid=Number(await readFile(f.log+'.pid','utf8'));
  // close waits for the owned process; no unrelated runtime is signaled.
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
 });
}
