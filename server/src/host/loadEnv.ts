/**
 * @sideeffect loads `<repo>/.env` (then `server/.env`) into process.env before any module reads it.
 * Existing environment variables win; missing files are ignored. Skipped under tests.
 */
import fs from 'fs';
import path from 'path';
import { isTestRun } from '../shared/env';
import { SERVER_ROOT } from '../serverPaths';

const ENV_FILE_CANDIDATES = [path.resolve(SERVER_ROOT, '..', '.env'), path.resolve(SERVER_ROOT, '.env')];

if (!isTestRun()) {
  for (const envFilePath of ENV_FILE_CANDIDATES) {
    if (fs.existsSync(envFilePath)) process.loadEnvFile(envFilePath);
  }
}
