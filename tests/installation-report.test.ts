import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {installationReport} from '../scripts/install-desktop.mjs';

const success={ready:true,phase:'verified',installed:true,installationState:'confirmed',packageVerified:true,runtimeVerified:true,version:'0.1.41',buildId:'0.1.41-'+'a'.repeat(16)};
const script=fileURLToPath(new URL('../scripts/install-desktop.mjs',import.meta.url)),execute=promisify(execFile);

test('support report omits paths, account metadata and arbitrary nested host output',()=>{
 const result={...success,installedPath:'/home/PRIVATE_USER/cache',setupScript:'/PRIVATE/setup.sh',PRIVATE_TOKEN:'secret',runtime:{account:'PRIVATE_ACCOUNT',notebookTitles:['PRIVATE_NOTE'],env:{TOKEN:'PRIVATE_TOKEN'}},environment:{checks:[{id:'bundled-node',state:'passed',hint:'/PRIVATE_PATH raw log'},{id:'private-check',state:'failed',hint:'PRIVATE_TOKEN'}]}};
 const report=installationReport(result,'verify'),json=JSON.stringify(report);
 assert.equal(report.outcome,'passed');assert.equal(report.command,'verify');assert.equal(report.identity.buildId,success.buildId);
 assert.deepEqual(report.checks,[{id:'bundled-node',label:'Bundled Node',state:'passed'}]);
 for(const value of ['PRIVATE','secret','installedPath','setupScript','"env":'])assert(!json.includes(value));
 assert.equal(report.privacy.account,'not-opened');assert.equal(report.privacy.sync,'not-run');
});

test('failed runtime acceptance retains confirmed installation without suggesting account reset',()=>{
 const report=installationReport({...success,ready:false,runtimeVerified:false,phase:'verify-runtime',code:'INSTALL_RUNTIME_START_FAILED'},'verify');
 assert.equal(report.code,'INSTALL_RUNTIME_START_FAILED');assert.equal(report.installation.installed,true);assert.equal(report.installation.state,'confirmed');assert.equal(report.installation.runtimeVerified,false);
 assert(report.nextSteps[0].includes('Preserve the account'));assert.equal(report.outcome,'failed');
});

test('uncertain host changes stay unconfirmed with explicit recovery guidance',()=>{
 const report=installationReport({ready:false,installed:null,installationState:'unconfirmed',marketplaceRegistered:null,phase:'install-plugin',code:'INSTALL_PLUGIN_ADD_FAILED'},'install');
 assert.equal(report.installation.installed,null);assert.equal(report.installation.state,'unconfirmed');
 assert(report.nextSteps.some(s=>s.includes('Installation is unconfirmed')));assert(report.nextSteps.some(s=>s.includes('Source registration is unconfirmed')));
});

test('raw errors and invalid identity, phase and check fields cannot enter the report',()=>{
 const report=installationReport({ready:false,code:'INSTALL_PRIVATE_TOKEN',version:'/PRIVATE',buildId:'0.1.41-PRIVATE',phase:'/PRIVATE',installationState:'PRIVATE',environment:{checks:[{id:'sqlite-native',state:'PRIVATE',hint:'PRIVATE'}]}},'PRIVATE');
 assert.equal(report.code,'INSTALL_VERIFICATION_FAILED');assert.equal(report.phase,'unknown');assert.equal(report.command,'unknown');assert.deepEqual(report.identity,{});assert.deepEqual(report.checks,[]);assert(!JSON.stringify(report).includes('PRIVATE'));
});

test('delivery integrity failures have actionable fixed guidance',()=>{
 const report=installationReport({ready:false,phase:'verify-package',code:'DELIVERY_SUPPORT_CHANGED',installed:false,installationState:'not-run'},'check');
 assert.equal(report.code,'DELIVERY_SUPPORT_CHANGED');assert(report.nextSteps[0].includes('complete verified package'));
});

test('success guidance distinguishes check, install and actual new-connection verification',()=>{
 assert(installationReport({...success,phase:'checked'},'check').nextSteps[0].includes('Account and keyring state remain unverified'));
 assert(installationReport({...success,phase:'installed'},'install').nextSteps[0].includes('--verify'));
 assert(installationReport(success,'verify').nextSteps[0].includes('Refresh existing connections'));
});

test('CLI reports a package failure as pure JSON with a failing exit code and no private path',async()=>{
 await assert.rejects(execute(process.execPath,[script,'--check','--report']),error=>{
  const e=error as any,report=JSON.parse(e.stdout);assert.equal(e.code,1);assert.equal(e.stderr,'');assert.equal(report.outcome,'failed');assert.equal(report.phase,'verify-package');assert(!e.stdout.includes(process.cwd()));return true;
 });
});

test('CLI rejects ambiguous modes, duplicate options and help combined with actions before execution',async()=>{
 for(const args of [['--verify','--json','--report'],['--check','--report','--report'],['--check','--install','--report'],['--help','--install'],['--report']]){
  await assert.rejects(execute(process.execPath,[script,...args]),error=>{const e=error as any;assert.equal(e.code,2);assert.equal(e.stdout,'');return true;});
 }
 const help=await execute(process.execPath,[script,'--help']);assert(help.stdout.includes('--report'));
});
