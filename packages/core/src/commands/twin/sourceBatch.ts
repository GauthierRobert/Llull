/** Parse source text and store it as one series batch (shared by bind_data_source and refresh_data_source). */

import type { CadDocument } from '../../model/types';
import type { TagStats } from '../../model/twin';
import type { TimeSeriesPort } from '../../geometry/timeSeries';
import type { CommandResult } from '../types';
import { parseSeriesText, type SeriesFormat } from './parseSeries';
import { TWIN_MAX_TEXT_BYTES } from '../../model/twin';
import { refuse, statsOf } from './twinModel';
import { getMeshAssetPort } from '../../geometry/mesh/assets';
import type { ExecutionContext } from '../types';

/** Inline `text` is recorded in the document step: up to 1 MiB; bigger files go through `fileKey` (the asset store keeps the bytes). */
export const TWIN_MAX_INLINE_BYTES = 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The source text of `text` (inline) or `fileKey` (raw file bytes in the mesh asset store, as link_document), exactly one of them.
 * @failure TWIN_PARAMS_INVALID (neither / both / bad key) | TWIN_LIMIT (inline over 1 MiB, file over 32 MiB) | TWIN_ASSET_UNAVAILABLE
 */
export function sourceText(
  doc: CadDocument,
  command: string,
  params: { readonly text?: string | undefined; readonly fileKey?: string | undefined },
  ctx: ExecutionContext | undefined,
): string | CommandResult {
  const { text, fileKey } = params;
  if ((text === undefined) === (fileKey === undefined))
    return refuse(
      doc,
      command,
      'TWIN_PARAMS_INVALID',
      'give exactly one of `text` or `fileKey`',
      'pass text (small data), or file=<path> on the CLI',
    );
  if (text !== undefined) {
    if (text.length <= TWIN_MAX_INLINE_BYTES / 3 || new TextEncoder().encode(text).length <= TWIN_MAX_INLINE_BYTES) return text;
    return refuse(
      doc,
      command,
      'TWIN_LIMIT',
      'inline text is larger than 1 MiB',
      'give the file with file=<path> in the CLI (fileKey, up to 32 MiB)',
    );
  }
  if (!SHA256.test(fileKey as string))
    return refuse(
      doc,
      command,
      'TWIN_PARAMS_INVALID',
      'fileKey must be 64 lowercase hex characters (the sha256 of the file)',
      'use file=<path> in the CLI',
    );
  const assets = ctx?.meshAssets ?? getMeshAssetPort();
  if (assets === null)
    return refuse(
      doc,
      command,
      'TWIN_ASSET_UNAVAILABLE',
      'this host has no mesh asset store, so the file cannot be read',
      'run through the llull CLI or the desktop app',
    );
  const bytes = assets.readFile(fileKey as string);
  if (bytes === null)
    return refuse(
      doc,
      command,
      'TWIN_ASSET_UNAVAILABLE',
      `the asset store holds no file ${fileKey}`,
      'give the file again with file=<path> (the CLI and the backend must share LLULL_MESH_CACHE)',
    );
  if (bytes.length > TWIN_MAX_TEXT_BYTES)
    return refuse(
      doc,
      command,
      'TWIN_LIMIT',
      `the file is larger than ${TWIN_MAX_TEXT_BYTES / 1024 / 1024} MiB`,
      'split the data over several sources',
    );
  return new TextDecoder().decode(bytes);
}

export interface StoredBatch {
  readonly key: string;
  readonly stats: TagStats[];
  readonly count: number;
  readonly skippedColumns: ReadonlyArray<string>;
}

/** The text parsed and written through `port`, or the TWIN_PARSE / TWIN_LIMIT refusal. */
export function storeText(
  doc: CadDocument,
  command: string,
  port: TimeSeriesPort,
  text: string,
  spec: SeriesFormat,
): StoredBatch | CommandResult {
  const parsed = parseSeriesText(text, spec);
  if (!parsed.ok)
    return refuse(
      doc,
      command,
      parsed.code,
      parsed.message,
      parsed.code === 'TWIN_LIMIT'
        ? 'split the data over several sources'
        : parsed.code === 'TWIN_TIME_INVALID'
          ? 'use times like 2026-11-28T10:00:00Z, 2026-11-28T11:00:00+01:00 or epoch milliseconds'
          : 'fix the text: a header row with the time column (and tag + value columns for long format), finite numbers',
    );
  return { key: port.write(parsed.samples), stats: statsOf(parsed.samples), count: parsed.count, skippedColumns: parsed.skipped };
}

const BATCH_KEY = /^[0-9a-f]{64}$/;

/** `batch` (a series-store key recorded by the first run) read back as a StoredBatch, so a replay never re-parses the text or re-reads the file. */
export function recordedBatch(doc: CadDocument, command: string, port: TimeSeriesPort, batch: string): StoredBatch | CommandResult {
  const samples = BATCH_KEY.test(batch) ? port.read(batch) : null;
  if (samples === null)
    return refuse(
      doc,
      command,
      'TWIN_ASSET_UNAVAILABLE',
      `the series store holds no batch ${batch}`,
      'this machine does not hold the recorded samples: bind the file again',
    );
  const stats = statsOf(samples);
  return { key: batch, stats, count: stats.reduce((sum, entry) => sum + entry.count, 0), skippedColumns: [] };
}

/** The recorded step keeps the batch key instead of the text / file key (the samples live in the series store). */
export const batchExtras = (key: string): { readonly text: undefined; readonly fileKey: undefined; readonly batch: string } => ({
  text: undefined,
  fileKey: undefined,
  batch: key,
});
