// Read-only verification through the host-resolved plugin MCP transport.
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const cli=process.env.CODEX_CLI_PATH || '/usr/lib/chatgpt/resources/codex';
const configs=JSON.parse(execFileSync(cli,['mcp','list','--json'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}));
const config=configs.find(c=>c.name==='notesnook-desktop');
if(!config?.enabled)throw new Error('Plugin MCP not discovered');
const t=config.transport,client=new Client({name:'notesnook-local-read-only-diagnostic',version:'1'});
const transport=new StdioClientTransport({command:t.command,args:t.args,cwd:t.cwd,env:t.env||{},stderr:'pipe'});
try{
 await client.connect(transport);
 const tools=(await client.listTools()).tools;
 const r=await client.callTool({name:'notes_notebooks',arguments:{}},undefined,{timeout:90000});
 if(r.isError){console.log(JSON.stringify({readSucceeded:false,toolCount:tools.length}));process.exitCode=1;}
 else{const rows=JSON.parse(r.content[0].text);console.log(JSON.stringify({readSucceeded:true,toolCount:tools.length,authorizedEntries:rows.length,nestedEntries:rows.filter(n=>n.depth>0).length,examples:rows.filter(n=>n.path?.length>1).slice(0,4).map(n=>n.path.map(p=>p.title).join(' / ')),noteWrites:0}));}
}finally{await client.close();}
