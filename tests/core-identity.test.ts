import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,mkdir,appendFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectRoot} from '../scripts/project-runtime.mjs';
import {officialCorePin,officialCoreDigest,assertOfficialCoreIdentity} from '../src/official-core-identity.mjs';
const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
const root=bundle?path.join(bundle,'runtime'):projectRoot;
const identity=bundle?await import(pathToFileURL(path.join(root,'src/official-core-identity.mjs')).href):{officialCorePin,officialCoreDigest,assertOfficialCoreIdentity};

test('the loaded core artifact matches the exact verified revision, independently of its version string',async()=>{
 const official=path.join(root,'vendor/notesnook/packages/core');
 assert.deepEqual(identity.assertOfficialCoreIdentity(official),officialCorePin);
 assert.equal(identity.officialCoreDigest(official),officialCorePin.artifactDigest);
 if(bundle){const build=JSON.parse(await readFile(path.join(bundle,'BUILD.json'),'utf8'));assert.deepEqual(build.officialCore,officialCorePin);assert.equal(build.officialCoreCommit,officialCorePin.commit);}
});

test('same-version changed sync code is refused before a profile can be opened',async()=>{
 const official=path.join(root,'vendor/notesnook/packages/core'),copy=await mkdtemp(path.join(tmpdir(),'nn-core-identity-'));
 await mkdir(path.join(copy,'dist'));await cp(path.join(official,'package.json'),path.join(copy,'package.json'));
 await cp(path.join(official,'dist/cjs'),path.join(copy,'dist/cjs'),{recursive:true});
 assert.deepEqual(identity.assertOfficialCoreIdentity(copy),officialCorePin);
 await appendFile(path.join(copy,'dist/cjs/api/sync/merger.js'),'\n// synthetic same-version replacement\n');
 assert.equal(JSON.parse(await readFile(path.join(copy,'package.json'),'utf8')).version,officialCorePin.version);
 assert.throws(()=>identity.assertOfficialCoreIdentity(copy),(e:any)=>e.code==='CORE_IDENTITY_UNSUPPORTED'&&!e.message.includes(copy));
});
