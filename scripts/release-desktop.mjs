// Preparation only: never overwrites an installed package or touches a profile.
import {mkdir,readFile,writeFile,stat,rename} from 'node:fs/promises';
import path from 'node:path';
import {projectRoot,checkRuntime,runNode} from './project-runtime.mjs';
import {sourceIdentity,packageIdentity} from './build-identity.mjs';
import {writeDelivery} from './delivery.mjs';
checkRuntime();
const identity=await sourceIdentity(),pkg=JSON.parse(await readFile(path.join(projectRoot,'package.json'),'utf8'));
const destination=process.argv[2]||path.join(projectRoot,'artifacts','build-'+pkg.version+'-'+identity.sourceDigest.slice(0,12));
if(!path.isAbsolute(destination)||path.relative(projectRoot,destination).startsWith('..'))throw Error('BUILD_DESTINATION_MUST_BE_INSIDE_PROJECT');
try{await stat(destination);throw Error('RELEASE_DESTINATION_EXISTS');}catch(e){if(e.code!=='ENOENT')throw e;}
await mkdir(destination,{recursive:true});
const record={version:pkg.version,...identity,state:'verifying-source',package:path.join(destination,'plugins/notesnook-desktop-local'),createdAt:new Date().toISOString()};
async function save(){const file=path.join(destination,'RELEASE.json');await writeFile(file+'.tmp',JSON.stringify(record,null,2)+'\n');await rename(file+'.tmp',file);}
await save();
try{
 runNode(['scripts/project.mjs','verify']);
 if((await sourceIdentity()).sourceDigest!==identity.sourceDigest)throw Error('SOURCE_CHANGED_AFTER_VERIFICATION');
 record.state='building';await save();
 runNode(['scripts/build-desktop.mjs'],{NOTESNOOK_DESKTOP_BUILD_ROOT:destination});
 record.state='verifying-package';await save();
 // Tests that support package mode use the generated runtime; the remainder are source/infrastructure regressions.
 runNode(['scripts/project.mjs','test'],{NOTESNOOK_TEST_DESKTOP_PACKAGE:record.package});
 const built=JSON.parse(await readFile(path.join(record.package,'BUILD.json'),'utf8'));
 if(built.sourceDigest!==identity.sourceDigest||(await sourceIdentity()).sourceDigest!==identity.sourceDigest)throw Error('BUILD_SOURCE_IDENTITY_MISMATCH');
 record.packageDigest=await packageIdentity(record.package);record.buildId=built.buildId;
 await writeDelivery(destination,{...record,state:'verified'});
 if((await sourceIdentity()).sourceDigest!==identity.sourceDigest)throw Error('SOURCE_CHANGED_DURING_DELIVERY');
 record.state='verified';await save();
 console.log(JSON.stringify({releaseRecord:path.join(destination,'RELEASE.json'),...record}));
}catch(e){record.state='failed';record.failure='RELEASE_VERIFICATION_FAILED';await save();throw e;}
