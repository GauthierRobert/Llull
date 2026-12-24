/**
 * POST /assets/file (RV-M78-FU): put a source file into this machine's mesh asset store (`<cache>/files/<sha256>`) so a command can read it by
 * `fileKey` (bind_data_source, refresh_data_source, import_mesh_file, link_document...). Body: raw `application/octet-stream`, 1 byte to 32 MiB.
 * Guarded like every mutation (`guardMutation`: bearer token / allowed origin, loopback host allowlist). Replies `{ key, bytes }`; 400 for no
 * body, 413 above the cap, 507 `{ code: 'ASSET_BUDGET_EXCEEDED' }` when the files folder would outgrow LLULL_FILE_ASSET_BUDGET_BYTES (default
 * 2 GiB). The store is content-addressed: posting bytes already stored is a no-op success, whatever the budget. Written async + atomic.
 */

import express, { Router, type RequestHandler } from 'express';
import type { FileAssetBudgetErrorBody, FileAssetResponseBody } from '@protocol/restProtocol';
import { MAX_ASSET_FILE_BYTES } from '@protocol/restProtocol';
import { fileAssetBudget, putFileWithinBudget } from '../meshAssets/fileBudget';
import { defaultMeshAssetStore } from '../meshAssets/store';
import { guardMutation } from './security';

export function buildFileAssetRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  const raw = express.raw({ type: 'application/octet-stream', limit: MAX_ASSET_FILE_BYTES });
  router.post('/assets/file', restLimiter, guardMutation(), raw, (req, res, next) => {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0)
      return void res.status(400).json({ error: 'Send the file as a non-empty application/octet-stream body.' });
    putFileWithinBudget(defaultMeshAssetStore().dir, body, fileAssetBudget())
      .then((put) => {
        if (put.kind !== 'over-budget')
          return void res.status(200).json({ key: put.key, bytes: body.length } satisfies FileAssetResponseBody);
        res
          .status(507)
          .json({
            error: `The local file store holds ${put.usedBytes} bytes; ${body.length} more would exceed its budget of ${put.budgetBytes} bytes (LLULL_FILE_ASSET_BUDGET_BYTES). Remove unused files from the cache or raise the budget.`,
            code: 'ASSET_BUDGET_EXCEEDED',
            usedBytes: put.usedBytes,
            budgetBytes: put.budgetBytes,
          } satisfies FileAssetBudgetErrorBody);
      })
      .catch(next);
  });
  return router;
}
