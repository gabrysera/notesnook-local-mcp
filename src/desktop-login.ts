import './desktop-environment.js';
// Interactive account authentication runs in a local terminal, never MCP stdin.
import { desktopProfile } from './desktop-profile.js';
process.env.NOTESNOOK_PROFILE_DIR = desktopProfile();
process.env.NOTESNOOK_REMEMBER_PROFILE = '1';
await import('./login.js');
