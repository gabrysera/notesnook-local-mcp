import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
test('interactive desktop bootstrap selects official hosts even without production launcher env',async()=>{
 const bundle=process.env.NOTESNOOK_TEST_DESKTOP_PACKAGE;
 const base=bundle?path.join(bundle,'runtime'):root;
 const code=`await import('./src/desktop-environment.ts');const {hosts}=await import('./vendor/notesnook/packages/core/dist/cjs/utils/constants.js');console.log(JSON.stringify(hosts));`;
 for(const inherited of [undefined,'development']){
  const env={...process.env};if(inherited)env.NODE_ENV=inherited;else delete env.NODE_ENV;
  const {stdout}=await promisify(execFile)(process.execPath,['--import','./node_modules/tsx/dist/loader.mjs','--input-type=module','-e',code],{cwd:base,env,timeout:10000});
  const hosts=JSON.parse(stdout.trim());
  assert.equal(hosts.API_HOST,'https://api.notesnook.com');assert.equal(hosts.AUTH_HOST,'https://auth.streetwriters.co');
  assert(Object.values(hosts).every(v=>typeof v==='string'&&!v.includes('localhost')));
 }
});
