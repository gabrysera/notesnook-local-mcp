import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export async function keyringRequest(request: { action: 'available' | 'lookup' | 'store' | 'clear'; profile?: string; secret?: string }): Promise<any> {
  if (process.platform !== 'linux') throw new Error('KEYRING_UNAVAILABLE');
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // Desktop MCP hosts may not forward DBUS_SESSION_BUS_ADDRESS. On Linux,
    // use only the standard same-user session socket when it actually exists.
    if (!env.DBUS_SESSION_BUS_ADDRESS && process.getuid) {
      const uid = process.getuid(), socket = `/run/user/${uid}/bus`;
      try {
        const info = statSync(socket);
        if (info.isSocket() && info.uid === uid) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${socket}`;
      } catch { /* No standard session bus: let libsecret fail safely. */ }
    }
    const child = spawn('/usr/bin/python3', [fileURLToPath(new URL('../scripts/keyring-helper.py', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let settled = false;
    const finish = (value?: any) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (value !== undefined) resolve(value); else reject(new Error('KEYRING_UNAVAILABLE'));
    };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(); }, 60000);
    child.on('error', () => finish()); child.stdin.on('error', () => finish());
    child.stdout.on('data', data => { output += data.toString(); if (output.length > 32768) { child.kill('SIGKILL'); finish(); } });
    child.stderr.on('data', () => {});
    child.on('close', code => { try { const result = JSON.parse(output); finish(code === 0 && !result.error ? result : undefined); } catch { finish(); } });
    child.stdin.end(JSON.stringify(request));
  });
}
export async function keyringSettings(dir: string): Promise<{ profile: string; enabled: boolean } | undefined> {
  try {
    const value = JSON.parse(await readFile(path.join(dir, 'keyring.json'), 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(value.profile) || typeof value.enabled !== 'boolean') throw new Error('Invalid keyring configuration');
    return value;
  } catch (e: any) { if (e.code === 'ENOENT') return; throw e; }
}
export async function rememberProfile(dir: string, secret: string, request = keyringRequest) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const settings = await keyringSettings(dir) || { profile: randomBytes(32).toString('hex'), enabled: true };
  await request({ action: 'store', profile: settings.profile, secret });
  const result = await request({ action: 'lookup', profile: settings.profile });
  if (result.secret !== secret) throw new Error('KEYRING_VERIFICATION_FAILED');
  // Commit only after a verified roundtrip. No password is stored in this file.
  const file = path.join(dir, 'keyring.json');
  await writeFile(file + '.tmp', JSON.stringify({ ...settings, enabled: true }), { mode: 0o600 });
  await rename(file + '.tmp', file);
}
