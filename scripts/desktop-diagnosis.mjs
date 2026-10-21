// Local support report: metadata and fixed projections only. No account unlock,
// core database, raw environment, logs, host responses or credentials in output.
import {readFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageIdentity} from './package-identity.mjs';
import {preflight} from './desktop-preflight.mjs';
import {inspectRegisteredDesktop} from './install-desktop.mjs';
import {probeInstalledRuntime} from './installed-runtime-check.mjs';
import {profileDirectory} from './runtime-snapshot.mjs';
import {runtimeStorageHint} from './runtime-inventory.mjs';

const descriptions={
 REFERENCE_PACKAGE_OK:['Reference package','Version and build identity are readable. The installed cache will be compared against the complete package digest.'],
 REFERENCE_PACKAGE_INVALID:['Reference package','The package is missing, changed or has an invalid identity. Check the complete package and preserve the account profile.'],
 PLATFORM_UNSUPPORTED:['Platform','Only Linux x64 is supported.'],
 BUNDLED_NODE_OK:['Bundled Node','Bundled Node is executable.'],BUNDLED_NODE_FAILED:['Bundled Node','Check the complete package and Linux runtime libraries.'],
 LIBSECRET_OK:['libsecret','Python3 and libsecret can load. The system keyring was not accessed.'],LIBSECRET_FAILED:['libsecret','Install Python3 and libsecret system dependencies, then retry.'],
 FLOCK_OK:['Profile lock utility','Linux flock is executable.'],FLOCK_FAILED:['Profile lock utility','Install flock from util-linux. Preserve existing locks.'],
 SQLITE_OK:['Bundled SQLite','Bundled SQLite loaded in memory. The account database was not opened.'],SQLITE_FAILED:['Bundled SQLite','Check package integrity and runtime libraries. Do not rebuild the package with system Node.'],
 BUS_OK:['Desktop session bus','A socket owned by this user was found. Secret Service and unlock state were not verified.'],BUS_UNCONFIRMED:['Desktop session bus','Run in a signed-in desktop session and check the existing keyring service.'],
 KEYRING_NOT_CHECKED:['Keyring unlock state','The keyring was not accessed or unlocked. Verify through local setup if needed; preserve the original key.'],
 ENVIRONMENT_CHECK_FAILED:['System dependencies','Dependency checks did not complete. Check the package and local execution environment.'],
 INSTALLED_CACHE_OK:['Host installation cache','Launch configuration is valid and the cache matches the complete reference package digest.'],
 INSTALL_HOST_CLI_MISSING:['Host installation cache','Host CLI not found. Check the desktop host or NOTESNOOK_CODEX_BIN.'],
 INSTALL_HOST_QUERY_FAILED:['Host installation cache','Cannot read host configuration. Check the host version and plugin CLI support.'],
 INSTALL_MCP_NOT_FOUND:['Host installation cache','The host did not discover this connection. Check the source, then install or enable the plugin.'],
 INSTALL_MCP_DISABLED:['Host installation cache','The connection is disabled. Enable it in the host and check again.'],
 INSTALL_MCP_CONFIG_INVALID:['Host installation cache','Unexpected launch configuration. Preserve the account and do not execute unknown launch commands.'],
 INSTALL_CACHE_MISMATCH:['Host installation cache','The installed cache differs from the reference package. Check the version and source; repair through the original upgrade workflow.'],
 HOST_CHECK_FAILED:['Host installation cache','Host checks did not complete. Check the source and CLI; do not reset the account.'],
 HOST_CHECK_BLOCKED:['Host installation cache','Reference package checks failed. Verify the complete package before comparing the host cache.'],
 CONNECTION_NOT_CHECKED:['New connection','Add --verify-connection to check actual tools and build identity. Existing chats still need refreshing.'],
 CONNECTION_BLOCKED:['New connection','Resolve package, runtime or host cache issues before checking a new connection.'],
 CONNECTION_OK:['New connection','The actual tool contract and build match the reference package. Only tool discovery and notes_status were called. Existing chats still need refreshing.'],
 INSTALL_RUNTIME_START_FAILED:['New connection','The new connection did not respond. Check disk space, permissions and host state. Preserve the account and unknown locks.'],
 INSTALL_RUNTIME_TOOLS_MISMATCH:['New connection','The actual tool contract differs from the package. Check installation integrity and refresh the connection.'],
 INSTALL_RUNTIME_STATUS_INVALID:['New connection','The status response does not meet read-only verification requirements. Preserve the profile and check the connection version.'],
 INSTALL_RUNTIME_VERSION_MISMATCH:['New connection','The running build differs from the reference. Check the installed version, then refresh the connection or start a new chat.'],
 PROFILE_PRESENT:['Profile markers','Salt and encrypted storage were found. Only file metadata was checked; keys, sign-in and authorization were not verified.'],
 PROFILE_NOT_INITIALIZED:['Profile markers','Encrypted profile markers were not found. Check the original data path before using setup. Diagnostic logs do not imply an initialized account.'],
 PROFILE_INCOMPLETE:['Profile markers','Profile markers are incomplete or unexpected. Keep original data and keys, close related setup sessions, and check paths and recovery records.'],
 PROFILE_METADATA_UNAVAILABLE:['Profile markers','Profile metadata could not be checked safely. Preserve original data; do not follow unexpected links or reset the account.'],
 PROFILE_RESTORE_INCOMPLETE:['Profile markers','An incomplete restore marker was found. Preserve the failed copy and retry into another new directory. Do not manually remove the marker.'],
 RUNTIME_STORAGE_UNAVAILABLE:['Runtime storage','Runtime storage could not be checked. Check mounts and data directory permissions.'],
 RUNTIME_SNAPSHOTS_OK:['Runtime snapshots','The snapshot count is below the warning threshold. Account content was not scanned.'],
 RUNTIME_SNAPSHOTS_ACCUMULATING:['Runtime snapshots','Runtime snapshots are accumulating. Review them and preserve rollback options before approving cleanup. Nothing is deleted automatically.'],
 RUNTIME_FREE_SPACE_OK:['Available runtime storage','Available runtime storage is above the 5 GiB warning threshold. This may differ from the project filesystem.'],
 RUNTIME_FILESYSTEM_LOW_SPACE:['Available runtime storage','Runtime storage has less than 5 GiB available. Check capacity and backups; preserve accounts, recovery history and active snapshots.'],
 RUNTIME_FREE_SPACE_UNKNOWN:['Available runtime storage','Free space is unknown. Unknown space must not be treated as sufficient.'],
 TUNNEL_NOT_REQUESTED:['Optional tunnel','Not checked. Optional diagnostic adapters can query existing services and local health endpoints.'],
 TUNNEL_NOT_APPLICABLE:['Optional tunnel','Tunnel checks are not configured for this entry point. The local stdio plugin does not require a tunnel.'],
 TUNNEL_NOT_CONFIGURED:['Optional tunnel','No tunnel configuration was found. The local stdio plugin does not require a tunnel.'],
 TUNNEL_OK:['Optional tunnel','The existing service is active and local health/readiness checks passed. Remote client connectivity and version agreement are not verified.'],
 TUNNEL_STOPPED:['Optional tunnel','The existing service is stopped. Review whether that optional connection is needed before using its service workflow.'],
 TUNNEL_NOT_READY:['Optional tunnel','Health/readiness checks failed. Check the network and existing service; do not regenerate credentials.'],
 TUNNEL_CHECK_FAILED:['Optional tunnel','Tunnel state is unconfirmed. Check the user service and local health endpoints; do not reset accounts or credentials.']
};
const identity=value=>value&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value.version)&&/^[a-f0-9]{64}$/.test(value.sourceDigest)&&value.buildId===value.version+'-'+value.sourceDigest.slice(0,16)?{version:value.version,buildId:value.buildId,sourceDigest:value.sourceDigest}:null;
const number=value=>Number.isSafeInteger(value)&&value>=0?value:null;
async function metadata(file){try{const s=await lstat(file);return s;}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function json(file){const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.size>65536)throw Error();return JSON.parse(await readFile(file,'utf8'));}
async function profileCode(dir){
 const s=await metadata(dir);if(!s)return 'PROFILE_NOT_INITIALIZED';
 if(!s.isDirectory()||s.isSymbolicLink())return 'PROFILE_METADATA_UNAVAILABLE';
 if(await metadata(path.join(dir,'.restore-incomplete')))return 'PROFILE_RESTORE_INCOMPLETE';
 const salt=await metadata(path.join(dir,'salt')),storage=await metadata(path.join(dir,'storage.enc'));
 if(!salt&&!storage)return 'PROFILE_NOT_INITIALIZED';
 return salt?.isFile()&&!salt.isSymbolicLink()&&salt.size===32&&storage?.isFile()&&!storage.isSymbolicLink()&&storage.size>=28?'PROFILE_PRESENT':'PROFILE_INCOMPLETE';
}
export async function desktopDiagnosis(packageRoot,{env=process.env,workingRoot=packageRoot,verifyConnection=false,includeTunnel=false,tunnelStatus,check=preflight,inspect=inspectRegisteredDesktop,probe=probeInstalledRuntime,storage=runtimeStorageHint,run}={}){
 const checks=[],report={reportVersion:1,outcome:'failed',mode:verifyConnection?'new-connection':'static',reference:null,connection:null,checks,privacy:{account:'not-opened',keyring:'not-accessed',sync:'not-run',profile:'metadata-only',paths:'omitted',credentials:'not-collected'}};
 const add=(id,state,code,details)=>{const [label,hint]=descriptions[code];checks.push({id,label,state,code,hint,...(details?{details}:{} )});};
 let expected,environmentReady=false,installed,effectiveEnv=env;
 try{
  const manifest=await json(path.join(packageRoot,'plugin.json')),build=await json(path.join(packageRoot,'BUILD.json')),ref=identity({...build,version:manifest.version});
  if(manifest.name!=='notesnook-desktop-local'||!ref||build.platform!=='linux'||build.arch!=='x64')throw Error();
  expected={...ref,packageDigest:await packageIdentity(packageRoot)};report.reference=ref;add('reference-package','passed','REFERENCE_PACKAGE_OK');
 }catch{add('reference-package','failed','REFERENCE_PACKAGE_INVALID');}
 if(expected)try{
  const environment=await check(packageRoot,{env});environmentReady=environment.ready===true&&['platform','bundled-node','python-libsecret','flock','sqlite-native'].every(id=>environment.checks?.some(c=>c?.id===id&&c.state==='passed'));
  const fixed=[['platform','PLATFORM_UNSUPPORTED',null],['bundled-node','BUNDLED_NODE_FAILED','BUNDLED_NODE_OK'],['python-libsecret','LIBSECRET_FAILED','LIBSECRET_OK'],['flock','FLOCK_FAILED','FLOCK_OK'],['sqlite-native','SQLITE_FAILED','SQLITE_OK'],['session-bus','BUS_UNCONFIRMED','BUS_OK']];
  for(const [id,failed,passed] of fixed){const item=environment.checks?.find(c=>c?.id===id);if(id==='platform'&&item?.state==='passed')continue;if(!item)continue;const ok=item.state==='passed';add(id,ok?'passed':item.state==='failed'?'failed':'warning',ok?passed:failed);}
  if(!environmentReady&&!checks.some(c=>c.state==='failed'))add('environment','failed','ENVIRONMENT_CHECK_FAILED');
 }catch{add('environment','failed','ENVIRONMENT_CHECK_FAILED');}
 add('keyring-session','not-checked','KEYRING_NOT_CHECKED');
 if(expected)try{
  installed=await inspect(workingRoot,expected,{env,...(run?{run}:{})});effectiveEnv={...env,...installed.transport.env};add('installed-cache','passed','INSTALLED_CACHE_OK');
 }catch(e){const known=new Set(['INSTALL_HOST_CLI_MISSING','INSTALL_HOST_QUERY_FAILED','INSTALL_MCP_NOT_FOUND','INSTALL_MCP_DISABLED','INSTALL_MCP_CONFIG_INVALID','INSTALL_CACHE_MISMATCH']);add('installed-cache','failed',known.has(e?.message)?e.message:'HOST_CHECK_FAILED');}
 else add('installed-cache','not-checked','HOST_CHECK_BLOCKED');
 if(verifyConnection&&installed&&environmentReady)try{
  const r=await probe(installed.installedPath,installed.transport,{env,timeoutMs:30000});
  if(!identity({...r,version:r.pluginVersion})||r.pluginVersion!==expected.version||r.buildId!==expected.buildId||r.sourceDigest!==expected.sourceDigest)throw Error('INSTALL_RUNTIME_VERSION_MISMATCH');
  if(!Number.isSafeInteger(r.toolCount)||r.toolCount<1||r.toolCount>10000||r.runtimeMode!=='persistent-snapshot'||r.accountSession!=='not-checked'||r.sync!=='not-run')throw Error('INSTALL_RUNTIME_STATUS_INVALID');
  report.connection={version:r.pluginVersion,buildId:r.buildId,sourceDigest:r.sourceDigest,toolCount:r.toolCount,runtimeMode:'persistent-snapshot'};add('new-connection','passed','CONNECTION_OK');
 }catch(e){const known=new Set(['INSTALL_RUNTIME_START_FAILED','INSTALL_RUNTIME_TOOLS_MISMATCH','INSTALL_RUNTIME_STATUS_INVALID','INSTALL_RUNTIME_VERSION_MISMATCH']);add('new-connection','failed',known.has(e?.message)?e.message:'INSTALL_RUNTIME_START_FAILED');}
 else add('new-connection','not-checked',verifyConnection?'CONNECTION_BLOCKED':'CONNECTION_NOT_CHECKED');
 let profile;
 try{profile=profileDirectory(effectiveEnv);const code=await profileCode(profile);add('profile',code==='PROFILE_PRESENT'?'passed':code==='PROFILE_RESTORE_INCOMPLETE'?'failed':'warning',code);}catch{add('profile','warning','PROFILE_METADATA_UNAVAILABLE');}
 try{
  if(!profile)throw Error();const hint=await storage(path.join(path.dirname(profile),'runtimes')),count=number(hint.snapshotDirectoryCount),free=number(hint.filesystemAvailableBytes);
  if(!['available','not-created'].includes(hint.state)||count===null)throw Error();
  add('runtime-snapshots',count>3?'warning':'passed',count>3?'RUNTIME_SNAPSHOTS_ACCUMULATING':'RUNTIME_SNAPSHOTS_OK',{snapshotDirectoryCount:count});
  add('runtime-space',free===null?'not-checked':free<5*1024**3?'warning':'passed',free===null?'RUNTIME_FREE_SPACE_UNKNOWN':free<5*1024**3?'RUNTIME_FILESYSTEM_LOW_SPACE':'RUNTIME_FREE_SPACE_OK',{filesystemAvailableBytes:free});
 }catch{add('runtime-storage','warning','RUNTIME_STORAGE_UNAVAILABLE');}
 if(includeTunnel&&tunnelStatus)try{
  const h=await tunnelStatus();
  if(h?.configured===false)add('private-tunnel','not-applicable','TUNNEL_NOT_CONFIGURED');
  else if(!h||['active','healthy','ready'].some(k=>typeof h[k]!=='boolean'))throw Error();
  else add('private-tunnel',h.active&&h.healthy&&h.ready?'passed':'warning',!h.active?'TUNNEL_STOPPED':h.healthy&&h.ready?'TUNNEL_OK':'TUNNEL_NOT_READY');
 }catch{add('private-tunnel','warning','TUNNEL_CHECK_FAILED');}
 else add('private-tunnel',tunnelStatus?'not-checked':'not-applicable',tunnelStatus?'TUNNEL_NOT_REQUESTED':'TUNNEL_NOT_APPLICABLE');
 report.outcome=checks.some(c=>c.state==='failed')?'failed':checks.some(c=>c.state==='warning')?'warning':'passed';
 report.meaning='This report covers local conditions, package identity and selected connection checks only. It does not verify keyring unlock, account sign-in, authorization, official synchronization or remote clients. Check existing chat versions separately.';
 return report;
}
export function formatDiagnosis(report){
 const states={passed:'passed',failed:'failed',warning:'warning','not-checked':'not checked','not-applicable':'not applicable'};
 return ['Notesnook local diagnostics ('+(report.mode==='new-connection'?'with new connection verification':'static checks')+')','Result: '+states[report.outcome],...(report.reference?['Reference version: '+report.reference.version+' · '+report.reference.buildId]:[]),...report.checks.map(c=>'['+states[c.state]+'] '+c.label+' ('+c.code+')'+(c.details?.snapshotDirectoryCount!==undefined?' '+c.details.snapshotDirectoryCount+' snapshots':c.details?.filesystemAvailableBytes!=null?' '+(c.details.filesystemAvailableBytes/1024**3).toFixed(2)+'GiB':'')+'\n  '+c.hint),'Scope: no keyring access or unlock, account database access, or synchronization. Local paths, credentials and raw logs are omitted.',report.meaning].join('\n');
}
export async function diagnosisCli(packageRoot,options={}){
 const args=process.argv.slice(2),allowed=['--json','--verify-connection',...(options.tunnelStatus?['--include-tunnel']:[])];
 if(args.length===1&&args[0]==='--help'){
  console.log('Usage: sh diagnose.sh [--json] [--verify-connection]'+(options.tunnelStatus?' [--include-tunnel]':'')+'\nBy default, checks package, host configuration, profile markers and runtime storage without starting MCP, accessing the keyring or synchronizing.\n--verify-connection starts a new MCP connection and requests only tool discovery and notes_status. It maintains runtime snapshots and diagnostic logs.\n'+(options.tunnelStatus?'--include-tunnel queries only an existing optional service and local health endpoints; it does not start or repair services.\n':'')+'Unverified keyring, account and sync state are marked explicitly. This does not refresh existing chats.');return;
 }
 if(new Set(args).size!==args.length||args.some(a=>!allowed.includes(a))){console.error('Invalid arguments. See --help.');process.exitCode=2;return;}
 const report=await desktopDiagnosis(packageRoot,{...options,verifyConnection:args.includes('--verify-connection'),includeTunnel:args.includes('--include-tunnel')});
 console.log(args.includes('--json')?JSON.stringify(report,null,2):formatDiagnosis(report));if(report.outcome==='failed')process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await diagnosisCli(path.dirname(fileURLToPath(import.meta.url)));
