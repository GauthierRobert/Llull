/** The document as a render draws it with the active live colour map (RV1 RV-M7), shared by render_view, render_realistic and render_animation. */

import type { CadDocument } from '../../model/types';
import { documentWithLiveColours } from '../../geometry/liveColours';
import { parseDataTime } from '../../lib/dataTime';
import { z } from '../schema';
import type { ExecutionContext } from '../types';

export const dataTimeParam = z
  .union([z.string(), z.number()])
  .optional()
  .describe(
    'Data time the live colour map (colour_by_live_value) is painted at: ISO-8601 with an explicit offset (2026-11-28T10:00:00Z) or epoch milliseconds. ' +
      'Default: the replay head (replay_time_range), else the latest sample. Ignored without an active colour map.',
  );

export type Painted = { readonly document: CadDocument } | { readonly code: 'TWIN_TIME_INVALID'; readonly message: string };

/** `doc` painted at `dataTime`; the same object when there is no active map. A bad time is refused even then. */
export function paintLive(doc: CadDocument, dataTime: string | number | undefined, ctx: ExecutionContext | undefined): Painted {
  const atMs = dataTime === undefined ? null : parseDataTime(dataTime);
  if (dataTime !== undefined && atMs === null)
    return {
      code: 'TWIN_TIME_INVALID',
      message: `dataTime '${String(dataTime)}' is neither ISO-8601 with an explicit offset nor epoch milliseconds`,
    };
  return { document: documentWithLiveColours(doc, ctx?.timeSeries ?? null, atMs) };
}
