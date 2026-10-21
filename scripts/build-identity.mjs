import {readdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {projectRoot} from './project-runtime.mjs';
export {packageIdentity} from './package-identity.mjs';
// Source/config inputs, never .local, accounts, environment, or credentials.
export async function sourceIdentity(root=projectRoot){
 const files=[];
 async function walk(relative){for(const e of await readdir(path.join(root,relative),{withFileTypes:true})){const name=path.posix.join(relative,e.name);if(e.isDirectory()&&!['__pycache__','node_modules','.local'].includes(e.name))await walk(name);else if(e.isFile()&&!/\.(?:pyc|log)$/.test(e.name))files.push(name);}}
 for(const dir of ['src','scripts','plugin-source','patches','tests'])await walk(dir);
 files.push('package.json','package-lock.json','docs/linux-install.md');
 // Historical source trees predate the installer guide.
 try{await readFile(path.join(root,'docs/linux-delivery.md'));files.push('docs/linux-delivery.md');}catch(e){if(e.code!=='ENOENT')throw e;}
 for(const name of ['README.md','PRIVACY.md','LICENSE','THIRD_PARTY_NOTICES.md','docs/profile-backup.md','docs/limitations.md','docs/diagnosis.md','docs/binary-readme.md']){try{await readFile(path.join(root,name));files.push(name);}catch(e){if(e.code!=='ENOENT')throw e;}}
 try{await walk('third-party');}catch(e){if(e.code!=='ENOENT')throw e;}
 const hash=createHash('sha256');
 for(const file of files.sort()){hash.update(file+'\0');hash.update(await readFile(path.join(root,file)));hash.update('\0');}
 return {algorithm:'sha256',sourceDigest:hash.digest('hex'),sourceFiles:files.length};
}
