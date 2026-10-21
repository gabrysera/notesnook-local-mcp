import { password } from '@inquirer/prompts';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA, openCore } from './core.js';
import { keyringRequest, keyringSettings, rememberProfile } from './keyring.js';
export async function unlockProfile(options: { remember?: boolean; manual?: boolean } = {}) {
  let exists = true;
  try { await access(path.join(DATA, 'salt')); }
  catch (e: any) { if (e.code !== 'ENOENT') throw e; exists = false; }
  const settings = await keyringSettings(DATA);
  if (settings?.enabled && !options.manual) {
    let secret: string | undefined;
    try { secret = (await keyringRequest({ action: 'lookup', profile: settings.profile })).secret; }
    catch { console.log('The system keyring is unavailable. Unlock manually; no data was reset or deleted.'); }
    if (secret) {
      // A wrong key or damaged data must not create another profile.
      const core = await openCore(secret);
      console.log('The local bridge profile was unlocked through the system keyring.');
      return core;
    }
  }
  if (!exists && !options.manual) {
    const generated = randomBytes(32).toString('base64url');
    let remembered = false;
    try {
      await rememberProfile(DATA, generated);
      remembered = true;
    } catch { /* Never fall back to plaintext key storage. */ }
    if (remembered) {
      const core = await openCore(generated);
      console.log('An independent random key was generated and stored in the system keyring.');
      return core;
    }
  }
  console.log(exists ? 'An existing bridge profile was found. Enter its original local passphrase, not a new one.' : 'The system keyring is not enabled. Set a local passphrase of at least 12 characters and keep it safe.');
  const secret = await password({ message: exists ? 'Original local passphrase:' : 'New local passphrase:' });
  if (!exists) {
    const repeated = await password({ message: 'Repeat the local passphrase:' });
    if (secret !== repeated) throw new Error('The passphrases do not match. No bridge profile was created.');
  }
  const core = await openCore(secret);
  if (options.remember) {
    try { await rememberProfile(DATA, secret); console.log('The local unlock passphrase was stored and verified in the system keyring. The account password was not stored.'); }
    catch { await core.close(); throw new Error('Keyring storage failed. The profile key was not changed; you can still use the original passphrase.'); }
  }
  return core;
}
