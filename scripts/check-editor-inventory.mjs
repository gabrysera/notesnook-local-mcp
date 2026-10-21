// Read-only, host-resolved MCP check. Never print body text or persist note content.
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const id=process.argv[2];if(!id||!/^[a-f0-9]{24}$/i.test(id))throw new Error('Provide one explicit note ID');
const config=JSON.parse(execFileSync('/usr/lib/chatgpt/resources/codex',['mcp','list','--json'],{encoding:'utf8',stdio:['ignore','pipe','ignore']})).find(c=>c.name==='notesnook-desktop'&&c.enabled);
if(!config)throw new Error('Plugin MCP not discovered');
const client=new Client({name:'notesnook-editor-inventory-readonly',version:'1'}),t=config.transport;
try{
 await client.connect(new StdioClientTransport({command:t.command,args:t.args,cwd:t.cwd,env:t.env||{},stderr:'pipe'}));
 const tools=(await client.listTools()).tools,schema=JSON.stringify(tools.find(t=>t.name==='notes_preview')?.inputSchema);
 const rows=[];let offset=0,fingerprint;
 const initial=await client.callTool({name:'notes_read',arguments:{id,includeBlocks:true}},undefined,{timeout:90000});
 if(initial.isError){const diag=initial.content?.find(c=>c.type==='text'&&c.text.startsWith('Request ID: '));console.log(JSON.stringify({readSucceeded:false,diagnostic:diag?.text||'Unavailable',noteWrites:0}));process.exitCode=1;}
 else{
 const state=JSON.parse(initial.content[0].text);fingerprint=state.fingerprint;
 if(!state.blockInventory?.blocks)throw new Error('Combined block inventory unavailable; verify plugin version');
 for(;;){
  const result=await client.callTool({name:'notes_blocks',arguments:{id,offset,limit:500,expectedFingerprint:fingerprint}},undefined,{timeout:90000});
  if(result.isError){const diag=result.content?.find(c=>c.type==='text'&&c.text.startsWith('Request ID: '));console.log(JSON.stringify({readSucceeded:false,diagnostic:diag?.text||'Unavailable',noteWrites:0}));process.exitCode=1;break;}
  const page=JSON.parse(result.content[0].text);
  if(fingerprint&&page.fingerprint!==fingerprint)throw new Error('Note changed while reading pages; discard this inventory');
  fingerprint=page.fingerprint;rows.push(...page.blocks);
  if(!page.hasMore){console.log(JSON.stringify({readSucceeded:true,toolCount:tools.length,structuralSchema:schema.includes('imageToText'),combinedReadBlockCount:state.blockInventory.total,boundReadConsistency:page.readConsistency,blockCount:rows.length,kinds:rows.reduce((a,r)=>(a[r.kind]=(a[r.kind]||0)+1,a),{}),nativeIdCount:rows.filter(r=>r.nativeBlockId===r.blockId).length,imageReplacementCount:rows.filter(r=>r.capabilities?.imageToText).length,noteWrites:0}));break;}
  if(page.nextOffset<=offset)throw new Error('Invalid inventory page cursor');offset=page.nextOffset;
 }
 }
}finally{await client.close();}
