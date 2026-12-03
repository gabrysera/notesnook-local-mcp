import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {projectRoot,projectNode,requireProjectNode,checkRuntime,runNode} from './project-runtime.mjs';
const action=process.argv[2]??'verify',args=process.argv.slice(3);
const tests=async()=>args.length?args:(await readdir(new URL('../tests/',import.meta.url))).filter(n=>n.endsWith('.test.ts')).sort().map(n=>'tests/'+n);
try{
 if(action==='--help'||action==='-h'){console.log('Usage: node scripts/project.mjs doctor|check|test|verify|probe|login|status|run|profile\nProfile maintenance supports --help. In a clean checkout run sh scripts/setup.sh --check, then --prepare.');process.exit(0);}
 if(!['doctor','check','verify','test','probe','login','status','run','profile'].includes(action)){process.stderr.write('Unknown command. See node scripts/project.mjs --help.\n');process.exit(2);}
 if(action==='doctor'){
  const {developmentStatus,printDevelopmentStatus}=await import('./developer-setup.mjs');const status=await developmentStatus(projectRoot);
  printDevelopmentStatus(status,args.includes('--json'));process.exit(status.runtimeReady?0:1);
 }
 // Missing or incompatible project Node must be explained before spawning it.
 requireProjectNode();
 if(realpathSync(process.execPath)!==realpathSync(projectNode)){const r=spawnSync(projectNode,[fileURLToPath(import.meta.url),...process.argv.slice(2)],{stdio:'inherit',env:process.env});if(r.error)throw Error('PROJECT_NODE_UNAVAILABLE: Cannot start project Node. Run sh scripts/setup.sh --check.');process.exit(r.status??1);}
 checkRuntime();
 if(action==='check'||action==='verify')runNode(['node_modules/typescript/bin/tsc','--noEmit']);
 if(action==='test'||action==='verify')runNode(['node_modules/tsx/dist/cli.mjs','--test',...await tests()]);
 if(action==='verify'){
  for(const file of await readdir(new URL('./',import.meta.url))){if(file.endsWith('.mjs'))runNode(['--check','scripts/'+file]);}
  const syntax=spawnSync('python3',['-c',"import ast,pathlib; [ast.parse(p.read_text(),filename=str(p)) for p in pathlib.Path('scripts').glob('*.py')]"],{cwd:projectRoot,stdio:'inherit'});if(syntax.status!==0)throw Error('PYTHON_SYNTAX_FAILED');
  for(const file of (await readdir(new URL('../tests/',import.meta.url))).filter(n=>n.endsWith('_test.py'))){const r=spawnSync('python3',['tests/'+file],{cwd:projectRoot,stdio:'inherit'});if(r.status!==0)throw Error('PYTHON_TESTS_FAILED');}
 }
 if(action==='probe')runNode(['node_modules/tsx/dist/cli.mjs','src/probe.ts']);
 if(action==='login')runNode(['node_modules/tsx/dist/cli.mjs','src/desktop-login.ts'],{NODE_ENV:'production'});
 if(action==='status')runNode(['node_modules/tsx/dist/cli.mjs','src/local-status.ts'],{NODE_ENV:'production'});
 if(action==='run'){if(!args.length)throw Error('Usage: npm run run -- path/to/script.ts [args]');runNode(['node_modules/tsx/dist/cli.mjs',...args],{NODE_ENV:'production'});}
 if(action==='profile')runNode(['node_modules/tsx/dist/cli.mjs','src/profile-maintenance.ts',...args]);
}catch(e){process.stderr.write(e.message+'\n');process.exitCode=1;}
