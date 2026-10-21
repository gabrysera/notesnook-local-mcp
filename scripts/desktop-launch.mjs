import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {prepareSnapshot,profileDirectory} from './runtime-snapshot.mjs';
if(process.platform!=='linux'||process.arch!=='x64'){process.stderr.write('This experimental package supports Linux x64 only.\n');process.exit(1);}
try{
 const source=fileURLToPath(new URL('./',import.meta.url)),profile=profileDirectory();
 const root=process.env.NODE_ENV==='test'&&process.env.NOTESNOOK_ISOLATED_OFFLINE==='1'&&process.env.NOTESNOOK_RUNTIME_ROOT?process.env.NOTESNOOK_RUNTIME_ROOT:path.join(path.dirname(profile),'runtimes');
 if(!path.isAbsolute(root))throw new Error('Runtime directory must be absolute');
 const snapshot=await prepareSnapshot(source,root),runtime=path.join(snapshot.path,'runtime');
 const child=spawn(path.join(runtime,'tooling/node_modules/node/bin/node'),['--no-global-search-paths',path.join(runtime,'node_modules/tsx/dist/cli.mjs'),path.join(runtime,'src/stdio.ts')],{cwd:runtime,stdio:'inherit',env:{...process.env,NODE_ENV:process.env.NOTESNOOK_ISOLATED_OFFLINE==='1'?process.env.NODE_ENV:'production',NOTESNOOK_RUNTIME_MODE:'persistent-snapshot',NOTESNOOK_RUNTIME_VERSION:snapshot.version,NOTESNOOK_RUNTIME_ROOT:root,NOTESNOOK_SOURCE_PLUGIN_ROOT:source}});
 child.on('error',()=>{process.stderr.write('Notesnook runtime could not start; account data was not reset.\n');process.exit(1);});
 child.on('exit',code=>process.exit(code??1));for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
}catch{process.stderr.write('Notesnook runtime preparation failed. Check local disk and permissions; do not reset the account.\n');process.exit(1);}
