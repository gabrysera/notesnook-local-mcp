// Explicit post-install acceptance: only MCP discovery and notes_status.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {readFile} from 'node:fs/promises';

export async function probeInstalledRuntime(packageRoot,transport,{env=process.env,timeoutMs=60000}={}){
 let client;
 try{
  const runtime=path.join(packageRoot,'runtime'),require=createRequire(path.join(runtime,'package.json'));
  const {Client}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
  const {StdioClientTransport}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href);
  const {fullTools}=await import(pathToFileURL(path.join(runtime,'src/tool-catalog.mjs')).href);
  if(!Array.isArray(fullTools)||!fullTools.includes('notes_status')||new Set(fullTools).size!==fullTools.length)throw Error('INSTALL_RUNTIME_TOOLS_MISMATCH');
  client=new Client({name:'notesnook-installation-check',version:'1'});
  const stdio=new StdioClientTransport({command:transport.command,args:transport.args,cwd:transport.cwd,env:{...env,...transport.env},stderr:'pipe'});
  // Drain and discard startup output; it can contain local paths or errors.
  stdio.stderr?.resume();
  const options={timeout:timeoutMs,signal:AbortSignal.timeout(timeoutMs)};
  await client.connect(stdio,options);
  const listed=await client.listTools(undefined,options),names=listed.tools.map(t=>t.name);
  if(listed.nextCursor||names.length!==fullTools.length||[...names].sort().join('\0')!==[...fullTools].sort().join('\0'))throw Error('INSTALL_RUNTIME_TOOLS_MISMATCH');
  const response=await client.callTool({name:'notes_status',arguments:{}},undefined,options);
  if(response.isError)throw Error('INSTALL_RUNTIME_STATUS_INVALID');
  let status;
  try{status=JSON.parse(response.content.find(c=>c.type==='text').text);}catch{throw Error('INSTALL_RUNTIME_STATUS_INVALID');}
  if(typeof status.pluginVersion!=='string'||typeof status.buildIdentity?.buildId!=='string'||typeof status.buildIdentity?.sourceDigest!=='string'||status.runtimeMode!=='persistent-snapshot'||status.accountSession!=='not-checked'||status.sync!=='not-run'||status.toolCount!==names.length)throw Error('INSTALL_RUNTIME_STATUS_INVALID');
  let expectedCore;
  try{expectedCore=JSON.parse(await readFile(path.join(packageRoot,'BUILD.json'),'utf8')).officialCore;}catch(e){if(e.code!=='ENOENT')throw Error('INSTALL_RUNTIME_STATUS_INVALID');}
  if(expectedCore&&['version','commit','tag','algorithm','artifactDigest'].some(key=>typeof expectedCore[key]!=='string'||status.officialCore?.[key]!==expectedCore[key]))throw Error('INSTALL_RUNTIME_STATUS_INVALID');
  // Return a fixed projection, never the raw response or account metadata.
  return {pluginVersion:status.pluginVersion,buildId:status.buildIdentity.buildId,sourceDigest:status.buildIdentity.sourceDigest,toolCount:names.length,runtimeMode:status.runtimeMode,accountSession:status.accountSession,sync:status.sync,...(expectedCore?{officialCore:expectedCore}:{})};
 }catch(e){
  throw Error(/^INSTALL_RUNTIME_(TOOLS_MISMATCH|STATUS_INVALID)$/.test(e?.message)?e.message:'INSTALL_RUNTIME_START_FAILED');
 }finally{if(client)await client.close().catch(()=>{});}
}
