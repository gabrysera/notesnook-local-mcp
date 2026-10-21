// Read-only maintenance inventory. Never unlocks a profile or deletes snapshots.
import {readdir,readFile,lstat,statfs} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {profileDirectory} from './runtime-snapshot.mjs';
const snapshotPattern=/^\d+\.\d+\.\d+-[a-f0-9]{16}$/;
async function size(dir){let bytes=0,allocatedBytes=0,files=0,links=0;for(const entry of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name),st=await lstat(file);if(st.isSymbolicLink()){links++;continue;}if(st.isDirectory()){const sub=await size(file);bytes+=sub.bytes;allocatedBytes+=sub.allocatedBytes;files+=sub.files;links+=sub.links;}else if(st.isFile()){bytes+=st.size;allocatedBytes+=st.blocks*512;files++;}}return {bytes,allocatedBytes,files,links};}
async function json(file){const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size>16384)throw new Error('Invalid inventory metadata');return JSON.parse(await readFile(file,'utf8'));}
async function rootExists(root){
 if(!path.isAbsolute(root))throw new Error('Runtime inventory requires an absolute directory');
 try{const st=await lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||(process.getuid&&st.uid!==process.getuid()))throw new Error('Unverifiable runtime root');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
export async function runtimeStorageHint(root,{filesystem=statfs}={}){
 const exists=await rootExists(root),entries=exists?await readdir(root,{withFileTypes:true}):[];
 let freeBytes=null;try{const fs=await filesystem(exists?root:path.dirname(root));freeBytes=fs.bavail*fs.bsize;}catch{}
 const snapshotDirectoryCount=entries.filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&snapshotPattern.test(e.name)).length;
 const warnings=[];if(snapshotDirectoryCount>3)warnings.push('RUNTIME_SNAPSHOTS_ACCUMULATING');if(freeBytes!==null&&freeBytes<5*1024**3)warnings.push('RUNTIME_FILESYSTEM_LOW_SPACE');
 return {state:exists?'available':'not-created',snapshotDirectoryCount,filesystemAvailableBytes:freeBytes,warningThresholds:{snapshotCountAbove:3,freeBytesBelow:5*1024**3},warnings,automaticCleanup:false,detailsRequest:{tool:'notes_status',includeRuntimeInventory:true},sizeMeaning:'Free space belongs to the runtime filesystem, not necessarily the project disk. This lightweight check does not sum snapshot sizes or inspect account data.'};
}
export async function inventoryRuntimes(root,{procRoot='/proc',runningId}={}){
 const exists=await rootExists(root);
 let current=null;try{current=await json(path.join(root,'current.json'));}catch{}
 const snapshots=[],unknown=[];
 const entries=exists?await readdir(root,{withFileTypes:true}):[];
 for(const entry of entries){if(entry.name==='current.json')continue;
  const dir=path.join(root,entry.name);if(!entry.isDirectory()||entry.isSymbolicLink()){unknown.push({name:entry.name,reason:'unrecognized-entry-retain'});continue;}
  try{const marker=await json(path.join(dir,'RUNTIME_READY.json'));if(!snapshotPattern.test(entry.name)||marker.id!==entry.name||marker.id!==marker.version+'-'+marker.digest)throw new Error();
   snapshots.push({id:marker.id,version:marker.version,...await size(dir),current:current?.id===marker.id,running:runningId===marker.id,visiblePids:[]});
  }catch{unknown.push({name:entry.name,reason:'incomplete-or-unverifiable-retain'});}
 }
 let processScanComplete=true;
 try{for(const entry of await readdir(procRoot)){if(!/^\d+$/.test(entry))continue;try{
   const dir=path.join(procRoot,entry),st=await lstat(dir);if(process.getuid&&st.uid!==process.getuid())continue;
   const args=(await readFile(path.join(dir,'cmdline'),'utf8')).split('\0');
   for(const snapshot of snapshots){const dir=path.join(root,snapshot.id),prefix=dir+path.sep;if(args.some(arg=>arg===dir||arg.startsWith(prefix)))snapshot.visiblePids.push(Number(entry));}
  }catch(e){if(!['ENOENT','ESRCH'].includes(e.code))processScanComplete=false;}}
 }catch{processScanComplete=false;}
 snapshots.sort((a,b)=>b.version.localeCompare(a.version,undefined,{numeric:true})||a.id.localeCompare(b.id));
 const recentVersions=new Set([...new Set(snapshots.map(s=>s.version))].slice(0,2));
 for(const snapshot of snapshots)snapshot.protection=snapshot.current?'current':snapshot.running?'calling-runtime':snapshot.visiblePids.length?'visible-process':recentVersions.has(snapshot.version)?'recent-version':'retain-pending-review';
 const pointerVerified=snapshots.some(s=>s.current&&(!current.version||current.version===s.version));
 const blockedReasons=[];if(!pointerVerified)blockedReasons.push('CURRENT_POINTER_UNVERIFIED');if(!processScanComplete)blockedReasons.push('PROCESS_SCAN_INCOMPLETE');if(unknown.length)blockedReasons.push('UNKNOWN_ENTRIES_RETAINED');
 const candidates=blockedReasons.length?[]:snapshots.filter(s=>s.protection==='retain-pending-review').map(s=>({id:s.id,version:s.version,logicalBytes:s.bytes,allocatedBytes:s.allocatedBytes,reason:'no-visible-reference-manual-review-required'}));
 return {snapshots,unknown,totalBytes:snapshots.reduce((n,s)=>n+s.bytes,0),totalAllocatedBytes:snapshots.reduce((n,s)=>n+s.allocatedBytes,0),currentPointerVerified:pointerVerified,processScanComplete,cleanupSupported:false,cleanupPreview:{kind:'runtime-snapshot-review',executionSupported:false,confirmationRequired:true,revalidateBeforeDeletion:true,blockedReasons,candidates,estimatedAllocatedBytes:candidates.reduce((n,s)=>n+s.allocatedBytes,0),retention:'Keep current, calling runtime, visible-process snapshots and the two newest distinct versions. Unknown/incomplete entries are retained; an uncertain scan suppresses all candidates.'},sizeMeaning:'Logical bytes and allocated file blocks are different; directory metadata, shared extents and concurrent changes mean actual reclaimed disk space may differ. No account/recovery-history files are scanned.',policy:'Read-only. No visible PID is not proof of inactivity: different namespaces or permissions may hide processes. Candidates require manual review and explicit approval; no deletion function or executable cleanup plan is provided.'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=process.argv[2]||path.join(path.dirname(profileDirectory()),'runtimes');
 console.log(JSON.stringify(await inventoryRuntimes(root),null,2));
}
