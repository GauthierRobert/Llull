/** The server exchange directory (`LLULL_EXCHANGE_DIR`) as the `ExchangeFilesPort`: tool `path` arguments read inside it, export_step saves into it. */

import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ExchangeFilesPort } from '@protocol/index';

/** Resolve `relative` strictly inside `root` (no absolute paths, no `..` escape). */
export function resolveInside(root: string, relative: string): string {
  const resolved = path.resolve(root, relative);
  const fromRoot = path.relative(root, resolved);
  if (path.isAbsolute(relative) || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) {
    throw new Error(`path "${relative}" must stay inside the exchange directory`);
  }
  return resolved;
}

/** `resolveInside`, re-checked after following symlinks; writes refuse an existing symlink target. */
export async function confinedPath(root: string, relative: string, mode: 'read' | 'write'): Promise<string> {
  const target = resolveInside(root, relative);
  const realRoot = await realpath(root);
  const checked = mode === 'read' ? await realpath(target) : await realpath(path.dirname(target));
  const fromRealRoot = path.relative(realRoot, checked);
  if (fromRealRoot.startsWith('..') || path.isAbsolute(fromRealRoot)) {
    throw new Error(`path "${relative}" resolves outside the exchange directory (symbolic link)`);
  }
  if (mode === 'write' && (await lstat(target).catch(() => null))?.isSymbolicLink() === true) {
    throw new Error(`path "${relative}" is a symbolic link; refusing to overwrite it`);
  }
  return target;
}

/** The port over `root` (created on the first write); null when the server has no exchange directory. */
export function createExchangeFilesPort(root: string | null): ExchangeFilesPort | null {
  if (root === null) return null;
  return {
    async readExchangeFile(relative, encoding): Promise<string> {
      return readFile(await confinedPath(root, relative, 'read'), encoding);
    },
    async writeExchangeFile(fileName, base64): Promise<string> {
      await mkdir(root, { recursive: true });
      const target = await confinedPath(root, fileName, 'write');
      await writeFile(target, Buffer.from(base64, 'base64'));
      return target;
    },
  };
}
