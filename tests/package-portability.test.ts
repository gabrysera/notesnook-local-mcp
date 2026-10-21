import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {normalizePackagePermissions} from '../scripts/package-permissions.mjs';
import {packageIdentity} from '../scripts/package-identity.mjs';
const execute=promisify(execFile);

test('a package built from group-writable files survives ordinary GNU tar extraction with the same full integrity digest',async t=>{
 const base=await mkdtemp(path.join(tmpdir(),'nn-portable-modes-'));t.after(()=>rm(base,{recursive:true,force:true}));
 const root=path.join(base,'package'),out=path.join(base,'extracted'),archive=path.join(base,'package.tar.gz');
 await mkdir(root);await mkdir(out);await writeFile(path.join(root,'payload'),'synthetic package');await chmod(path.join(root,'payload'),0o664);
 await writeFile(path.join(root,'launch.sh'),'#!/bin/sh\nprintf portable',{mode:0o775});await chmod(path.join(root,'launch.sh'),0o775);
 await normalizePackagePermissions(root);const expected=await packageIdentity(root);
 const archiver=fileURLToPath(new URL('../scripts/delivery-archive.py',import.meta.url));
 await execute('python3',[archiver,'pack',root,archive,'package']);
 await execute('/bin/sh',['-c','umask 022; exec tar -xzf "$1" -C "$2"','package-portability',archive,out]);
 const extracted=path.join(out,'package');assert.equal(await packageIdentity(extracted),expected);
 assert.equal((await execute(path.join(extracted,'launch.sh'))).stdout,'portable');
 await chmod(path.join(extracted,'payload'),0o666);assert.notEqual(await packageIdentity(extracted),expected);
});
