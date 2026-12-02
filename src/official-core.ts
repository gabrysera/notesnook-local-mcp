// The single runtime resolution and public transaction boundary for pinned core.
import {createRequire} from 'node:module';
import {EditorError} from './editor-error.js';
import {officialCorePin,assertOfficialCoreIdentity} from './official-core-identity.mjs';
import type {CoreDatabase} from './core-contract.js';
import type {Database as OfficialDatabase} from '../vendor/notesnook/packages/core/dist/types/index.js';
import type BetterSqlite from '../vendor/notesnook/packages/core/node_modules/@types/better-sqlite3/index.js';
const require=createRequire(new URL('../vendor/notesnook/packages/core/package.json',import.meta.url));
export const SUPPORTED_CORE_VERSION=officialCorePin.version;
export function assertOfficialVersion(version:unknown){if(version!==SUPPORTED_CORE_VERSION)throw new EditorError('CORE_VERSION_UNSUPPORTED','Official core version is unsupported by this bridge');}
assertOfficialVersion(require('./package.json').version);
assertOfficialCoreIdentity();
const Database=require('./dist/cjs/api/index.js').default as new()=>OfficialDatabase;
export const {sql,SqliteDialect}=require('@streetwriters/kysely') as typeof import('../vendor/notesnook/packages/core/node_modules/@streetwriters/kysely/dist/cjs/index.js');
export const SQLite=require('better-sqlite3-multiple-ciphers') as typeof BetterSqlite;
export const {NNCrypto}=require('@notesnook/crypto') as typeof import('../vendor/notesnook/packages/core/node_modules/@notesnook/crypto/dist/index.js');
export const {getContentFromData}=require('./dist/cjs/content-types/index.js') as typeof import('../vendor/notesnook/packages/core/dist/types/content-types/index.js');
export const {getId}=require('./dist/cjs/utils/id.js') as {getId:()=>string};
export const {parseDocument}=require('htmlparser2') as typeof import('../vendor/notesnook/packages/core/node_modules/htmlparser2/dist/esm/index.js');
export const katex=require('katex') as typeof import('../vendor/notesnook/packages/core/node_modules/@types/katex/index.js');
// These browser compatibility constructors intentionally use the host-facing shape.
export const {DOMParser}=require('linkedom') as {DOMParser:typeof globalThis.DOMParser};
export const WebSocket=require('ws') as typeof globalThis.WebSocket;
export const {initLocaleSync}=require('@notesnook/intl') as {initLocaleSync:(options:{systemLocale:string})=>void};
export const {EventSourcePolyfill}=require('event-source-polyfill') as {EventSourcePolyfill:NonNullable<Parameters<OfficialDatabase['setup']>[0]['eventsource']>};
export function loadSqliteExtensions(handle:BetterSqlite.Database){
 require('sqlite-better-trigram').load(handle);require('sqlite3-fts5-html').load(handle);
 handle.loadExtension(require('sqlite-regex').getLoadablePath());
}
export function createOfficialDatabase():CoreDatabase{
 const db=new Database();
 for(const name of ['setup','init','sql','sync','disconnectSSE','transaction'] as const)if(typeof db[name]!=='function')incompatible();
 // SQL schema widening is local-only. No official model is modified.
 return db as unknown as CoreDatabase;
}
function incompatible():never{throw new EditorError('CORE_ADAPTER_INCOMPATIBLE','Official core transaction adapter is incompatible; no operation was started');}
// Validate the public scoped transaction before allowing any bridge writes.
export function assertTransactionDatabase(root:CoreDatabase,tx:unknown):asserts tx is CoreDatabase{
 const scoped=tx as CoreDatabase & {afterCommit?:(effect:()=>void)=>void};
 if(!scoped||scoped===root||typeof scoped.sql!=='function'||scoped.sql().isTransaction!==true||typeof scoped.transaction!=='function'||typeof scoped.afterCommit!=='function'||scoped.notes===root.notes||scoped.trash===root.trash||scoped.kv===root.kv)incompatible();
}
