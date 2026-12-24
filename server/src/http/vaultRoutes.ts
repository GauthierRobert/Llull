/**
 * The desktop's File > Vault > Check In, run where the plugins are installed (L6, L10): the backend checks its live document in (the `plm`
 * plugin's `checkpoint_iteration` / `externalize_snapshots` run here, never in the Electron main process) and answers the checked-in document,
 * which the desktop then loads with `load_document` like any File > Open.
 *   POST /vault/check-in  `{ dir, holder }` -> `{ message, json? }`: `json` = the serialized checked-in document, absent on a refusal (mutation guard)
 */

import { Router, type RequestHandler } from 'express';
import { serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { getLiveDoc } from '../live/liveDocument';
import { guardMutation } from './security';
import type { LockHolder } from '../plm/vault/locks';
import { VaultError, checkIn, checkOut, initVault, readRefs } from '../plm/vault/vault';

/** What a check-in answers the desktop: the message to show, and the checked-in document to load when it succeeded. */
export interface VaultCheckInAnswer {
  readonly message: string;
  readonly json?: string;
}

/**
 * Check `document` in to the vault at `dir`: a managed item only; an item that was never checked in is locked for `holder` first.
 * @failure an unmanaged document, a vault refusal (PLM_VAULT_LOCKED, PLM_HISTORY_IMMUTABLE, ...) -> a message only, nothing to load
 */
export function checkInDocument(dir: string, holder: LockHolder, now: Date, document: CadDocument): VaultCheckInAnswer {
  try {
    const vault = initVault(dir);
    const partNumber = document.plm?.item.partNumber;
    if (partNumber === undefined) return { message: 'Only a managed item can be checked in (set_item_identity makes the document one).' };
    if (readRefs(vault, partNumber)?.head == null) checkOut(vault, partNumber, holder, now);
    const done = checkIn(vault, document, holder, now);
    return {
      message: `${partNumber} rev ${done.revision} iteration ${done.iteration} checked in (head ${done.head.slice(0, 12)}…). The lock is released.`,
      json: serializeDocument(done.document),
    };
  } catch (error) {
    if (error instanceof VaultError) return { message: `${error.code}: ${error.message}` };
    throw error;
  }
}

const isHolder = (value: unknown): value is LockHolder =>
  isRecord(value) &&
  ['userId', 'name', 'host', 'session'].every((key) => typeof value[key] === 'string' && value[key] !== '') &&
  typeof value['pid'] === 'number';

export function buildVaultRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  router.post('/vault/check-in', restLimiter, guardMutation(), (req, res) => {
    const body = req.body as unknown;
    const dir = isRecord(body) ? body['dir'] : undefined;
    const holder = isRecord(body) ? body['holder'] : undefined;
    if (typeof dir !== 'string' || dir === '' || !isHolder(holder))
      return void res.status(400).json({ error: 'Body must be { dir: vault folder, holder: { userId, name, host, session, pid } }.' });
    res.status(200).json(checkInDocument(dir, holder, new Date(), getLiveDoc()));
  });
  return router;
}
