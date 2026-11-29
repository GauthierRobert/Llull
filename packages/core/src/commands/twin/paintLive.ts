/** The document as a render draws it with the active live colour map (RV1 RV-M7), shared by render_view, render_realistic and render_animation. */

import type { CadDocument } from '../../model/types';
import { documentWithLiveColours } from '../../geometry/liveColours';
import { parseDataTime } from '../../lib/dataTime';
import { z } from '../schema';
import { isRecord } from '../../lib/isRecord';
import type { CommandResult, ExecutionContext } from '../types';

export const dataTimeParam = z
  .union([z.string(), z.number()])
  .optional()
  .describe(
    'Data time the live colour map (colour_by_live_value) is painted at: ISO-8601 with an explicit offset (2026-11-28T10:00:00Z) or epoch milliseconds. ' +
      'Default: the replay head (replay_time_range), else the latest sample. Ignored without an active colour map.',
  );

export interface LiveWarning {
  readonly code: 'TWIN_STORE_UNAVAILABLE';
  readonly message: string;
}

export type Painted =
  | { readonly document: CadDocument; readonly warnings: readonly LiveWarning[] }
  | { readonly code: 'TWIN_TIME_INVALID'; readonly message: string };

/** The warning when a colour map is active but the host has no time-series store, so the picture keeps its normal colours. */
export function unpaintedWarning(doc: CadDocument, ctx: ExecutionContext | undefined): readonly LiveWarning[] {
  const twin = doc.twin;
  if (twin === undefined || twin.activeColourMapId === undefined || twin.colourMaps[twin.activeColourMapId] === undefined) return [];
  if ((ctx?.timeSeries ?? null) !== null) return [];
  return [
    {
      code: 'TWIN_STORE_UNAVAILABLE',
      message:
        'a live colour map is active but this host has no time-series store (ctx.timeSeries): the entities are drawn in their normal colours',
    },
  ];
}

/** `result` with `warnings` appended to data.warnings and named in the summary; the same object when there are none. */
export function withLiveWarnings(result: CommandResult, warnings: readonly LiveWarning[]): CommandResult {
  if (warnings.length === 0 || result.error !== undefined) return result;
  const data: Record<string, unknown> = isRecord(result.data) ? result.data : {};
  const known = Array.isArray(data['warnings']) ? (data['warnings'] as unknown[]) : [];
  return {
    ...result,
    summary: `${result.summary} ${warnings.map((w) => `${w.code}: ${w.message}.`).join(' ')}`,
    data: { ...data, warnings: [...known, ...warnings] },
  };
}

/** `doc` painted at `dataTime`; the same object when there is no active map. A bad time is refused even then. */
export function paintLive(doc: CadDocument, dataTime: string | number | undefined, ctx: ExecutionContext | undefined): Painted {
  const atMs = dataTime === undefined ? null : parseDataTime(dataTime);
  if (dataTime !== undefined && atMs === null)
    return {
      code: 'TWIN_TIME_INVALID',
      message: `dataTime '${String(dataTime)}' is neither ISO-8601 with an explicit offset nor epoch milliseconds`,
    };
  return { document: documentWithLiveColours(doc, ctx?.timeSeries ?? null, atMs), warnings: unpaintedWarning(doc, ctx) };
}
