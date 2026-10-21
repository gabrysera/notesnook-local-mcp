// Read-only host checks: never open a profile, contact Notesnook or unlock keyring.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stat,access} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);
export async function preflight(root,{platform=process.platform,arch=process.arch,env=process.env,uid=process.getuid?.(),run=execute,inspect=stat,checkAccess=access}={}){
 const checks=[];
 const add=(id,state,hint)=>checks.push({id,state,hint});
 if(platform!=='linux'||arch!=='x64')return {ready:false,checks:[{id:'platform',state:'failed',hint:'Only Linux x64 is supported.'}],account:'not-opened',sync:'not-run'};
 add('platform','passed','Linux x64。');
 async function command(id,file,args,hint){try{await run(file,args,{timeout:10000,maxBuffer:16384,env:{...env},encoding:'utf8'});add(id,'passed',hint);}catch{add(id,'failed',hint);}}
 const runtime=path.join(root,'runtime'),node=path.join(runtime,'tooling/node_modules/node/bin/node');
 await command('bundled-node',node,['--version'],'The bundled Node must be executable. Check package integrity and Linux runtime libraries if it fails.');
 await command('python-libsecret','/usr/bin/python3',['-c','import ctypes, ctypes.util; p=ctypes.util.find_library("secret-1"); assert p; ctypes.CDLL(p)'],'Requires /usr/bin/python3 and libsecret-1. On Debian/Kali, install python3 and libsecret-1-0.');
 try{await checkAccess('/usr/bin/flock',constants.X_OK);add('flock','passed','The profile lock utility is executable.');}catch{add('flock','failed','Requires /usr/bin/flock, provided by util-linux on Debian/Kali.');}
 // Use the packaged resolver; only a disposable in-memory SQLite database is opened.
 const probe='const {createRequire}=await import("node:module");const r=createRequire(process.argv[1]);const Database=r("better-sqlite3-multiple-ciphers");const db=new Database(":memory:");db.prepare("select 1").get();db.close();';
 await command('sqlite-native',node,['--no-global-search-paths','--input-type=module','-e',probe,path.join(runtime,'vendor/notesnook/packages/core/package.json')],'The bundled native SQLite module must load. Check package integrity and Linux runtime libraries if it fails.');
 const explicit=env.DBUS_SESSION_BUS_ADDRESS;
 let bus=explicit?undefined:typeof uid==='number'?`/run/user/${uid}/bus`:undefined;
 if(explicit){const match=/^unix:path=([^,;]+)$/.exec(explicit);bus=match?.[1];}
 if(bus){try{const s=await inspect(bus);if(!s.isSocket()||s.uid!==uid)throw new Error();add('session-bus','passed','A session bus socket owned by this user was found. Secret Service availability and unlock state were not checked.');}catch{add('session-bus','warning','A usable session bus could not be confirmed. Run in a signed-in desktop session and check the keyring service.');}}
 else add('session-bus','warning','The session bus address could not be confirmed by a read-only socket check. No bus connection or environment change was made.');
 add('keyring-session','warning','The system keyring was not accessed or unlocked. Initial setup requires an available, unlocked Secret Service, such as GNOME Keyring.');
 return {ready:!checks.some(c=>c.state==='failed'),checks,meaning:'ready means the checked static dependencies passed. It does not verify sign-in, keyring access or synchronization.',account:'not-opened',sync:'not-run'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=path.dirname(fileURLToPath(import.meta.url));
 const result=await preflight(root);console.log(JSON.stringify(result,null,2));process.exitCode=result.ready?0:1;
}
