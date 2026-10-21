import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access,realpath,readFile,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyDelivery,pluginName,marketplaceName} from './delivery.mjs';
import {preflight} from './desktop-preflight.mjs';
import {packageIdentity} from './package-identity.mjs';
import {probeInstalledRuntime} from './installed-runtime-check.mjs';
const execute=promisify(execFile),selector=pluginName+'@'+marketplaceName;

export async function findHostCli(env=process.env){
 const candidates=env.NOTESNOOK_CODEX_BIN?[env.NOTESNOOK_CODEX_BIN]:[
  ...(env.PATH||'').split(path.delimiter).filter(p=>path.isAbsolute(p)).map(p=>path.join(p,'codex')),
  '/usr/lib/chatgpt/resources/codex','/usr/lib/codex/resources/codex'
 ];
 for(const file of candidates){if(!path.isAbsolute(file))continue;try{await access(file,constants.X_OK);if((await stat(file)).isFile())return file;}catch{}}
 return null;
}
async function sameDirectory(a,b){try{return await realpath(a)===await realpath(b);}catch{return false;}}
async function hostRequest(cli,args,{root,env,run},code){
 try{const response=await run(cli,args,{cwd:root,env:{...env},timeout:120000,maxBuffer:1024*1024,encoding:'utf8'});return JSON.parse(response.stdout);}
 catch{throw Error(code);}
}
export async function verifyInstalledCache(installedPath,d){
 try{
  const actual=JSON.parse(await readFile(path.join(installedPath,'plugin.json'),'utf8'));
  const build=JSON.parse(await readFile(path.join(installedPath,'BUILD.json'),'utf8'));
  if(actual.name!==pluginName||actual.version!==d.version||build.buildId!==d.buildId||build.sourceDigest!==d.sourceDigest||await packageIdentity(installedPath)!==d.packageDigest)throw Error();
 }catch{throw Error('INSTALL_CACHE_MISMATCH');}
}
function failed(result,e){
 result.ready=false;
 result.code=/^(INSTALL|DELIVERY)_[A-Z_]+$/.test(e?.message)?e.message:'INSTALL_VERIFICATION_FAILED';
 return result;
}

export async function installDesktop(root,{install=false,env=process.env,run=execute,check=preflight,platform=process.platform,arch=process.arch}={}){
 const result={ready:false,installed:false,installationState:'not-run',marketplaceRegistered:false,phase:'verify-package',account:'not-opened',sync:'not-run'};
 try{
  if(platform!=='linux'||arch!=='x64')throw Error('INSTALL_PLATFORM_UNSUPPORTED');
  const verified=await verifyDelivery(root),d=verified.descriptor;
  result.version=d.version;result.buildId=d.buildId;result.packageVerified=true;
  result.phase='check-environment';result.environment=await check(verified.packageRoot,{env});
  const cli=await findHostCli(env);result.hostCliFound=!!cli;
  if(!result.environment.ready){result.code='INSTALL_DEPENDENCIES_MISSING';return result;}
  if(!cli){result.code='INSTALL_HOST_CLI_MISSING';return result;}
  result.ready=true;result.phase='checked';
  if(!install)return result; // No host invocation or configuration write in check mode.
  const host=(args,code)=>hostRequest(cli,args,{root:verified.root,env,run},code);
  result.phase='inspect-marketplace';
  const listed=await host(['plugin','marketplace','list','--json'],'INSTALL_HOST_QUERY_FAILED');
  if(!Array.isArray(listed?.marketplaces)||listed.marketplaces.some(m=>typeof m?.name!=='string'||typeof m?.root!=='string'))throw Error('INSTALL_HOST_QUERY_FAILED');
  const matching=listed.marketplaces.filter(m=>m.name===marketplaceName);
  for(const market of matching)if(!await sameDirectory(market.root,verified.root))throw Error('INSTALL_MARKETPLACE_CONFLICT');
  // A repo-scoped source may be visible only while cwd is this delivery root.
  // Explicit registration persists it; same-path add is idempotent in the host.
  result.phase='register-marketplace';result.marketplaceRegistered=null;
  const added=await host(['plugin','marketplace','add',verified.root,'--json'],'INSTALL_MARKETPLACE_ADD_FAILED');
  result.marketplaceRegistered=true;
  if(added?.marketplaceName!==marketplaceName||!await sameDirectory(added?.installedRoot,verified.root))throw Error('INSTALL_HOST_RESPONSE_INVALID');
  await verifyDelivery(verified.root);
  result.phase='install-plugin';
  result.installed=null;result.installationState='unconfirmed';
  const installed=await host(['plugin','add',selector,'--json'],'INSTALL_PLUGIN_ADD_FAILED');
  if(installed?.pluginId!==selector||installed?.version!==d.version||typeof installed?.installedPath!=='string'||!path.isAbsolute(installed.installedPath))throw Error('INSTALL_HOST_RESPONSE_INVALID');
  await verifyInstalledCache(installed.installedPath,d);
  result.installed=true;result.installationState='confirmed';
  result.installedPath=installed.installedPath;result.setupScript=path.join(installed.installedPath,'setup-local.sh');
  result.phase='installed';return result;
 }catch(e){
  return failed(result,e);
 }
}

