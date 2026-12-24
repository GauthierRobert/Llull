/**
 * The Express app: middleware order + the route table (L1, L6). Building it starts nothing (no port, no kernel, no host ports);
 * `lifecycle.ts` does that.
 */

import path from 'node:path';
import express, { type Express } from 'express';
import cors from 'cors';
import { exchangeOptionsWithDwg } from '../exchange/dwgConvert';
import { buildHealthRouter } from './healthRoute';
import { ROUTES, type RouteDeps } from './routeTable';
import {
  buildRestRateLimiter,
  getAllowedOrigins,
  hostAllowlist,
  jsonErrorHandler,
  securityHeaders,
  setAssetHeaders,
  setHtmlSecurityHeaders,
} from './security';

/** Desktop: serve the built renderer (`LLULL_STATIC_DIR`) from the same origin as the API. */
function serveStatic(app: Express, staticDir: string): void {
  app.use(
    express.static(staticDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) setHtmlSecurityHeaders(res);
        else setAssetHeaders(res, filePath);
      },
    }),
  );
  app.get('/{*path}', (req, res, next) => {
    if (req.accepts('html') !== 'html') return next();
    setHtmlSecurityHeaders(res);
    res.sendFile(path.resolve(staticDir, 'index.html'));
  });
}

export function buildApp(env: NodeJS.ProcessEnv = process.env): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders());
  // Disallowed origins get no CORS headers. Before the body parser so its 400/413 errors stay readable by the UI.
  app.use(
    cors({
      origin: (origin, callback) => callback(null, !origin || getAllowedOrigins().includes(origin)),
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    }),
  );
  const hostGuard = hostAllowlist();
  app.use(buildHealthRouter(hostGuard));
  app.use(hostGuard);
  const jsonBody = express.json({ limit: env['LLULL_BODY_LIMIT'] ?? '2mb' });
  app.use((req, res, next) => (ROUTES.some((route) => route.ownBody?.(req.path) === true) ? next() : jsonBody(req, res, next)));

  const deps: RouteDeps = { limiter: buildRestRateLimiter(), exchange: exchangeOptionsWithDwg() };
  for (const route of ROUTES) {
    if (route.rateLimit === 'mount') app.use(route.mount, deps.limiter, route.build(deps));
    else app.use(route.mount, route.build(deps));
  }

  const staticDir = env['LLULL_STATIC_DIR'];
  if (staticDir !== undefined && staticDir !== '') serveStatic(app, staticDir);
  app.use((req, res) => void res.status(404).json({ error: `Not found: ${req.method} ${req.path}` }));
  app.use(jsonErrorHandler);
  return app;
}
