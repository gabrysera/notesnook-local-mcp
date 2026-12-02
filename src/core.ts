import {acquireProfileLock} from './profile-lock.js';
import {OperationStore,isOperationKey} from './operation-store.js';
import {EditorError} from './editor-error.js';
import {atStage} from './diagnostics.js';
import {coreTransactionContext} from './core-atomic.js';
import {imageStorage} from './image-storage.js';
// GPL-3.0-or-later. Crypto calls follow the pinned official IStorage adapter.
import {createOfficialDatabase,NNCrypto,SqliteDialect,SQLite,DOMParser,WebSocket,initLocaleSync,EventSourcePolyfill,loadSqliteExtensions,getId} from './official-core.js';
import type {IStorage,IFileStorage} from '../vendor/notesnook/packages/core/dist/types/interfaces.js';
import type {CoreSession} from './core-contract.js';
import { mkdir, readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
globalThis.DOMParser = DOMParser;
globalThis.WebSocket = WebSocket;
initLocaleSync({ systemLocale: 'en' });
export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
if (process.env.NOTESNOOK_PROFILE_DIR && !path.isAbsolute(process.env.NOTESNOOK_PROFILE_DIR)) throw new Error('Profile path must be absolute');
export const DATA = process.env.NOTESNOOK_PROFILE_DIR || path.join(ROOT, '.local', 'test-profile');

export class Storage implements IStorage {
  crypto = new NNCrypto();
  values: Record<string, any> = {};
  records?:OperationStore;
  private saving: Promise<void> = Promise.resolve();
  constructor(public dir: string, public key: Buffer) {}
  seal(value: any) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  }
  unseal(data: Buffer) {
    const cipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  }
  async load() {
    try { this.values = this.unseal(await readFile(path.join(this.dir, 'storage.enc'))); }
    catch (e: any) {
      if (e.code === 'ENOENT') return;
      if (e.code === 'EACCES' || e.code === 'EPERM') throw new Error('Permission denied reading local storage; no data was changed.');
      throw new Error('Local profile unlock failed. Use the original local passphrase. Storage may also be damaged; no data was deleted or reset.');
    }
  }
  save() {
    const target = path.join(this.dir, 'storage.enc');
    const sealed = this.seal(this.values);
    const next = this.saving.then(async () => {
      await writeFile(target + '.tmp', sealed, { mode: 0o600 });
      await rename(target + '.tmp', target);
    });
    this.saving = next.catch(() => {});
    return next;
  }
  async write(key: string, data: any) { if(this.records&&isOperationKey(key))return this.records.write(key,data);this.values[key] = data; await this.save(); }
  async writeMulti(entries: any[]) {const operation=entries.filter(([k])=>this.records&&isOperationKey(k));if(operation.length&&operation.length!==entries.length)throw new EditorError('OPERATION_STORE_MIXED_BATCH','Separate operation records from account settings in batch writes');if(operation.length)return this.records.writeMany(entries);for(const [k,v]of entries)this.values[k]=v;await this.save();}
  async read(key: string) { return this.records&&isOperationKey(key)?this.records.read(key):this.values[key]; }
  async readMulti<T=any>(keys: string[]):Promise<[string,T][]> { return Promise.all(keys.map(async k => [k, await this.read(k)] as [string,T])); }
  async remove(key: string) {if(this.records&&isOperationKey(key))return this.records.remove(key);delete this.values[key]; await this.save(); }
  async removeMulti(keys: string[]) {const operation=keys.filter(k=>this.records&&isOperationKey(k));if(operation.length&&operation.length!==keys.length)throw new EditorError('OPERATION_STORE_MIXED_BATCH','Separate operation records from account settings in batch removals');if(operation.length)return this.records.removeMany(keys);for(const k of keys)delete this.values[k];await this.save();}
  async clear() {if(this.records&&(await this.records.keys()).length)throw new EditorError('OPERATION_HISTORY_RESET_REQUIRED','Operation history exists; explicit local history handling required before reset');this.values = {}; await this.save(); }
  async getAllKeys() {return [...new Set([...Object.keys(this.values),...this.records?await this.records.keys():[]])];}
  async operationAssetIds(){return this.records?this.records.assetIds():[];}
  encrypt(key: any, text: string) { return this.crypto.encrypt(key, text, 'text', 'base64'); }
  encryptMulti(key: any, texts: string[]) { return this.crypto.encryptMulti(key, texts, 'text', 'base64'); }
  decrypt(key: any, cipher: any) { return this.crypto.decrypt(key, { ...cipher, format: 'base64' }, 'text'); }
  decryptMulti(key: any, items: any[]) { return this.crypto.decryptMulti(key, items.map(c => ({ ...c, format: 'base64' })), 'text'); }
  async deriveCryptoKey(credentials: any) {
    const key = await this.crypto.exportKey(credentials.password, credentials.salt);
    await this.write('userEncryptionKey', key.key);
  }
  hash(password: string, email: string, options?: any) {
    if (options?.usesFallback) throw new Error('Legacy password hashing is not supported by this bridge.');
    return this.crypto.hash(password, `oVzKtazBo7d8sb7TBvY9jw${email}`);
  }
  getCryptoKey() { return this.read('userEncryptionKey'); }
  generateCryptoKey(password: string, salt = randomBytes(16).toString('base64')) { return this.crypto.exportKey(password, salt); }
  generatePGPKeyPair() { return this.crypto.exportKeyPair(); }
  async generateCryptoKeyFallback():Promise<never> { throw new Error('Legacy crypto unsupported'); }
  async deriveCryptoKeyFallback():Promise<never> { throw new Error('Legacy crypto unsupported'); }
  async decryptPGPMessage():Promise<never> { throw new Error('Legacy PGP unsupported'); }
  async validatePGPKeyPair():Promise<never> { throw new Error('Legacy PGP unsupported'); }
}