export async function verifyInstalledDesktop(root,{env=process.env,run=execute,probe=probeInstalledRuntime,...options}={}){
 const result={...await installDesktop(root,{...options,env,run,install:false}),runtimeVerified:false,verificationState:'not-run'};
 if(!result.ready)return result;
 try{
  const {descriptor:d}=await verifyDelivery(root);
  const {runtime}=await verifyRegisteredDesktop(await realpath(root),d,{env,run,probe,onPhase:(phase,cache)=>{
   result.phase=phase;
   if(phase==='verify-runtime'){result.installed=true;result.installationState='confirmed';result.installedPath=cache;result.verificationState='unconfirmed';}
  }});
  result.runtime=runtime;result.runtimeVerified=true;result.verificationState='confirmed';result.phase='verified';
  return result;
 }catch(e){result.verificationState='failed';return failed(result,e);}
}

// For the existing fixed marketplace: verify against its current package without
// registering another source. No account unlock or sync is performed.
export async function inspectRegisteredDesktop(root,d,{env=process.env,run=execute,onPhase=()=>{}}={}){
 const cli=await findHostCli(env);if(!cli)throw Error('INSTALL_HOST_CLI_MISSING');
 onPhase('inspect-mcp');
 const listed=await hostRequest(cli,['mcp','list','--json'],{root,env,run},'INSTALL_HOST_QUERY_FAILED');
 if(!Array.isArray(listed))throw Error('INSTALL_HOST_QUERY_FAILED');
 const matches=listed.filter(c=>c?.name==='notesnook-desktop');
 if(!matches.length)throw Error('INSTALL_MCP_NOT_FOUND');
 if(matches.length!==1)throw Error('INSTALL_MCP_CONFIG_INVALID');
 const c=matches[0],t=c.transport;
 if(c.enabled!==true)throw Error('INSTALL_MCP_DISABLED');
 if(t?.type!=='stdio'||!Array.isArray(t.args)||t.args.length!==1||typeof t.args[0]!=='string'||!path.isAbsolute(t.args[0])||path.basename(t.args[0])!=='launch.mjs')throw Error('INSTALL_MCP_CONFIG_INVALID');
 const cache=path.dirname(t.args[0]);
 if(t.command!==path.join(cache,'runtime/tooling/node_modules/node/bin/node')||t.cwd!==cache||(t.env!=null&&(typeof t.env!=='object'||Array.isArray(t.env)||Object.values(t.env).some(v=>typeof v!=='string'))))throw Error('INSTALL_MCP_CONFIG_INVALID');
 onPhase('verify-installed-cache',cache);await verifyInstalledCache(cache,d);
 return {installedPath:cache,transport:t};
}
export async function verifyRegisteredDesktop(root,d,{env=process.env,run=execute,probe=probeInstalledRuntime,onPhase=()=>{}}={}){
 const {installedPath:cache,transport:t}=await inspectRegisteredDesktop(root,d,{env,run,onPhase});
 onPhase('verify-runtime',cache);
 const runtime=await probe(cache,t,{env});
 if(runtime.pluginVersion!==d.version||runtime.buildId!==d.buildId||runtime.sourceDigest!==d.sourceDigest)throw Error('INSTALL_RUNTIME_VERSION_MISMATCH');
 return {installedPath:cache,runtime};
}

