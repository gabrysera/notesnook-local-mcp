import { createHash } from 'node:crypto';
import { notebookTree } from './notebook-tree.js';
import { loginFailure, authenticationNeedsRestart } from './login-errors.js';
export type SetupCore = any;
export type OpenSetupCore = (create: boolean) => Promise<SetupCore | undefined>;
const revision = (config: any) => createHash('sha256').update(JSON.stringify(config || null)).digest('hex');
export class SetupAuthenticationExpired extends Error {constructor(){super('AUTH_RESTART_REQUIRED');}}
export class SetupService {
  private tail: Promise<any> = Promise.resolve();
  private email = '';
  private synced = false;
  private phase = 'email';
  private wasReady = false;
  private resetAuthentication(){this.email='';this.phase='email';this.synced=false;this.wasReady=false;}
  stage = 'Local unlock';
  constructor(private open: OpenSetupCore) {}
  run(action: string, data: any = {}) {
    const next = this.tail.then(() => this.execute(action, data));
    this.tail = next.catch(() => {});
    return next;
  }
  private async ready(core: SetupCore) {
    try {
      const token = await core.db.tokenManager.getToken(false);
      return !!(await core.db.user.getUser() && await core.storage.getCryptoKey() && token?.scope?.split(' ').includes('notesnook.sync'));
    } catch(error){if(authenticationNeedsRestart(error))return false;throw error;}
  }
  private async view(core: SetupCore) {
    const ready = await this.ready(core);
    if(ready){this.wasReady=true;this.phase='ready';}else if(this.wasReady||this.phase==='ready')this.resetAuthentication();
    if(!ready)this.synced=false;
    const config = await core.storage.read('bridge-config');
    const notebooks = ready ? await notebookTree(core) : [];
    return { configured:true, ready, phase:ready?'ready':this.phase, syncedThisSession:this.synced,
      lastSyncAt:config?.loginSyncPassedAt || null, scopeRevision:revision(config), notebooks,
      selectedIds:config?.notebookIds || [], allowNotebookManagement:config?.allowNotebookManagement === true, allowUnfiled:config?.allowUnfiled === true };
  }
  private async execute(action: string, data: any) {
    this.stage = 'Local unlock';
    let core:SetupCore;
    try {
    if (!['status','initialize','email','send-code','verify-code','password','sync','scope','restart-auth'].includes(action)) throw new Error('UNKNOWN_ACTION');
    core = await this.open(action === 'initialize');
    if (!core) {
      this.resetAuthentication();
      if (action !== 'status') throw new Error('SETUP_NOT_INITIALIZED');
      return { configured:false, ready:false, phase:'initialize', notebooks:[], selectedIds:[], allowUnfiled:false, allowNotebookManagement:false, syncedThisSession:false, lastSyncAt:null, scopeRevision:revision(null) };
    }
      if(action==='restart-auth'){
        if(await this.ready(core))throw new Error('ALREADY_SIGNED_IN');
        this.resetAuthentication();
      } else if (action === 'email') {
        if (await this.ready(core)) throw new Error('ALREADY_SIGNED_IN');
        if (typeof data.email !== 'string' || data.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw new Error('INVALID_INPUT');
        const existing = await core.db.user.getUser();
        if (existing?.email && existing.email.trim().toLowerCase() !== data.email.trim().toLowerCase()) throw new Error('ACCOUNT_MISMATCH');
        this.stage = 'Email authentication'; this.synced = false;
        await core.db.user.authenticateEmail(data.email);
        this.email = data.email;
        const token = await core.db.tokenManager.getToken(false);
        this.phase = token?.scope === 'auth:grant_types:mfa' ? 'mfa' : 'password';
      } else if (action === 'send-code') {
        if (this.phase !== 'mfa' || !this.email) throw new Error('AUTH_RESTART_REQUIRED');
        this.stage = 'Send email code';
        if (!core.db.mfa?.sendCode) throw new Error('EMAIL_CODE_UNAVAILABLE');
        await core.db.mfa.sendCode('email');
      } else if (action === 'verify-code') {
        if (this.phase !== 'mfa' || !this.email) throw new Error('AUTH_RESTART_REQUIRED');
        if (!['email','app'].includes(data.method) || typeof data.code !== 'string' || !data.code || data.code.length > 100) throw new Error('INVALID_INPUT');
        this.stage = 'Verify code';
        await core.db.user.authenticateMultiFactorCode(data.code, data.method);
        this.phase = 'password';
      } else if (action === 'password') {
        if (this.phase !== 'password' || !this.email) throw new Error('AUTH_RESTART_REQUIRED');
        if (typeof data.password !== 'string' || !data.password || data.password.length > 4096) throw new Error('INVALID_INPUT');
        this.stage = 'Password authentication and account initialization';
        await core.db.user.authenticatePassword(this.email, data.password);
        this.email = ''; this.phase = 'ready';
      } else if (action === 'sync') {
        if (!await this.ready(core)) throw new Error('AUTH_RESTART_REQUIRED');
        this.synced = false; this.stage = 'Official synchronization';
        let failed=false;
        try{if (await core.db.sync({type:'full'})!==true) throw new Error('Sync did not complete');}
        catch(error){failed=true;throw error;}
        finally{try{await core.db.syncer.sync.autoSync.stop();}catch(error){if(!failed)throw error;}}
        this.synced = true;
      } else if (action === 'scope') {
        if (!await this.ready(core)) throw new Error('AUTH_RESTART_REQUIRED');
        if (!this.synced) throw new Error('SYNC_REQUIRED');
        if (!Array.isArray(data.notebookIds) || data.notebookIds.some((id:any) => typeof id !== 'string') || typeof data.allowUnfiled !== 'boolean') throw new Error('INVALID_INPUT');
        if (data.allowNotebookManagement !== undefined && typeof data.allowNotebookManagement !== 'boolean') throw new Error('INVALID_INPUT');
        const ids = [...new Set<string>(data.notebookIds)];
        if (!ids.length && !data.allowUnfiled) throw new Error('EMPTY_SCOPE');
        const config = await core.storage.read('bridge-config');
        if (data.scopeRevision !== revision(config)) throw new Error('SCOPE_CHANGED');
        const available = new Set((await core.db.notebooks.all.items()).filter((n:any)=>!n.deleted && !n.dateDeleted).map((n:any)=>n.id));
        if (ids.some(id=>!available.has(id))) throw new Error('SCOPE_CHANGED');
        this.stage = 'Save access scope';
        await core.storage.write('bridge-config',{notebookIds:ids,allowUnfiled:data.allowUnfiled,allowNotebookManagement:data.allowNotebookManagement ?? (config?.allowNotebookManagement === true),testOnly:true,loginSyncPassedAt:Date.now()});
      }
      return await this.view(core);
    } catch(error:any){
      if(authenticationNeedsRestart(error)||error?.message==='AUTH_RESTART_REQUIRED'){this.resetAuthentication();throw new SetupAuthenticationExpired();}
      throw error;
    } finally { if (data && typeof data === 'object') { delete data.password; delete data.code; } if(core)await core.close(); }
  }
}
export function setupError(stage: string, e: any) {
 const messages:Record<string,string> = {
  KEYRING_REQUIRED:'Cannot access the system keyring. Unlock it and retry. Existing keys will not be regenerated.',
  MANUAL_UNLOCK_REQUIRED:'This profile requires a local passphrase. Run first-login.sh in a local terminal and enable keyring storage before using this page.',
  PROFILE_BUSY:'Another operation is using the local profile. Retry later. If it exited unexpectedly, inspect the remaining lock locally.',
  SETUP_NOT_INITIALIZED:'Create a local encrypted profile first.', AUTH_RESTART_REQUIRED:'The sign-in session has expired. Restart with email authentication.',
  SYNC_REQUIRED:'Complete synchronization before saving the access scope.', EMPTY_SCOPE:'Select at least one notebook or unfiled notes.',
  SCOPE_CHANGED:'The access scope or notebook list changed. Check status, synchronize, and review your selection before saving.',
  ACCOUNT_MISMATCH:'This profile contains data for another account. Sign in with its original account. This page cannot switch accounts or overwrite the profile.',
  ALREADY_SIGNED_IN:'A valid sign-in session already exists.', INVALID_INPUT:'Check the entered values.',
  EMAIL_CODE_UNAVAILABLE:'Email codes cannot be sent through this entry point for this account. Use a configured authenticator or sign in from the local terminal.'
 };
 return Object.hasOwn(messages,e?.message)?messages[e.message]:loginFailure(stage,e);
}
