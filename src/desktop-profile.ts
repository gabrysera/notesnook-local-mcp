import path from 'node:path';
import os from 'node:os';
export function desktopProfile() {
  if (process.env.NOTESNOOK_PROFILE_DIR) {
    if (!path.isAbsolute(process.env.NOTESNOOK_PROFILE_DIR)) throw new Error('Profile path must be absolute');
    return process.env.NOTESNOOK_PROFILE_DIR;
  }
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  if (!path.isAbsolute(base)) throw new Error('Local data path must be absolute');
  return path.join(base, 'notesnook-desktop-plugin', 'profile');
}
