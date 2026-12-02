import {officialCorePin,assertOfficialCoreIdentity} from '../src/official-core-identity.mjs';
import {sourceIdentity} from './build-identity.mjs';
import {checkRuntime} from './project-runtime.mjs';
import {normalizePackagePermissions} from './package-permissions.mjs';
// Linux x64 feasibility package. Copies only installed runtime dependency closures.
import {officialRuntimeArtifact} from './desktop-package-policy.mjs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { builtinModules } from 'node:module';
import { readFile, writeFile, mkdir, cp, realpath, access, symlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
checkRuntime();
assertOfficialCoreIdentity();
const identity=await sourceIdentity();
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ts = createRequire(path.join(root, 'package.json'))('typescript');
if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('This proof package is built only for linux-x64');
const market = process.env.NOTESNOOK_DESKTOP_BUILD_ROOT || path.join(root, 'desktop-marketplace');
contained(market);
const target = path.join(market, 'plugins', 'notesnook-desktop-local');
const runtime = path.join(target, 'runtime');
try { await access(target); throw new Error('Build target already exists; choose a fresh destination before rebuilding'); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
await mkdir(runtime, { recursive: true });
const builtin = new Set([...builtinModules, ...builtinModules.map(m => 'node:' + m)]);
const copied = new Set(), linked = new Set();
const missing = new Set();
function contained(p) { const r = path.relative(root, p); if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('Dependency outside project'); return r; }
function packageName(spec) { return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]; }
function filter(source) {
  const name = path.basename(source);
  return !['node_modules', '.git', '.local', '.cache', '.npmrc', '.env', '.swc'].includes(name) && !name.startsWith('.env.');
}
async function copyPackage(logical, scanBuilt = false) {
  const actual = await realpath(logical), relative = contained(actual);
  if (logical !== actual && !linked.has(logical)) {
    const link = path.join(runtime, contained(logical));
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(path.relative(path.dirname(link), path.join(runtime, relative)), link);
    linked.add(logical);
  }
  if (copied.has(actual)) return;
  copied.add(actual);
  const output = path.join(runtime, relative);
  await mkdir(path.dirname(output), { recursive: true });
  await cp(actual, output, { recursive: true, filter: source => source === actual || (filter(source) && (!scanBuilt || officialRuntimeArtifact(path.relative(actual,source)))) });
  const pkg = JSON.parse(await readFile(path.join(actual, 'package.json'), 'utf8'));
  const dependencies = new Map();
  for (const [name] of Object.entries(pkg.dependencies || {})) dependencies.set(name, true);
  for (const name of Object.keys(pkg.optionalDependencies || {})) dependencies.set(name, false);
  for (const name of Object.keys(pkg.peerDependencies || {})) if (!dependencies.has(name)) dependencies.set(name, false);
  if (scanBuilt) {
    async function scan(dir) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if(!officialRuntimeArtifact(path.relative(actual,file)))continue;
        if (entry.isDirectory()) await scan(file);
        else if (/\.[cm]?js$/.test(entry.name)) {
          const text = await readFile(file, 'utf8');
          const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
          const walk = node => {
            let spec;
            if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) spec = node.moduleSpecifier.text;
            if (ts.isCallExpression(node) && ((ts.isIdentifier(node.expression) && node.expression.text === 'require') || node.expression.kind === ts.SyntaxKind.ImportKeyword) && node.arguments.length && ts.isStringLiteral(node.arguments[0])) spec = node.arguments[0].text;
            if (spec && !spec.startsWith('.') && !spec.startsWith('/') && !builtin.has(spec)) dependencies.set(packageName(spec), true);
            ts.forEachChild(node, walk);
          };
          walk(tree);
        }
      }
    }
    await scan(path.join(actual, 'dist'));
  }
  for (const [name, required] of dependencies) await resolveAndCopy(name, actual, required);
}
async function resolveAndCopy(name, from, required) {
  // Manifest dependencies name npm packages even when a Node builtin has the same name.
  // In particular require('punycode/') must resolve the npm package, not the builtin.
  if (JSON.parse(await readFile(path.join(from, 'package.json'), 'utf8')).name === name) return;
  const req = createRequire(path.join(from, 'package.json'));
  for (const parent of req.resolve.paths(builtin.has(name) ? name + '/' : name) || []) {
    const candidate = path.join(parent, name);
    try { await access(path.join(candidate, 'package.json')); }
    catch { continue; }
    await copyPackage(candidate, name.startsWith('@notesnook/'));
    return;
  }
  if (required) throw new Error('Missing runtime package: ' + name + ' from ' + contained(from));
  missing.add(name);
}
// Bridge source imports the core via createRequire, so keep its relative layout.
for (const name of ['core', 'crypto', 'sodium', 'intl', 'logger']) await copyPackage(path.join(root, 'vendor/notesnook/packages', name), true);
for (const name of Object.keys(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).dependencies)) await resolveAndCopy(name, root, true);
// Explicit adapter modules dynamically loaded by core.ts, outside the official build.
for (const name of ['@notesnook/crypto', '@notesnook/intl', 'better-sqlite3-multiple-ciphers', '@streetwriters/kysely', 'linkedom', 'ws', 'event-source-polyfill', 'sqlite-better-trigram', 'sqlite3-fts5-html', 'sqlite-regex', 'htmlparser2']) await resolveAndCopy(name, path.join(root, 'vendor/notesnook/packages/core'), true);
await mkdir(path.join(runtime, 'src'), { recursive: true });
for(const name of (await readdir(path.join(root,'src'))).filter(n=>/\.(?:ts|mjs)$/.test(n)).sort())await cp(path.join(root,'src',name),path.join(runtime,'src',name));
for (const asset of ['setup-ui.html', 'setup-ui.css', 'setup-ui.js']) await cp(path.join(root, 'src', asset), path.join(runtime, 'src', asset));
await mkdir(path.join(runtime, 'scripts'), { recursive: true });
await cp(path.join(root, 'scripts/keyring-helper.py'), path.join(runtime, 'scripts/keyring-helper.py'));
await cp(path.join(root, 'package.json'), path.join(runtime, 'package.json'));
const node = path.join(runtime, 'tooling/node_modules/node/bin/node');
await mkdir(path.dirname(node), { recursive: true });
await cp(path.join(root, 'tooling/node_modules/node/bin/node'), node);
const manifest = JSON.parse(await readFile(path.join(root, 'plugin-source/plugin.json'), 'utf8'));
manifest.name = 'notesnook-desktop-local'; manifest.version = JSON.parse(await readFile(path.join(root,'package.json'),'utf8')).version;
manifest.description = 'Unofficial experimental Notesnook local MCP bridge for Linux x64. Configure account and access locally.';
manifest.extensions['com.openai'].requires_local_executor = true;
manifest.extensions['com.openai'].mcpServers = './.mcp.json';
manifest.extensions['com.openai'].skills = './skills/';
Object.assign(manifest.extensions['com.openai'].interface, { displayName: 'Notesnook Local MCP Bridge', shortDescription: 'Locally authorized note access', longDescription: 'Experimental Linux x64 plugin. Sign in and authorize notebooks locally. Credentials stay on this computer; note content returned by tools is shared with your AI service.', defaultPrompt: 'Check the locally authorized Notesnook scope without changing any notes.' });
await writeFile(path.join(target, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
await writeFile(path.join(target, 'mcp.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { 'notesnook-desktop': { type: 'stdio', command: './runtime/tooling/node_modules/node/bin/node', args: ['${PLUGIN_ROOT}/launch.mjs'], cwd: '${PLUGIN_ROOT}' } } }, null, 2) + '\n');
await cp(path.join(root,'scripts/desktop-launch.mjs'),path.join(target,'launch.mjs'));
await cp(path.join(root,'scripts/desktop-preflight.mjs'),path.join(target,'desktop-preflight.mjs'));
await cp(path.join(root,'scripts/desktop-preflight.sh'),path.join(target,'preflight.sh'));
await cp(path.join(root,'scripts/desktop-profile-maintenance.sh'),path.join(target,'profile-maintenance.sh'));
await cp(path.join(root,'scripts/desktop-diagnosis.sh'),path.join(target,'diagnose.sh'));
for(const name of ['desktop-diagnosis.mjs','install-desktop.mjs','installed-runtime-check.mjs','delivery.mjs','package-identity.mjs'])await cp(path.join(root,'scripts',name),path.join(target,name));
await cp(path.join(root,'docs/linux-install.md'),path.join(target,'INSTALL.md'));
await cp(path.join(root,'scripts/runtime-snapshot.mjs'),path.join(target,'runtime-snapshot.mjs'));
await cp(path.join(root,'scripts/runtime-inventory.mjs'),path.join(target,'runtime-inventory.mjs'));
await writeFile(path.join(target, 'first-login.sh'), '#!/bin/sh\nset -eu\ncd "$(dirname "$0")/runtime"\nexport NODE_ENV=production\nexec ./tooling/node_modules/node/bin/node node_modules/tsx/dist/cli.mjs src/desktop-login.ts\n', { mode: 0o755 });
await writeFile(path.join(target, 'setup-local.sh'), '#!/bin/sh\nset -eu\ncd "$(dirname "$0")/runtime"\nexport NODE_ENV=production\nexec ./tooling/node_modules/node/bin/node node_modules/tsx/dist/cli.mjs src/setup.ts\n', { mode: 0o755 });
await cp(path.join(root, 'plugin-source/skills'), path.join(target, 'skills'), { recursive: true });
await writeFile(path.join(target, 'skills/organize-notes/SKILL.md'), (await readFile(path.join(target, 'skills/organize-notes/SKILL.md'), 'utf8')) + '\nDesktop variant: use this plugin’s local tools, not similarly named remote connections. It runs over stdio without OAuth or a public tunnel. If setup is required, direct the user to the bundled first-login.sh in a local terminal; never ask for credentials as chat text or tool parameters. The desktop data directory is separate from the remote bridge. Do not kill another profile owner or bypass a profile lock.\n');
await mkdir(path.join(target, '.codex-plugin'), { recursive: true });
await writeFile(path.join(target, '.codex-plugin/plugin.json'), JSON.stringify({ name: manifest.name, version: manifest.version, description: manifest.description, skills: './skills/', mcpServers: './.mcp.json', requires_local_executor: true, interface: manifest.extensions['com.openai'].interface }, null, 2) + '\n');
const compatMcp = JSON.parse(await readFile(path.join(target, 'mcp.json'), 'utf8'));
delete compatMcp.$schema;
for (const server of Object.values(compatMcp.mcpServers)) delete server.type;
await writeFile(path.join(target, '.mcp.json'), JSON.stringify(compatMcp, null, 2) + '\n');
await cp(path.join(root, 'vendor/notesnook/LICENSE'), path.join(target, 'LICENSE'));
await cp(path.join(root,'tooling/node_modules/node/node_modules/node-linux-x64/LICENSE'),path.join(target,'NODE-LICENSE'));
await cp(path.join(root,'third-party'),path.join(target,'third-party'),{recursive:true});
for(const name of ['PRIVACY.md','THIRD_PARTY_NOTICES.md'])await cp(path.join(root,name),path.join(target,name));
await mkdir(path.join(target,'docs'),{recursive:true});
for(const name of ['profile-backup.md','limitations.md','diagnosis.md'])await cp(path.join(root,'docs',name),path.join(target,'docs',name));
// Declared-license inventory for the dependency closure actually copied above.
const components=[];
for(const actual of [...copied].sort()){
 const info=JSON.parse(await readFile(path.join(actual,'package.json'),'utf8'));
 components.push({name:info.name,version:info.version,declaredLicense:info.license??info.licenses??null,path:path.posix.join('runtime',contained(actual)),...(info.repository?{repository:info.repository}:{})});
}
await writeFile(path.join(target,'THIRD_PARTY_COMPONENTS.json'),JSON.stringify({inventoryVersion:1,node:'22.20.0',nodeSource:'https://nodejs.org/dist/v22.20.0/node-v22.20.0.tar.xz',officialCommit:officialCorePin.commit,components},null,2)+'\n');
await cp(path.join(root, 'patches'), path.join(target, 'patches'), { recursive: true });
await writeFile(path.join(target, 'BUILD.json'), JSON.stringify({ ...identity,buildId:manifest.version+'-'+identity.sourceDigest.slice(0,16),platform: process.platform, arch: process.arch, node: process.version, officialCoreCommit:officialCorePin.commit,officialCore:officialCorePin, packagingPolicy:'official-runtime-without-built-tests-v1', packages: copied.size, optionalUnavailable: [...missing], dataIncluded: false, accountCredentialsIncluded: false }, null, 2));
await mkdir(path.join(market, '.agents/plugins'), { recursive: true });
await writeFile(path.join(market, '.agents/plugins/marketplace.json'), JSON.stringify({ name: 'notesnook-desktop-lab', interface: { displayName: 'Notesnook Local MCP Bridge' }, plugins: [{ name: manifest.name, source: { source: 'local', path: './plugins/' + manifest.name }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }] }, null, 2));
execFileSync('/usr/bin/python3', [path.join(root, 'scripts/materialize-desktop-links.py'), target], { stdio: 'inherit' });
await normalizePackagePermissions(target);
if((await sourceIdentity()).sourceDigest!==identity.sourceDigest)throw new Error('SOURCE_CHANGED_DURING_BUILD');
console.log(JSON.stringify({ package: target, runtimePackages: copied.size, dataIncluded: false }));
