/**
 * Every router of the backend, declared once: where it mounts, who parses its request body and where its rate limit is applied. `app.ts` mounts
 * them in this order. A new route = one router module and one entry here.
 */

import type { RequestHandler, Router } from 'express';
import type { ExchangeOptions } from '../exchange/pythonExchange';
import { buildCapabilitiesRouter } from './capabilitiesRoute';
import { buildCfdFileRouter } from './cfdFileRoutes';
import { buildViewportRouter } from './captureRoutes';
import { buildCrashRouter } from './crashRoutes';
import { buildExchangeRouter } from './exchangeRoutes';
import { buildExportRouter } from './exportRoutes';
import { buildFileAssetRouter } from './fileAssetRoutes';
import { buildImageAssetRouter } from './imageAssetRoutes';
import { buildImportRouter } from './importRoutes';
import { buildLiveRouter } from './liveRoutes';
import { buildMeshTileRouter } from './meshTileRoutes';
import { buildPreviewRouter } from './previewRoutes';
import { buildRecoveryRouter } from './recoveryRoutes';
import { buildSigningRouter } from './signingRoutes';
import { buildVaultRouter } from './vaultRoutes';

export interface RouteDeps {
  readonly limiter: RequestHandler;
  readonly exchange: ExchangeOptions;
}

export interface RouteEntry {
  readonly name: string;
  /** Path prefix the router is mounted under ('/' = the router declares full paths). */
  readonly mount: string;
  /** `route`: the router puts the shared limiter on each of its routes. `mount`: the limiter guards the whole prefix. */
  readonly rateLimit: 'route' | 'mount';
  /** Request paths whose body this router parses itself (larger or binary): the app-wide JSON parser skips them. */
  readonly ownBody?: (path: string) => boolean;
  readonly build: (deps: RouteDeps) => Router;
}

const perRoute = (name: string, build: (limiter: RequestHandler) => Router): RouteEntry => ({
  name,
  mount: '/',
  rateLimit: 'route',
  build: (deps) => build(deps.limiter),
});

export const ROUTES: readonly RouteEntry[] = [
  perRoute('live', buildLiveRouter),
  perRoute('capabilities', buildCapabilitiesRouter),
  perRoute('cfd-file', buildCfdFileRouter),
  perRoute('image-asset', buildImageAssetRouter),
  perRoute('file-asset', buildFileAssetRouter),
  perRoute('mesh-tile', buildMeshTileRouter),
  // a 4096 x 4096 PNG frame is larger than the command limit
  { ...perRoute('viewport', buildViewportRouter), ownBody: (path) => path.startsWith('/viewport/frame/') },
  perRoute('recovery', buildRecoveryRouter),
  perRoute('preview', buildPreviewRouter),
  perRoute('signing', buildSigningRouter),
  perRoute('crash', buildCrashRouter),
  { name: 'export', mount: '/export', rateLimit: 'mount', build: () => buildExportRouter() },
  {
    name: 'import',
    mount: '/import',
    rateLimit: 'route',
    ownBody: (path) => path === '/import/dwg',
    build: (deps) => buildImportRouter(deps.limiter, deps.exchange),
  },
  { name: 'exchange', mount: '/', rateLimit: 'route', build: (deps) => buildExchangeRouter(deps.limiter, deps.exchange) },
  perRoute('vault', buildVaultRouter),
];
