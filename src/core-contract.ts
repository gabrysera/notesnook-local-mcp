// Public contracts come from the pinned vendor declarations; bridge-only SQL
// tables are local extensions and never part of the official sync schema.
import type {Database as OfficialDatabase} from '../vendor/notesnook/packages/core/dist/types/index.js';
import type {RawDatabaseSchema} from '../vendor/notesnook/packages/core/dist/types/database/index.js';
import type {Kysely} from '../vendor/notesnook/packages/core/node_modules/@streetwriters/kysely/dist/cjs/index.js';
import type {Storage} from './core.js';
import type {OperationStore} from './operation-store.js';
export type Atomic=<T>(fn:()=>Promise<T>)=>Promise<T>;
export interface HistoryRow {key:string;kind:string;status:string;createdAt:number;updatedAt:number;bytes:number;payload:string;payloadHash:string;assetCount:number;assetHash:string;legacyHash:string|null;executionEvidence:number;receiptCovered?:number;}
export interface ReceiptRow {id:string;planKey:string;unit:string;payload:string;committedAt:number;}
export interface BridgeSchema extends RawDatabaseSchema {
 bridge_operation_records:HistoryRow;
 bridge_operation_assets:{recordKey:string;assetId:string};
 bridge_operation_store_meta:{version:number;journalObserved?:number};
 bridge_operation_receipts:ReceiptRow;
 sqlite_master:{name:string;type:string};
}
export type BridgeSql=Kysely<BridgeSchema>;
export type SqlHost={sql:()=>BridgeSql};
export type CoreDatabase=Omit<OfficialDatabase,'sql'> & SqlHost;
export interface CoreSession {db:CoreDatabase;storage:Storage;dir:string;atomic:Atomic;records:OperationStore;newNotebookId:()=>string;close:()=>Promise<void>;}
export type HistoryCore=Pick<CoreSession,'db'|'storage'|'atomic'|'records'|'dir'>;
