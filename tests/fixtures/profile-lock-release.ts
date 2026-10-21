import {writeFile,readFile,unlink,rename,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {acquireProfileLock as sourceAcquire} from '../../src/profile-lock.js';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const acquire:typeof sourceAcquire=bundle?(await import(pathToFileURL(path.join(bundle,'runtime/src/profile-lock.ts')).href)).acquireProfileLock:sourceAcquire;
const [dir,mode]=process.argv.slice(2),lock=await acquire(dir),ownerFile=path.join(dir,'process.lock/owner.json');
const owner=JSON.parse(await readFile(ownerFile,'utf8'));
if(mode==='corrupt')await writeFile(ownerFile,'retained corrupt owner');
else if(mode==='token')await writeFile(ownerFile,JSON.stringify({...owner,token:'another-owner'}));
else if(mode==='missing')await unlink(ownerFile);
else if(mode==='extra')await writeFile(path.join(dir,'process.lock/keep'),'retained unknown file');
else if(mode==='replaced'){
 await rename(path.join(dir,'process.lock'),path.join(dir,'original-lock'));
 await mkdir(path.join(dir,'process.lock'));await writeFile(ownerFile,JSON.stringify(owner));
}
const results=await Promise.allSettled([lock.release(),lock.release()]);
process.stdout.write(JSON.stringify(results.map(r=>r.status==='fulfilled'?{status:r.status}:{status:r.status,code:r.reason.code||'UNCLASSIFIED'}))+'\n');
// No forced exit: the process must drain naturally after releasing its helper.
