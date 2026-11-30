/**
 * `llull pack OUT.zip [--doc FILE] [--with-scans] [--store DIR] [--max-bytes N]` and `llull unpack ARCHIVE.zip [--to FILE] [--store DIR] [--force]`:
 * the document with the point-cloud assets it references, as one archive (plant 10 §13.9). Files only: the desktop app's open document is saved
 * first (`--doc` names the file). The CLI moves bytes; the document is never changed.
 */

import path from 'node:path';
import { createFeArtifactStore, feaCacheDir } from '../fea/artifactStore';
import { type BundleResult, type OpenBundleResult, openResultsBundle, writeResultsBundle } from '../fea/resultsBundle';
import { packDocument, unpackDocument } from '../scan/scanPack';
import { scanCacheDir } from '../scan/scanStore';
import { type ParsedArgv, booleanFlag, cliTarget, stringFlag } from './argv';

export interface PackCliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const OK = 0;
const FAILED = 1;
const USAGE = 2;

function maxBytesOf(args: ParsedArgv): number | undefined | null {
  const raw = stringFlag(args, 'max-bytes');
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

const isBundle = (file: string, args: ParsedArgv): boolean => /\.llullz$/i.test(file) || booleanFlag(args, 'with-results');

function printBundle(result: BundleResult | OpenBundleResult, say: (value: unknown, text: string) => void, io: PackCliIo): number {
  if (!result.ok) {
    io.stderr(`${result.code}: ${result.message}`);
    return FAILED;
  }
  if ('restored' in result) {
    say(
      result,
      `open: ${result.documentOut}; restored ${result.restored.length} result artifact(s)` +
        `${result.alreadyPresent.length > 0 ? `, ${result.alreadyPresent.length} already in the cache` : ''}` +
        `${result.missing.length > 0 ? `; ${result.missing.length} referenced artifact(s) were not bundled (re-run fea_mesh / fea_solve)` : ''}.`,
    );
  } else {
    say(
      result,
      `pack: ${result.out} (${result.bytes} bytes): the document and ${result.artifacts.length} result artifact(s)` +
        `${result.missing.length > 0 ? `; WARNING ${result.missing.length} referenced artifact(s) are not in this machine's cache and were not bundled: ${result.missing.join(', ')}` : ''}.`,
    );
  }
  return OK;
}

/** `.llullz` (or --with-results; exit 1 with `LLZ_*` on a refusal): the document with its FE / CFD result artifacts (docs/aerospace/05-fea-cae-handoff §6 "Save with results"). */
function runBundleCli(args: ParsedArgv, file: string, io: PackCliIo, say: (value: unknown, text: string) => void): number {
  const verb = args.positionals[0];
  if (booleanFlag(args, 'with-scans')) {
    io.stderr('--with-scans packs the point-cloud zip; a .llullz / --with-results bundle carries result artifacts: run them separately.');
    return USAGE;
  }
  const maxBytes = maxBytesOf(args);
  const maxEntriesRaw = stringFlag(args, 'max-entries');
  const maxEntries = maxEntriesRaw === undefined ? undefined : Number(maxEntriesRaw);
  if (maxBytes === null || (maxEntries !== undefined && !(Number.isInteger(maxEntries) && maxEntries > 0))) {
    io.stderr('--max-bytes / --max-entries need a positive integer.');
    return USAGE;
  }
  const feaStore = stringFlag(args, 'fea-store');
  const store = createFeArtifactStore(feaStore !== undefined ? path.resolve(feaStore) : feaCacheDir({ ...process.env, ...io.env }));
  const caps = { ...(maxBytes !== undefined ? { maxBytes } : {}), ...(maxEntries !== undefined ? { maxEntries } : {}) };
  if (verb === 'pack')
    return printBundle(writeResultsBundle({ document: cliTarget(args, io.env).doc, out: file, store, ...caps }), say, io);
  const documentOut =
    stringFlag(args, 'to') ?? path.join(path.dirname(path.resolve(file)), `${path.basename(file, path.extname(file))}.llull`);
  return printBundle(openResultsBundle({ archive: file, documentOut, store, overwrite: booleanFlag(args, 'force'), ...caps }), say, io);
}

/** Exit code: 0 done, 1 refused (`SCN_PACK_*`), 2 bad usage. */
export function runPackCli(args: ParsedArgv, io: PackCliIo): number {
  const verb = args.positionals[0];
  const file = args.positionals[1];
  const json = booleanFlag(args, 'json');
  const say = (value: unknown, text: string): void => io.stdout(json ? JSON.stringify(value) : text);
  const store = stringFlag(args, 'store') ?? scanCacheDir({ ...process.env, ...io.env });
  const maxBytes = maxBytesOf(args);
  if (file === undefined || file.startsWith('--')) {
    io.stderr(
      verb === 'pack'
        ? 'pack needs the archive to write: llull pack OUT.zip [--doc FILE] [--with-scans]'
        : 'unpack needs an archive: llull unpack ARCHIVE.zip [--to FILE]',
    );
    return USAGE;
  }
  if (maxBytes === null) {
    io.stderr('--max-bytes needs a positive integer.');
    return USAGE;
  }
  if (cliTarget(args, io.env).server !== undefined) {
    io.stderr(`${verb} works on files: save the document in the app and pass --doc FILE (no --app / --server).`);
    return USAGE;
  }
  if (isBundle(file, args)) return runBundleCli(args, file, io, say);
  if (verb === 'pack') {
    const result = packDocument({
      document: cliTarget(args, io.env).doc,
      out: file,
      withScans: booleanFlag(args, 'with-scans'),
      store,
      ...(maxBytes !== undefined ? { maxBytes } : {}),
    });
    if (!result.ok) {
      io.stderr(`${result.code}: ${result.message}`);
      return FAILED;
    }
    say(
      result,
      `pack: ${result.out} (${result.bytes} bytes): the document and ${result.included.length} of ${result.assetKeys.length} referenced scan asset(s)` +
        `${result.included.length < result.assetKeys.length ? ' (pass --with-scans to carry the scans)' : ''}.`,
    );
    return OK;
  }
  const documentOut =
    stringFlag(args, 'to') ?? path.join(path.dirname(path.resolve(file)), `${path.basename(file, path.extname(file))}.llull`);
  const result = unpackDocument({
    archive: file,
    documentOut,
    store,
    overwrite: booleanFlag(args, 'force'),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
  });
  if (!result.ok) {
    io.stderr(`${result.code}: ${result.message}`);
    return FAILED;
  }
  say(
    result,
    `unpack: ${result.documentOut}; installed ${result.installed.length} scan asset(s) in ${store}` +
      `${result.alreadyPresent.length > 0 ? `, ${result.alreadyPresent.length} already there` : ''}` +
      `${result.notIncluded.length > 0 ? `; ${result.notIncluded.length} referenced asset(s) were not packed: llull scan import <source> on this machine` : ''}.`,
  );
  return OK;
}
