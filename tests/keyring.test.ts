import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rememberProfile, keyringSettings } from '../src/keyring.js';

test('keyring metadata contains no key and is committed only after verified storage', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nn-keyring-'));
  const value = 'dummy secret for keyring unit test';
  let stored: string;
  const request = async (request: any) => {
    if (request.action === 'store') stored = request.secret;
    return request.action === 'lookup' ? { secret: stored } : { stored: true };
  };
  await rememberProfile(dir, value, request);
  const settings = await keyringSettings(dir);
  assert.equal(settings.enabled, true);
  assert.match(settings.profile, /^[a-f0-9]{64}$/);
  assert(!(await readFile(path.join(dir, 'keyring.json'), 'utf8')).includes(value));
  const failed = await mkdtemp(path.join(tmpdir(), 'nn-keyring-failed-'));
  await assert.rejects(rememberProfile(failed, value, async () => ({ secret: 'wrong' })));
  assert.equal(await keyringSettings(failed), undefined);
});
