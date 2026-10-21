// Explicit note scope, host-resolved read-only calls. Never log content, tokens or signed URLs.
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const id=process.argv[2];if(!/^[a-f0-9]{24}$/i.test(id||''))throw new Error('Provide one explicit note ID');
const config=JSON.parse(execFileSync('/usr/lib/chatgpt/resources/codex',['mcp','list','--json'],{encoding:'utf8',stdio:['ignore','pipe','ignore']})).find(c=>c.name==='notesnook-desktop'&&c.enabled);
if(!config)throw new Error('Plugin MCP not discovered');
const client=new Client({name:'notesnook-readonly-image-diagnostic',version:'1'}),t=config.transport;
async function call(name,args){const r=await client.callTool({name,arguments:args},undefined,{timeout:90000});if(r.isError){const diag=r.content?.find(c=>c.type==='text'&&c.text.startsWith('Request ID: '));console.log(JSON.stringify({tool:name,succeeded:false,diagnostic:diag?.text||'Unavailable',noteWrites:0}));return null;}return r;}
try{
 await client.connect(new StdioClientTransport({command:t.command,args:t.args,cwd:t.cwd,env:t.env||{},stderr:'pipe'}));
 const status=await call('notes_status',{});if(status)console.log(JSON.stringify({version:JSON.parse(status.content[0].text).pluginVersion}));
 const read=await call('notes_read',{id});if(!read){process.exitCode=1;}else{
 const note=JSON.parse(read.content[0].text),refs=note.imageRefs||[];let successes=0;
 for(const [index,ref] of refs.slice(0,2).entries()){
  const result=await call('notes_image',{id,attachmentId:ref.hash});if(!result){process.exitCode=1;break;}
  const image=result.content.find(c=>c.type==='image');if(!image)throw new Error('Expected actual MCP image');successes++;
  console.log(JSON.stringify({imageIndex:index,succeeded:true,mimeType:image.mimeType,bytes:Buffer.from(image.data,'base64').length}));
 }
 console.log(JSON.stringify({imageReferences:refs.length,tested:successes,noteWrites:0,previews:0}));
 }
}finally{await client.close();}
