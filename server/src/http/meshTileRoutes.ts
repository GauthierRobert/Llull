/**
 * GET /assets/mesh-tiles/:key/manifest.json and GET /assets/mesh-tiles/:key/:id.bin (RV1 RV-M5, wire contract §5d): the streamed tiles of a
 * linked document from this machine's tile store (`LLULL_TILE_CACHE`), for the desktop viewport. Guarded like `/assets/image/:key`
 * (`guardRead`). 400 for a malformed key or file name (both are matched whole against fixed patterns before any path is built, so no
 * request can leave the store), 404 for an unknown set or tile. A set is content-addressed and written atomically, so it caches for good.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Router, type RequestHandler } from 'express';
import { isMeshTileFile, isMeshTileKey, tileCacheDir } from '../native/meshTilePort';
import { guardRead } from './security';

export function buildMeshTileRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  router.get('/assets/mesh-tiles/:key/:file', restLimiter, guardRead(), (req, res) => {
    const rawKey = req.params['key'];
    const rawFile = req.params['file'];
    const key = typeof rawKey === 'string' ? rawKey : '';
    const file = typeof rawFile === 'string' ? rawFile : '';
    if (!isMeshTileKey(key)) return void res.status(400).json({ error: 'The tile set key must be 64 lowercase hex characters.' });
    if (!isMeshTileFile(file)) return void res.status(400).json({ error: 'A tile set holds manifest.json and <id>.bin files only.' });
    readFile(path.join(tileCacheDir(), key, file)).then(
      (bytes) =>
        void res
          .status(200)
          .setHeader('Content-Type', file === 'manifest.json' ? 'application/json' : 'application/octet-stream')
          .setHeader('Cache-Control', 'private, max-age=31536000, immutable')
          .end(bytes),
      () => void res.status(404).json({ error: 'No such tile set or tile.' }),
    );
  });
  return router;
}
