import {connectionError} from './connection-status.js';
import {atStage,resolveStageFailures} from './diagnostics.js';
// stdout is exclusively MCP JSON-RPC. Redirect before importing the official core.
for (const method of ['log', 'info', 'debug', 'warn', 'error'] as const) console[method] = (..._args: any[]) => {}; // Official console output may contain note data or signed URLs; diagnostics use a fixed whitelist.
const { desktopProfile } = await import('./desktop-profile.js');
process.env.NOTESNOOK_PROFILE_DIR = desktopProfile();
const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
const { DATA, openCore } = await import('./core.js');
const { Bridge } = await import('./bridge.js');
const { makeMcp } = await import('./mcp.js');
const { keyringSettings, keyringRequest } = await import('./keyring.js');
const { access } = await import('node:fs/promises');
const path = await import('node:path');
const { setTimeout: wait } = await import('node:timers/promises');
const setupMessage = 'Desktop setup required; run the bundled local setup, never enter credentials in chat.';
const offline = process.env.NODE_ENV === 'test' && process.env.NOTESNOOK_ISOLATED_OFFLINE === '1';
class DesktopBridge extends Bridge {
  constructor() { super(undefined, offline); }
  private async ensureReady() {
    if (this.core) return;
    let stage='CHECK_LOCAL_PROFILE';
    try {
      await atStage('CHECK_LOCAL_PROFILE',()=>access(path.join(DATA, 'salt')));
      stage='CHECK_KEYRING_SETTINGS';
      const settings = await atStage<any>('CHECK_KEYRING_SETTINGS',()=>keyringSettings(DATA));
      if (!settings?.enabled) throw new Error('KEYRING_NOT_CONFIGURED');
      stage='LOOKUP_KEYRING';
      const { secret } = await atStage<any>('LOOKUP_KEYRING',()=>keyringRequest({ action: 'lookup', profile: settings.profile }));
      if (!secret) throw new Error('KEYRING_LOCKED');
      stage='OPEN_DATABASE';
      for (let attempt = 0; ; attempt++) {
        try { this.core = await atStage<any>('OPEN_DATABASE',()=>openCore(secret)); resolveStageFailures('OPEN_DATABASE');break; }
        catch (e: any) {
          if (e.code !== 'PROFILE_BUSY' || attempt >= 20) throw e;
          await wait(250);
        }
      }
      stage='CHECK_AUTHORIZATION';
      await atStage('CHECK_AUTHORIZATION',()=>this.config());
    } catch (e: any) {
      if (this.core) { await this.core.close(); this.core = undefined; }
      throw new Error(connectionError(stage,e));
    }
  }
  override run<T>(fn: () => Promise<T>): Promise<T> {
    return super.run(async () => {
      await atStage('LOCAL_UNLOCK',()=>this.ensureReady());
      try { return await fn(); }
      finally {
        // Release after every call, including failures, so idle chats own no lock.
        // Retain the core on close failure: never reopen or bypass a live lock.
        await atStage('CLOSE_DATABASE',()=>this.core.close());
        this.core = undefined;
      }
    });
  }
  async stop() { await super.run(async () => { if (this.core) { await this.core.close(); this.core = undefined; } }); }
}
const bridge = new DesktopBridge();
const server = process.env.NOTESNOOK_DIARY_ONLY === '1' ? (await import('./diary-mcp.js')).makeDiaryMcp(bridge) : makeMcp(bridge);
const transport = new StdioServerTransport();
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true;
  await server.close(); await bridge.stop(); process.exit(0);
}
process.stdin.once('end', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
await server.connect(transport);
