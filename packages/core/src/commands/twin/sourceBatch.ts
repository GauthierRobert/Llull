/** Parse source text and store it as one series batch (shared by bind_data_source and refresh_data_source). */

import type { CadDocument } from '../../model/types';
import type { TagStats } from '../../model/twin';
import type { TimeSeriesPort } from '../../geometry/timeSeries';
import type { CommandResult } from '../types';
import { parseSeriesText, type SeriesFormat } from './parseSeries';
import { refuse, statsOf } from './twinModel';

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
