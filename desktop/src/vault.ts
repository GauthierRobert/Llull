/**
 * File > Vault (09 PLM M3): check the open document in to, or a managed item out of, this machine's vault. Electron-free: the dialogs and the live
 * document are injected. The vault itself (objects, refs, locks, audit) is `server/src/plm/vault`. Check-in runs in the backend (`POST
 * /vault/check-in`: its `checkpoint_iteration` / `externalize_snapshots` are `plm` plugin commands, and only the backend installs plugins); the
 * checked-in document reaches the app through `load_document`. This process runs no command.
 */

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { LockHolder } from '@server/plm/vault/locks';
import { VaultError, checkOut, initVault } from '@server/plm/vault/vault';
import type { VaultCheckInAnswer } from '@server/plm/vault/vaultRoutes';

export interface VaultDeps {
  /** The vault folder (created on first use). */
  readonly dir: string;
  /** This launch's identity for locks: two launches of the app on one vault are two holders. */
  readonly holder: LockHolder;
  readonly now?: () => Date;
  /** Check the app's live document in to the vault at `dir` for `holder` (the backend's `POST /vault/check-in`). */
  readonly checkIn: (dir: string, holder: LockHolder) => Promise<VaultCheckInAnswer>;
  /** Replace the live document with `json` (a serialized document): `load_document`. */
  readonly loadDocument: (json: string) => Promise<void>;
}

const clock = (deps: VaultDeps): Date => (deps.now ?? ((): Date => new Date()))();

/** Part number of an item folder name (the inverse of `itemStem`). */
export const partNumberOf = (stem: string): string =>
  stem.replace(/%([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

/** The items the vault already holds (folder names decoded to part numbers). */
export function vaultItems(dir: string): string[] {
  const root = path.join(dir, 'items');
  return existsSync(root) ? readdirSync(root).map(partNumberOf).sort() : [];
}

/** A vault refusal as one line for a dialog (the stable code first); anything else is rethrown. */
function describe(error: unknown): string {
  if (error instanceof VaultError) return `${error.code}: ${error.message}`;
  throw error;
}

/**
 * Check the open document in: a managed item only; an item that was never checked in is locked for this launch first. The result (checkpointed, with
 * externalized snapshots) replaces the live document. Returns the message to show.
 */
export async function vaultCheckIn(deps: VaultDeps): Promise<string> {
  try {
    const answer = await deps.checkIn(deps.dir, deps.holder);
    if (answer.json !== undefined) await deps.loadDocument(answer.json);
    return answer.message;
  } catch (error) {
    if (error instanceof VaultError) return describe(error);
    return `Check-in failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Check `partNumber` out: take its lock and load the head document into the app. A new item (no head) only gets the lock. */
export async function vaultCheckOut(deps: VaultDeps, partNumber: string): Promise<string> {
  try {
    const vault = initVault(deps.dir);
    const out = checkOut(vault, partNumber, deps.holder, clock(deps));
    if (out.document === null)
      return `${partNumber} is new to this vault: locked for you until ${out.lock.leaseUntil}. Build it, then File > Vault > Check In.`;
    await deps.loadDocument(out.document);
    return `${partNumber} checked out (lease until ${out.lock.leaseUntil}).`;
  } catch (error) {
    return describe(error);
  }
}
