/**
 * Process entry of the local backend: the app (`http/app.ts` + `http/routeTable.ts`), started when run directly.
 *   GET /health            liveness + active kernel (`kernel`), { active, requested, fallbackReason } (`kernelStatus`), autosave; Host allowlist; `insecure: true` when token-less
 *   GET /capabilities      which engines and solvers this machine can run, before a run (`http/capabilitiesRoute.ts`)
 *   /live /command /undo /redo   `http/liveRoutes.ts`      /export/step   `http/exportRoutes.ts`
 *   POST /import/dwg       `http/importRoutes.ts` (binary upload of the import_dwg tool: DWG -> DXF converter, then import_dxf)
 *   GET /assets/image/:key  `http/imageAssetRoutes.ts` (texture bytes of the image asset store)
 *   POST /assets/file       `http/fileAssetRoutes.ts` (raw file -> mesh asset store, returns the `fileKey`)
 *   GET /assets/mesh-tiles/:key/:file  `http/meshTileRoutes.ts` (manifest + tiles of a streamed linked document)
 *   POST /exchange         `http/exchangeRoutes.ts` (STEP / DWG / CadQuery exchange tools for the CLI)
 *
 * Env: PORT (3001), HOST (127.0.0.1; loopback only: the backend is local, one per machine, LC1), LLULL_BODY_LIMIT (2mb),
 * LLULL_AUTH_TOKEN (the desktop app's per-launch token; a standalone launch without one generates its own and prints it, or runs with
 * `--insecure-no-token` / LLULL_INSECURE_NO_TOKEN=1: mutating routes refuse with SEC_TOKEN_REQUIRED otherwise) plus the vars in server/README.md.
 */

import './plugins'; // must stay first: installs domain plugins before liveDocument loads
import './host/loadEnv';
import { errorMessage } from '@lib/errorMessage';
import { buildApp } from './http/app';
import { launchAuthNotice, applyLaunchAuth } from './http/launchAuth';
import { startServer } from './http/lifecycle';

const app = buildApp();

// Tests import `app` (supertest).
if (require.main === module && process.env['TEST'] !== 'true') {
  const port = process.env['PORT'] ? parseInt(process.env['PORT'], 10) : 3001;
  const host = process.env['HOST'] ?? '127.0.0.1';
  const notice = launchAuthNotice(applyLaunchAuth(process.env, process.argv.slice(2)), `http://${host}:${port}`);
  if (notice !== null) console.warn(notice);
  startServer(app, port, host).catch((err: unknown) => {
    console.error('[llull-server] failed to start:', errorMessage(err));
    process.exit(1);
  });
}

export { app };
