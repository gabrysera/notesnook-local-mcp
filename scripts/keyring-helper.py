#!/usr/bin/python3
"""Private pipe protocol; never put passwords in argv, errors or logs."""
import ctypes as C
import ctypes.util
import json
import re
import sys

def main():
    request = json.loads(sys.stdin.read(16384))
    library = ctypes.util.find_library('secret-1')
    if not library:
        raise RuntimeError()
    lib = C.CDLL(library)
    if request.get('action') == 'available':
        print('{"available":true}')
        return
    profile = request.get('profile', '')
    if not re.fullmatch(r'[a-f0-9]{64}', profile):
        raise RuntimeError()
    void, string = C.c_void_p, C.c_char_p
    lib.secret_schema_new.restype = void
    lib.secret_schema_new.argtypes = [string, C.c_int]
    schema = lib.secret_schema_new(b'org.notesnook.Bridge', C.c_int(0), string(b'profile'), C.c_int(0), void())
    if not schema:
        raise RuntimeError()
    lib.secret_schema_unref.argtypes = [void]
    lib.secret_password_free.argtypes = [void]
    error = void()
    attrs = [string(b'profile'), string(profile.encode()), void()]
    try:
        action = request['action']
        if action == 'lookup':
            lib.secret_password_lookup_sync.restype = void
            lib.secret_password_lookup_sync.argtypes = [void, void, C.POINTER(void)]
            result = lib.secret_password_lookup_sync(schema, None, C.byref(error), *attrs)
            if error:
                raise RuntimeError()
            try:
                value = C.string_at(result).decode() if result else None
            finally:
                if result:
                    lib.secret_password_free(result)
            print(json.dumps({'secret': value}))
        elif action == 'store':
            secret = request.get('secret', '')
            if not isinstance(secret, str) or len(secret) < 12 or '\0' in secret or len(secret) > 4096:
                raise RuntimeError()
            lib.secret_password_store_sync.restype = C.c_int
            lib.secret_password_store_sync.argtypes = [void, string, string, string, void, C.POINTER(void)]
            ok = lib.secret_password_store_sync(schema, None, b'Notesnook bridge local unlock', secret.encode(), None, C.byref(error), *attrs)
            if error or not ok:
                raise RuntimeError()
            print('{"stored":true}')
        elif action == 'clear':
            lib.secret_password_clear_sync.restype = C.c_int
            lib.secret_password_clear_sync.argtypes = [void, void, C.POINTER(void)]
            lib.secret_password_clear_sync(schema, None, C.byref(error), *attrs)
            if error:
                raise RuntimeError()
            print('{"cleared":true}')
        else:
            raise RuntimeError()
    finally:
        lib.secret_schema_unref(schema)

try:
    main()
except Exception:
    # Do not expose native errors, secret values or account information.
    print('{"error":"KEYRING_UNAVAILABLE"}')
    sys.exit(1)
