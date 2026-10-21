import {cp,readFile,writeFile,rename,lstat,realpath} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageIdentity} from './package-identity.mjs';

export const pluginName='notesnook-desktop-local',marketplaceName='notesnook-desktop-lab';
const packagePath='plugins/'+pluginName;
const supportFiles=['install-desktop.mjs','installed-runtime-check.mjs','delivery.mjs','package-identity.mjs','desktop-preflight.mjs','install.sh','INSTALL.md','README.md','PRIVACY.md','LICENSE','THIRD_PARTY_NOTICES.md'];
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const json=async file=>JSON.parse(await readFile(file,'utf8'));
async function regular(file,directory=false){const s=await lstat(file);if(s.isSymbolicLink()||!(directory?s.isDirectory():s.isFile()))throw Error('DELIVERY_PATH_INVALID');}

export async function writeDelivery(root,release){
 root=path.resolve(root);
 if(release.state!=='verified'||path.resolve(release.package)!==path.join(root,packagePath)||!digest(release.packageDigest))throw Error('DELIVERY_REQUIRES_VERIFIED_RELEASE');
 if(await packageIdentity(release.package)!==release.packageDigest)throw Error('DELIVERY_PACKAGE_CHANGED');
 const source=path.dirname(fileURLToPath(import.meta.url));
 for(const file of supportFiles){
  const input=file==='install.sh'?'desktop-install.sh':file==='INSTALL.md'?'../docs/linux-delivery.md':file==='README.md'?'../docs/binary-readme.md':['README.md','PRIVACY.md','LICENSE','THIRD_PARTY_NOTICES.md'].includes(file)?'../'+file:file;
  await cp(path.join(source,input),path.join(root,file));
 }
 const files={};for(const name of supportFiles)files[name]=sha(await readFile(path.join(root,name)));
 const marketplaceDigest=sha(await readFile(path.join(root,'.agents/plugins/marketplace.json')));
 const descriptor={deliveryVersion:1,state:'verified',name:pluginName,marketplace:marketplaceName,version:release.version,platform:'linux',arch:'x64',buildId:release.buildId,sourceDigest:release.sourceDigest,package:packagePath,packageDigest:release.packageDigest,marketplaceDigest,supportFiles:files};
 const temporary=path.join(root,'.DELIVERY-'+randomUUID()+'.tmp');
 await writeFile(temporary,JSON.stringify(descriptor,null,2)+'\n');await rename(temporary,path.join(root,'DELIVERY.json'));
 return descriptor;
}

export async function verifyDelivery(directory){
 const root=await realpath(directory),d=await json(path.join(root,'DELIVERY.json'));
 if(d.deliveryVersion!==1||d.state!=='verified'||d.name!==pluginName||d.marketplace!==marketplaceName||d.platform!=='linux'||d.arch!=='x64'||d.package!==packagePath||!/^\d+\.\d+\.\d+$/.test(d.version)||!digest(d.sourceDigest)||!digest(d.packageDigest)||d.buildId!==d.version+'-'+d.sourceDigest.slice(0,16))throw Error('DELIVERY_RECORD_INVALID');
 const release=await json(path.join(root,'RELEASE.json'));
 if(release.state!=='verified'||release.version!==d.version||release.sourceDigest!==d.sourceDigest||release.packageDigest!==d.packageDigest||release.buildId!==d.buildId)throw Error('DELIVERY_RELEASE_NOT_VERIFIED');
 if(!d.supportFiles||Object.keys(d.supportFiles).sort().join('\0')!==[...supportFiles].sort().join('\0'))throw Error('DELIVERY_RECORD_INVALID');
 for(const name of supportFiles){
  await regular(path.join(root,name));
  if(!digest(d.supportFiles[name])||sha(await readFile(path.join(root,name)))!==d.supportFiles[name])throw Error('DELIVERY_SUPPORT_CHANGED');
 }
 const pkg=path.join(root,packagePath);await regular(path.join(root,'plugins'),true);await regular(pkg,true);
 if(await packageIdentity(pkg)!==d.packageDigest)throw Error('DELIVERY_PACKAGE_CHANGED');
 const manifest=await json(path.join(pkg,'plugin.json')),build=await json(path.join(pkg,'BUILD.json'));
 if(manifest.name!==d.name||manifest.version!==d.version||build.buildId!==d.buildId||build.sourceDigest!==d.sourceDigest||build.platform!=='linux'||build.arch!=='x64')throw Error('DELIVERY_BUILD_MISMATCH');
 const catalogBytes=await readFile(path.join(root,'.agents/plugins/marketplace.json'));
 if(!digest(d.marketplaceDigest)||sha(catalogBytes)!==d.marketplaceDigest)throw Error('DELIVERY_MARKETPLACE_CHANGED');
 const catalog=JSON.parse(catalogBytes.toString());
 if(catalog.name!==d.marketplace||!Array.isArray(catalog.plugins)||catalog.plugins.length!==1||catalog.plugins[0].name!==d.name||catalog.plugins[0].source?.source!=='local'||catalog.plugins[0].source?.path!=='./'+packagePath)throw Error('DELIVERY_MARKETPLACE_INVALID');
 return {root,packageRoot:pkg,descriptor:d};
}
