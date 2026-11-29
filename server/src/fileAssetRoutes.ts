/**
 * POST /assets/file (RV-M78-FU): put a source file into this machine's mesh asset store (`<cache>/files/<sha256>`) so a command can read it by
 * `fileKey` (bind_data_source, refresh_data_source, import_mesh_file, link_document...). Body: raw `application/octet-stream`, 1 byte to 32 MiB.
 * Guarded like every mutation (`guardMutation`: bearer token / allowed origin, loopback host allowlist). Replies `{ key, bytes }`; 400 for no
 * body, 413 above the cap. The store is content-addressed, so posting the same bytes twice stores them once.
 */

import express, { Router, type RequestHandler } from 'express';
import type { FileAssetResponseBody } from '@protocol/restProtocol';
import { MAX_ASSET_FILE_BYTES } from '@protocol/restProtocol';
import { defaultMeshAssetStore } from './meshAssets/store';
import { guardMutation } from './security';

export function buildFileAssetRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  const raw = express.raw({ type: 'application/octet-stream', limit: MAX_ASSET_FILE_BYTES });
  router.post('/assets/file', restLimiter, guardMutation(), raw, (req, res) => {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0)
      return void res.status(400).json({ error: 'Send the file as a non-empty application/octet-stream body.' });
    const key = defaultMeshAssetStore().putFile(body);
    res.status(200).json({ key, bytes: body.length } satisfies FileAssetResponseBody);
  });
  return router;
}
