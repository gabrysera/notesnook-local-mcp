// Status only: no account unlock, note database or sync.
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const config=JSON.parse(execFileSync('/usr/lib/chatgpt/resources/codex',['mcp','list','--json'],{encoding:'utf8',stdio:['ignore','pipe','ignore']})).find(c=>c.name==='notesnook-desktop'&&c.enabled);
if(!config)throw new Error('Plugin MCP not discovered');
const t=config.transport,client=new Client({name:'notesnook-connection-status-check',version:'1'});
try{await client.connect(new StdioClientTransport({command:t.command,args:t.args,cwd:t.cwd,env:t.env||{},stderr:'pipe'}));const result=await client.callTool({name:'notes_status',arguments:process.argv.includes('--runtime-inventory')?{includeRuntimeInventory:true}:{}});console.log(JSON.stringify(result));}finally{await client.close();}
