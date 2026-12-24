/**
 * Where the running backend's files are. This module stays at the root of `src/`, next to the process entries, so `__dirname` means the same directory
 * level in every run: `server/src` under tsx / vitest, `server/dist` in the server and CLI bundles, `<app>/server/dist` when packaged. Every path the
 * backend derives from its own location goes through here: a module in a subfolder has a different `__dirname` in source than in a bundle.
 */

import path from 'node:path';

/** The folder of the process entries (`index`, `nativeKernelWorker`). */
export const ENTRY_DIR = __dirname;

/** `server/` (holds `package.json`, `python/`, `fonts/`). */
export const SERVER_ROOT = path.resolve(__dirname, '..');
