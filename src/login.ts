import { input, password, select } from '@inquirer/prompts';
import { unlockProfile } from './unlock.js';
import { loginFailure } from './login-errors.js';
import { selectScope } from './scope-selection.js';
let core: Awaited<ReturnType<typeof unlockProfile>>;
let stage = 'LOCAL_UNLOCK (local unlock)';
try {
  try { core = await unlockProfile({ remember: process.env.NOTESNOOK_REMEMBER_PROFILE === '1' }); }
  catch (e: any) {
    const known = ['Local profile unlock failed. Use the original local passphrase. Storage may also be damaged; no data was deleted or reset.', 'Permission denied reading local storage; no data was changed.', 'The passphrases do not match. No bridge profile was created.', 'Use a local passphrase of at least 12 characters.', 'Profile is already open, or a stale process.lock needs local inspection.', 'Profile is already open', 'Legacy or incomplete profile lock requires local inspection'];
    console.error(known.includes(e.message) ? e.message : loginFailure(stage, e));
    process.exit(1);
  }
  stage = 'SESSION_CHECK (local session check)';
  const user = await core.db.user.getUser();
  const session = await core.db.tokenManager.getToken(false);
  const ready = user && await core.storage.getCryptoKey() && session?.scope?.split(' ').includes('notesnook.sync');
  if (!ready) {
    console.log('Enter an isolated test account locally. Do not use a production account for initial testing.');
    const email = await input({ message: 'Test account email:' });
    stage = 'EMAIL_AUTH (email authentication)';
    await core.db.user.authenticateEmail(email);
    // Do not print auth responses: they can contain personal data or challenges.
    const token = await core.db.tokenManager.getToken();
    if (token?.scope === 'auth:grant_types:mfa') {
      const method = await select({ message: 'Choose a verification method configured for your account:', choices: [
        { name: 'Email verification code', value: 'email' }, { name: 'Authenticator', value: 'app' }
      ] });
      if (method === 'email') {
        stage = 'MFA_SEND (send verification code)';
        const manager = core.db.mfa;
        if (manager?.sendCode) await manager.sendCode('email');
      }
      const code = await password({ message: 'Verification code:' });
      stage = 'MFA_VERIFY (verify code)';
      await core.db.user.authenticateMultiFactorCode(code, method);
      console.log('Verification completed.');
    }
    const accountPassword = await password({ message: 'Test account password:' });
    stage = 'PASSWORD_AUTH (password authentication and account initialization)';
    const restore: (() => void)[] = [];
    for (const [owner, method, label] of [
      [core.storage, 'hash', 'PASSWORD_HASH (password derivation)'],
      [core.db.user, 'fetchUser', 'ACCOUNT_FETCH (fetch account)'],
      [core.db.syncer.devices, 'register', 'DEVICE_REGISTER (register sync device)'],
      [core.storage, 'deriveCryptoKey', 'KEY_DERIVE (derive account key)']
    ] as [any, string, string][]) {
      const original = owner[method];
      owner[method] = async function (...args: any[]) {
        const parent = stage;
        stage = label;
        const result = await original.apply(this, args);
        stage = parent;
        return result;
      };
      restore.push(() => { owner[method] = original; });
    }
    try { await core.db.user.authenticatePassword(email, accountPassword); }
    finally { for (const reset of restore) reset(); }
    console.log('Password authentication and account initialization completed.');
  }
  stage = 'OFFICIAL_SYNC (official synchronization)';
  console.log('Starting official synchronization verification...');
  if (!await core.db.sync({ type: 'full' })) throw new Error('Sync did not complete');
  stage = 'NOTEBOOK_SCOPE (choose test notebooks)';
  await selectScope(core);
  console.log('Sign-in and initial synchronization completed. Access scope was saved; the service can now be started manually.');
} catch (e) {
  console.error(loginFailure(stage, e));
  process.exitCode = 1;
} finally { if (core) await core.close(); }
process.exit(process.exitCode || 0);