export async function openCore(passphrase: string, dir = DATA):Promise<CoreSession> {
  if (passphrase.length < 12) throw new Error('Use a local passphrase of at least 12 characters.');
  try{await lstat(path.join(dir,'.restore-incomplete'));throw Object.assign(new Error('PROFILE_RESTORE_INCOMPLETE'),{code:'PROFILE_RESTORE_INCOMPLETE'});}catch(e:any){if(e.code!=='ENOENT')throw e;}
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const profileLock=await acquireProfileLock(dir);
  try {
  const saltPath = path.join(dir, 'salt');
  let salt: Buffer;
  try { salt = await readFile(saltPath); }
  catch (e: any) { if (e.code !== 'ENOENT') throw e; salt = randomBytes(32); await writeFile(saltPath, salt, { mode: 0o600, flag: 'wx' }); }
  const key = scryptSync(passphrase, salt, 32);
  const storage = new Storage(dir, key);
  // Load encrypted state only after obtaining the cross-process lock.
  try { await storage.load(); } catch (e) { key.fill(0); await profileLock.release(); throw e; }
  const db = createOfficialDatabase();
  // Pull only at explicit operation boundaries; no background state mutation.
  db.connectSSE = async () => {};
  const handles: InstanceType<typeof SQLite>[] = [];
  const unsupported = async () => { throw new Error('Attachment transfer disabled in validation bridge'); };
  const fs = {
    writeEncryptedBase64: unsupported, readEncrypted: unsupported,
    uploadFile: () => ({ execute: unsupported, cancel: async () => {} }),
    downloadFile: () => ({ execute: unsupported, cancel: async () => {} }),
    deleteFile: unsupported, bulkDeleteFiles: unsupported,
    exists: async () => false, bulkExists: async () => [], getUploadedFileSize: async () => 0,
    clearFileStorage: async () => {}, hashBase64: unsupported, ...imageStorage(storage.crypto)
  } satisfies IFileStorage;
  db.setup({ storage, fs, eventsource: EventSourcePolyfill,
    compressor: async () => ({
      compress: async (s: string) => (await promisify(gzip)(s)).toString('base64'),
      decompress: async (s: string) => (await promisify(gunzip)(Buffer.from(s, 'base64'))).toString()
    }), maxNoteVersions: async () => 1000, batchSize: 100,
    sqliteOptions: { password: key.toString('hex'), dialect: (name: string) => {
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid database name');
      const handle = new SQLite(path.join(dir, name + '.sqlite')).unsafeMode(true);
      handles.push(handle);
      loadSqliteExtensions(handle);
      return new SqliteDialect({ database: handle });
    } }
  });
  const context=coreTransactionContext(db),atomic=context.atomic;let records:OperationStore;
  try { await db.init();records=new OperationStore(context.db,atomic);await atStage('OPEN_OPERATION_STORE',()=>records.ready());await atStage('MIGRATE_OPERATION_RECORDS',()=>records.migrate(storage));storage.records=records; } catch (e) {
    for (const handle of handles) if (handle.open) handle.close();
    key.fill(0);await profileLock.release(); throw e;
  }
  let closed=false,closeTask:Promise<void>|undefined;
  return { db:context.db, storage, dir, atomic, records, newNotebookId: () => getId(), close() {
    if(closeTask)return closeTask;
    const task=(async()=>{
    await fs.clearFileStorage();
    db.disconnectSSE();
    await db.syncer.sync.autoSync.stop();
    await db.syncer.sync.cancel();
    await storage.save();
    for (const handle of handles) if (handle.open) handle.close();
    key.fill(0);
    closed=true;
    await profileLock.release();
    })();
    closeTask=task;
    // Retry failures while handles/key are still available. Once the key has
    // been cleared, retain the same result so another close cannot save with it.
    task.catch(()=>{if(!closed)closeTask=undefined;});
    return task;
  } };
  } catch(e) {await profileLock.release();throw e;}
}
