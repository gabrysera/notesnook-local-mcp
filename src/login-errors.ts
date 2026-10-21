export function authenticationNeedsRestart(error:any){
 return ['No token found.','Unauthorized.','invalid_grant','invalid_client'].includes(error?.message)||['invalid_token','invalid_client'].includes(error?.code);
}
export function loginFailure(stage: string, error: unknown) {
  const e = error as { message?: string; code?: string; name?: string };
  const message = typeof e?.message === 'string' ? e.message : '';
  let code = 'UNCLASSIFIED';
  let hint = 'Unknown failure. Share only the stage and category for troubleshooting, never raw responses, passwords, verification codes or tokens.';
  if (['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(e?.code || '')) {
    code = 'RUNTIME_DEPENDENCY_MISSING'; hint = 'The runtime package is missing a dependency. Update the plugin package; this is not an account password error.';
  } else if (message === 'Sync did not complete') {
    code = 'SYNC_INCOMPLETE'; hint = 'Official synchronization did not complete. Keep existing data and the session; retry later or run local sync diagnostics.';
  } else if (/Could not connect to the Sync server|Sync timed out in/.test(message)) {
    code = 'SYNC_CONNECTION_FAILED'; hint = 'Could not connect to official sync. Check your network and retry; do not reset account data.';
  } else if (e?.name === 'SyntaxError' && /sodium-native.*does not provide an export named/.test(message)) {
    code = 'SODIUM_MODULE_INTEROP'; hint = 'The local cryptography module could not load. Rebuild the patched sodium package; this is not a server password error.';
  } else if (message === 'Legacy password hashing is not supported by this bridge.') {
    code = 'PASSWORD_REJECTED_FALLBACK_UNSUPPORTED';
    hint = 'The official service rejected normal password authentication, then an unsupported compatibility fallback failed. This may be an account mismatch or compatibility issue; it does not prove the password is wrong.';
  } else if (['Password is incorrect.', 'Username or password incorrect.'].includes(message) || e?.code === 'invalid_username_or_password') {
    code = 'PASSWORD_REJECTED'; hint = 'The official service rejected password authentication. Check the account and password locally.';
  } else if (['Invalid code.','Invalid verification code.'].includes(message)) {
    code = 'MFA_CODE_REJECTED'; hint = 'Verification failed. Check the selected method and enter the code locally again; resend an email code if needed.';
  } else if (message === 'No token found.' || message === 'Unauthorized.' || ['invalid_grant', 'invalid_token'].includes(e?.code || '')) {
    code = 'AUTH_SESSION_REJECTED'; hint = 'The authentication session was rejected or is at a different stage. Restart email, verification code and password authentication.';
  } else if (['CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN'].includes(e?.code || (e as any)?.cause?.code || '')) {
    code = 'TLS_CONNECTION_FAILED'; hint = 'TLS verification failed. Check system time and network certificates. Keep account data and do not disable certificate verification.';
  } else if (/not responding\. Please check your internet connection\./.test(message) || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(e?.code || (e as any)?.cause?.code || '') || ['AbortError','TimeoutError'].includes(e?.name || '')) {
    code = 'NETWORK_FAILURE'; hint = 'The request failed or timed out. Check your network and retry.';
  } else if (message === 'You are being rate limited.') {
    code = 'RATE_LIMITED'; hint = 'The official service is rate limiting requests. Try again later.';
  } else if (e?.name === 'ExitPromptError') {
    code = 'CANCELLED'; hint = 'Cancelled. Existing local data was preserved.';
  }
  // Never interpolate error.message, response data, URLs, or arbitrary error codes.
  return `Failed stage: ${stage}\nCategory: ${code}\n${hint}`;
}
