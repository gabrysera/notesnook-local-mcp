// The single runtime resolution and private transaction boundary for pinned core.
import {createRequire} from 'node:module';
import {EditorError} from './editor-error.js';
import type {CoreDatabase,BridgeSql} from './core-contract.js';
import type {Database as OfficialDatabase} from '../vendor/notesnook/packages/core/dist/types/index.js';
import type BetterSqlite from '../vendor/notesnook/packages/core/node_modules/@types/better-sqlite3/index.js';
const require=createRequire(new URL('../vendor/notesnook/packages/core/package.json',import.meta.url));
export const SUPPORTED_CORE_VERSION='8.1.3';
export function assertOfficialVersion(version:unknown){if(version!==SUPPORTED_CORE_VERSION)throw new EditorError('CORE_VERSION_UNSUPPORTED','Official core version is unsupported by this bridge');}
assertOfficialVersion(require('./package.json').version);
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
 for(const name of ['setup','init','sql','sync','disconnectSSE'] as const)if(typeof db[name]!=='function')incompatible();
 // SQL schema widening is local-only. No official model is modified.
 return db as unknown as CoreDatabase;
}
function incompatible():never{throw new EditorError('CORE_ADAPTER_INCOMPATIBLE','Official core transaction adapter is incompatible; no operation was started');}
// _sql is private upstream. Keep the assertion and every access here, with a
// compatibility guard before entering any transaction or calling user writes.
type PrivateSql={_sql:BridgeSql};
export function transactionBoundary(db:CoreDatabase){
 const base=db.sql(),privateDb=db as unknown as PrivateSql;
 const descriptor=Object.getOwnPropertyDescriptor(db,'_sql');
 if(!base||privateDb._sql!==base||base.isTransaction||typeof base.transaction!=='function'||!descriptor?.writable||typeof db.trash?.buildCache!=='function'||typeof db.notes?.buildCache!=='function')incompatible();
 const transaction=base.transaction();if(typeof transaction?.execute!=='function')incompatible();
 return {base,transaction,async scoped<T>(scoped:BridgeSql,fn:()=>Promise<T>){
  if(privateDb._sql!==base)incompatible();privateDb._sql=scoped;
  try{if(db.sql()!==scoped)incompatible();return await fn();}finally{privateDb._sql=base;}
 },async rebuildCaches(){await db.trash.buildCache();await db.notes.buildCache();}};
}
