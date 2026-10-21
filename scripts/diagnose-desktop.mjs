import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {diagnosisCli} from './desktop-diagnosis.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
await diagnosisCli(path.join(root,'desktop-marketplace/plugins/notesnook-desktop-local'),{workingRoot:root});
