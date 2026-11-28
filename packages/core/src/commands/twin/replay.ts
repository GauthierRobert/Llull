/** replay_time_range and clear_replay (RV1 RV-M7): the replay head of the twin slice. */

import { formatDataTime } from '../../lib/dataTime';
import { defineCommand, z } from '../schema';
import { dataTimeSchema, isResult, refuse, timeOrRefusal, twinOf, withTwin } from './twinModel';

/**
 * @affects sets doc.twin.playback (affected: [])
 * @invariant fromMs < toMs and atMs in [fromMs, toMs]; speed > 0
 * @failure TWIN_TIME_INVALID | TWIN_PARAMS_INVALID -> no-op
 */
export const replayTimeRange = defineCommand({
  name: 'replay_time_range',
  description:
    'Switch the twin to replay mode: data is read at the replay head `at` inside [from, to] instead of at the latest sample, and the viewport scrubber plays it at ' +
    '`speed` data seconds per second. Renders (render_view, render_realistic, render_animation) paint the live colour map at the head. Times are ISO-8601 with an ' +
    'explicit offset or epoch milliseconds (TWIN_TIME_INVALID otherwise). Needs from < to and at inside the range (default at = from). ' +
    'clear_replay returns to live mode. Returns data { fromMs, toMs, atMs, speed }.',
  params: z.object({
    from: dataTimeSchema.describe('Start of the replay range: ISO-8601 with offset (2026-11-28T10:00:00Z) or epoch milliseconds.'),
    to: dataTimeSchema.describe('End of the replay range, after from.'),
    at: dataTimeSchema.optional().describe('Replay head, inside [from, to]. Default: from.'),
    speed: z.number().optional().describe('Data seconds per real second when playing, > 0 (default 1).'),
  }),
  run: (doc, params) => {
    const command = 'replay_time_range';
    const fromMs = timeOrRefusal(doc, command, 'from', params.from);
    if (isResult(fromMs)) return fromMs;
    const toMs = timeOrRefusal(doc, command, 'to', params.to);
    if (isResult(toMs)) return toMs;
    const atMs = params.at === undefined ? fromMs : timeOrRefusal(doc, command, 'at', params.at);
    if (isResult(atMs)) return atMs;
    const speed = params.speed ?? 1;
    if (!(fromMs < toMs) || atMs < fromMs || atMs > toMs || !(speed > 0))
      return refuse(
        doc,
        command,
        'TWIN_PARAMS_INVALID',
        'needs from < to, at inside [from, to] and speed > 0',
        'check the three times and the speed',
      );
    const playback = { fromMs, toMs, atMs, speed };
    return {
      document: withTwin(doc, { ...twinOf(doc), playback }),
      summary: `Replay mode: ${formatDataTime(fromMs)} .. ${formatDataTime(toMs)}, head at ${formatDataTime(atMs)}, speed ${speed}.`,
      affected: [],
      data: playback,
    };
  },
});

/**
 * @affects removes doc.twin.playback
 * @failure not in replay mode -> no-op
 */
export const clearReplay = defineCommand({
  name: 'clear_replay',
  description: 'Leave replay mode: data is read at the latest sample again (live mode). With no replay set nothing changes.',
  params: z.object({}),
  run: (doc) => {
    const twin = twinOf(doc);
    if (twin.playback === undefined) return { document: doc, summary: 'Not in replay mode: nothing to clear.', affected: [] };
    const { sources, bindings, colourMaps } = twin;
    const rest = {
      sources,
      bindings,
      colourMaps,
      ...(twin.activeColourMapId === undefined ? {} : { activeColourMapId: twin.activeColourMapId }),
    };
    return { document: withTwin(doc, rest), summary: 'Replay cleared: live mode (latest sample).', affected: [] };
  },
});
