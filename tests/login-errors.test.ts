import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginFailure } from '../src/login-errors.js';
test('login diagnostics identify safe categories without echoing arbitrary secrets', () => {
  const secret = 'DO-NOT-PRINT-TOKEN-password@example.invalid';
  assert(!loginFailure('PASSWORD_AUTH', { message: secret, code: secret, data: secret }).includes(secret));
  assert(loginFailure('PASSWORD_AUTH', new Error('Legacy password hashing is not supported by this bridge.')).includes('PASSWORD_REJECTED_FALLBACK_UNSUPPORTED'));
  assert(loginFailure('MFA_VERIFY', { code: 'invalid_grant', message: secret }).includes('AUTH_SESSION_REJECTED'));
});

test('sync diagnostics classify missing dependencies without disclosing original module paths or secrets', () => {
  const secret = 'private-token-never-output';
  const result = loginFailure('OFFICIAL_SYNC', { code: 'MODULE_NOT_FOUND', message: secret });
  assert(result.includes('RUNTIME_DEPENDENCY_MISSING'));
  assert(!result.includes(secret));
  assert(loginFailure('OFFICIAL_SYNC', new Error('Sync did not complete')).includes('SYNC_INCOMPLETE'));
  assert(loginFailure('OFFICIAL_SYNC', new Error('Could not connect to the Sync server. Please try again.')).includes('SYNC_CONNECTION_FAILED'));
});
