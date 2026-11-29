/**
 * Budgeted, non-blocking writes into the source-file folder of the mesh asset store (`<cache>/files/<sha256>`, POST /assets/file).
 * The folder may hold at most `budgetBytes` (env LLULL_FILE_ASSET_BUDGET_BYTES, default 2 GiB); a write over it is refused, never partly
 * stored. Bytes already stored under their key are a no-op success whatever the budget (content-addressed: same key, same bytes).
 * Each write goes to a sibling temp file, is fsynced, then renamed into place (atomic, as `writeFileAtomic`), with `fs/promises` only.
 * Uploads in flight are reserved against the budget, so two concurrent uploads cannot both squeeze under it.
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { positiveInteger } from '../env';
import { fileAssetPath } from './store';

export const DEFAULT_FILE_ASSET_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;

/** The configured budget of the files folder in bytes. */
export const fileAssetBudget = (env: NodeJS.ProcessEnv = process.env): number =>
  positiveInteger(env['LLULL_FILE_ASSET_BUDGET_BYTES'], DEFAULT_FILE_ASSET_BUDGET_BYTES);

export type BudgetedPut =
  | { readonly kind: 'stored' | 'existing'; readonly key: string }
  | { readonly kind: 'over-budget'; readonly key: string; readonly usedBytes: number; readonly budgetBytes: number };

const reservedByDir = new Map<string, number>();
let temporaryCounter = 0;

const exists = async (file: string): Promise<boolean> =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

/** Bytes held by the stored files of `folder` (temporaries excluded); 0 when the folder does not exist yet. */
async function folderBytes(folder: string): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(folder);
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    names
      .filter((name) => !name.endsWith('.tmp'))
      .map((name) =>
        fs.stat(path.join(folder, name)).then(
          (stat) => (stat.isFile() ? stat.size : 0),
          () => 0,
        ),
      ),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

async function writeAtomically(target: string, bytes: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  temporaryCounter += 1;
  const temporary = `${target}.${process.pid}.${temporaryCounter}.tmp`;
  try {
    const handle = await fs.open(temporary, 'w');
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    if (!(await exists(target))) throw error;
  }
}

/** Store `bytes` under their sha256 in the files folder of the store at `dir`, within `budgetBytes`. */
export async function putFileWithinBudget(dir: string, bytes: Uint8Array, budgetBytes: number): Promise<BudgetedPut> {
  const key = createHash('sha256').update(bytes).digest('hex');
  const target = fileAssetPath(dir, key);
  if (await exists(target)) return { kind: 'existing', key };
  const reserved = reservedByDir.get(dir) ?? 0;
  reservedByDir.set(dir, reserved + bytes.length);
  try {
    const usedBytes = (await folderBytes(path.dirname(target))) + reserved;
    if (usedBytes + bytes.length > budgetBytes) return { kind: 'over-budget', key, usedBytes, budgetBytes };
    await writeAtomically(target, bytes);
    return { kind: 'stored', key };
  } finally {
    const left = (reservedByDir.get(dir) ?? bytes.length) - bytes.length;
    if (left <= 0) reservedByDir.delete(dir);
    else reservedByDir.set(dir, left);
  }
}