const hints={
 INSTALL_PLATFORM_UNSUPPORTED:'Only Linux x64 is supported.',
 INSTALL_DEPENDENCIES_MISSING:'Install the missing system dependencies listed in preflight, then retry.',
 INSTALL_HOST_CLI_MISSING:'Host CLI not found. Install a desktop host supporting local plugins, or set NOTESNOOK_CODEX_BIN to its absolute CLI path.',
 INSTALL_MARKETPLACE_CONFLICT:'A source with this name already points elsewhere and was preserved. Use the original activation/rollback workflow on this computer. New computers can use this delivery directory.',
 INSTALL_HOST_QUERY_FAILED:'Cannot read host configuration. Check the host version and plugin CLI support.',
 INSTALL_MARKETPLACE_ADD_FAILED:'Source registration is unconfirmed. Check host sources before retrying; do not create duplicates.',
 INSTALL_PLUGIN_ADD_FAILED:'Plugin installation is unconfirmed. The registered source was preserved. Retry from the same directory.',
 INSTALL_HOST_RESPONSE_INVALID:'Unexpected host response format or version. Check the host plugin list.',
 INSTALL_CACHE_MISMATCH:'The installed cache differs from this delivery or is incomplete. Check the delivery directory and host installation; preserve existing data.',
 INSTALL_MCP_NOT_FOUND:'The host did not discover the Notesnook connection. Install from this delivery directory first.',
 INSTALL_MCP_DISABLED:'The Notesnook connection is disabled. Enable it in the host and verify again.',
 INSTALL_MCP_CONFIG_INVALID:'The host connection does not point to the expected bundled entry point. Check local plugin configuration; do not run unknown commands.',
 INSTALL_RUNTIME_START_FAILED:'The new connection failed to start or respond in time. Check disk space, directory permissions and host state. Preserve the account and existing locks before retrying.',
 INSTALL_RUNTIME_TOOLS_MISMATCH:'Actual tools differ from the package contract. Check the plugin version and installation integrity.',
 INSTALL_RUNTIME_STATUS_INVALID:'The status tool did not return the expected read-only runtime state. Connection verification failed.',
 INSTALL_RUNTIME_VERSION_MISMATCH:'The new connection version or build differs from the delivery. Check the host installation version.'
};
// Fixed projection for support: never spread host output, paths, env or raw errors.
const reportChecks={
 platform:'Linux x64 platform', 'bundled-node':'Bundled Node', 'python-libsecret':'Python3 and libsecret',
 flock:'Profile lock utility', 'sqlite-native':'Bundled SQLite', 'session-bus':'Desktop session bus', 'keyring-session':'System keyring not verified'
};
const reportPhases=new Set(['verify-package','check-environment','checked','inspect-marketplace','register-marketplace','install-plugin','installed','inspect-mcp','verify-installed-cache','verify-runtime','verified']);
const deliveryCodes=new Set(['DELIVERY_PATH_INVALID','DELIVERY_RECORD_INVALID','DELIVERY_RELEASE_NOT_VERIFIED','DELIVERY_SUPPORT_CHANGED','DELIVERY_PACKAGE_CHANGED','DELIVERY_BUILD_MISMATCH','DELIVERY_MARKETPLACE_CHANGED','DELIVERY_MARKETPLACE_INVALID']);
const packageHint='Delivery files are missing, changed or unreadable. Obtain the complete verified package again.';
export function installationReport(result,command){
 const ready=result.ready===true,code=ready?'OK':Object.hasOwn(hints,result.code)||deliveryCodes.has(result.code)?result.code:'INSTALL_VERIFICATION_FAILED';
 const checks=[];
 for(const [id,label] of Object.entries(reportChecks)){
  const check=result.environment?.checks?.find?.(c=>c?.id===id);
  if(check&&['passed','failed','warning'].includes(check.state))checks.push({id,label,state:check.state});
 }
 const identity={};
 if(typeof result.version==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(result.version))identity.version=result.version;
 if(typeof result.buildId==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}-[a-f0-9]{16}$/.test(result.buildId))identity.buildId=result.buildId;
 const steps=[];
 if(!ready)steps.push(hints[code]||packageHint);
 if(result.installed===null)steps.push('Installation is unconfirmed. Check the host plugin list before retrying from the same directory; preserve account data.');
 if(result.marketplaceRegistered===null)steps.push('Source registration is unconfirmed. Check the host source list first.');
 if(ready&&command==='check')steps.push('After preflight passes, install from the same directory. Account and keyring state remain unverified.');
 if(ready&&command==='install')steps.push('Run install.sh --verify for a new connection, then use local setup to sign in and authorize access.');
 if(ready&&command==='verify')steps.push('Only a new connection was verified. Refresh existing connections or start a new chat, then check the version.');
 return {reportVersion:1,command:['check','install','verify'].includes(command)?command:'unknown',outcome:ready?'passed':'failed',
  phase:reportPhases.has(result.phase)?result.phase:'unknown',code,identity,
  installation:{state:['not-run','unconfirmed','confirmed'].includes(result.installationState)?result.installationState:'unknown',
   installed:result.installed===true?true:result.installed===false?false:null,packageVerified:result.packageVerified===true,runtimeVerified:result.runtimeVerified===true},
  checks,nextSteps:steps,privacy:{account:'not-opened',sync:'not-run',paths:'omitted',credentials:'not-collected'},
  meaning:'Exports installation stages and fixed diagnostic fields only. Local paths, accounts, environment variables, raw responses and notes are omitted. Preflight and connection checks do not verify account access, authorization or official synchronization.'};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help'){
  console.log('Usage: sh ./install.sh --check [--json]    Check only; no registration or installation\n       sh ./install.sh --install [--json]  Check, register local source and install\n       sh ./install.sh --verify [--json]   Verify tools and build through a new host connection\nVerification requests only tool discovery and notes_status, without sign-in or synchronization. Startup maintains local runtime snapshots.\nUse --report instead of --json for a diagnostic report without local paths or account details. Redirect it outside the delivery directory. The selected action still runs.\nKeep the complete delivery at a permanent path. Sign in through local setup after installation.');
 }else if(args.filter(a=>['--check','--install','--verify'].includes(a)).length!==1||args.some(a=>!['--check','--install','--verify','--json','--report'].includes(a))||args.length!==new Set(args).size||(args.includes('--json')&&args.includes('--report'))){
  process.stderr.write('Use exactly one of --check, --install or --verify. --json and --report are mutually exclusive; do not repeat options. See --help.\n');process.exitCode=2;
 }else{
  const root=path.dirname(fileURLToPath(import.meta.url));
  const result=await (args.includes('--verify')?verifyInstalledDesktop(root):installDesktop(root,{install:args.includes('--install')}));
  if(args.includes('--report'))console.log(JSON.stringify(installationReport(result,args.includes('--verify')?'verify':args.includes('--install')?'install':'check'),null,2));
  else if(args.includes('--json'))console.log(JSON.stringify(result,null,2));
  else if(result.ready){
   console.log(result.runtimeVerified?'Connection verified: '+result.runtime.pluginVersion+', '+result.runtime.toolCount+' tools, build '+result.runtime.buildId+'. Only a new connection was verified; refresh existing chats separately.':result.installed?'Installation complete. Run sh ./install.sh --verify to check a new connection. No account sign-in or note synchronization was performed.':'Preflight passed. Run sh ./install.sh --install to install. Keyring and sign-in state remain unverified.');
   if(result.setupScript)console.log('Local setup: '+result.setupScript);
   for(const c of result.environment?.checks||[])if(c.state==='warning')console.log('Hint: '+c.hint);
  }else{
   console.error((args.includes('--verify')?'Connection verification failed: ':'Installation incomplete: ')+result.code+' ('+result.phase+')');
   console.error(hints[result.code]||'Delivery files are missing, changed or unreadable. Obtain the complete verified package again.');
   if(result.installed===true)console.error('Package contents were verified. Failed runtime verification does not mean account data was lost.');
   for(const c of result.environment?.checks||[])if(c.state==='failed')console.error(c.hint);
   if(result.marketplaceRegistered===null)console.error('Source registration is unconfirmed. Check the host source list first.');
   else if(result.marketplaceRegistered)console.error('The source is registered and was preserved. A retry will check the same source.');
  }
  if(!result.ready)process.exitCode=1;
 }
}
