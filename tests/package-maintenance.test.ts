import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {inventoryRuntimes} from '../scripts/runtime-inventory.mjs';
import {officialRuntimeArtifact} from '../scripts/desktop-package-policy.mjs';
test('production artifact policy excludes built tests without excluding legitimate APIs or licenses',()=>{
 for(const name of ['dist/cjs/utils/__tests__','dist/cjs/api/x.test.js','dist/esm/y.spec.mjs.map'])assert.equal(officialRuntimeArtifact(name),false);
 for(const name of ['dist/cjs/content-types/index.js','dist/types/index.d.ts','dist/cjs/test.js','LICENSE','test-api/index.js'])assert.equal(officialRuntimeArtifact(name),true);
});
test('runtime inventory protects current, visible, incomplete and unknown entries and performs no deletion',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'nn-inventory-')),proc=await mkdtemp(path.join(tmpdir(),'nn-proc-inventory-')),id='0.1.30-1234567890abcdef',dir=path.join(root,id);
 await mkdir(path.join(dir,'runtime/src'),{recursive:true});await writeFile(path.join(dir,'RUNTIME_READY.json'),JSON.stringify({id,version:'0.1.30',digest:'1234567890abcdef'}));await writeFile(path.join(dir,'runtime/src/stdio.ts'),'synthetic runtime');await writeFile(path.join(root,'current.json'),JSON.stringify({id}));
 await mkdir(path.join(proc,'123'));await writeFile(path.join(proc,'123/cmdline'),path.join(dir,'runtime/src/stdio.ts')+'\0PRIVATE_ARG_NEVER_PRINT\0');
 await mkdir(path.join(root,'.preparing-fixture'));await symlink('/tmp',path.join(root,'external-link'));
 const before=await readFile(path.join(root,'current.json'));const result=await inventoryRuntimes(root,{procRoot:proc});
 assert.equal(result.snapshots[0].protection,'current');assert.deepEqual(result.snapshots[0].visiblePids,[123]);assert.equal(result.unknown.length,2);assert.equal(result.cleanupSupported,false);assert(!JSON.stringify(result).includes('PRIVATE_ARG_NEVER_PRINT'));assert.deepEqual(await readFile(path.join(root,'current.json')),before);
 const unknown=await inventoryRuntimes(root,{procRoot:path.join(proc,'absent')});assert.equal(unknown.processScanComplete,false);assert.equal(unknown.cleanupSupported,false);
});
