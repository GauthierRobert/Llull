/** The `replay` source of render_animation (RV1 RV-M7): digital-twin data replayed over the video, the live colour map painted at a data time that advances linearly with the video time. */

import type { CadDocument } from '../../../model/types';
import type { TimeSeriesPort } from '../../../geometry/timeSeries';
import { createSeriesReader } from '../../../geometry/twinValues';
import { bindingsOf, documentWithLiveColours } from '../../../geometry/liveColours';
import { maxOf, minOf } from '../../../lib/arrayExtrema';
import { parseDataTime } from '../../../lib/dataTime';
import { frameTime } from './timeline';
import { refusal, type AnimationTimelineEntry, type MotionFrames, type OverlayIds, type SourceRefusal } from './types';

export interface ReplaySourceInput {
  readonly from: string | number | undefined;
  readonly to: string | number | undefined;
  readonly duration: number;
  readonly fps: number;
  readonly frames: number;
}

/** The data range of the active map's tags: the replay range when one is set, else the extent of the bound tag statistics. */
function dataRange(doc: CadDocument): { fromMs: number; toMs: number } | null {
  const twin = doc.twin;
  if (twin === undefined) return null;
  if (twin.playback !== undefined) return { fromMs: twin.playback.fromMs, toMs: twin.playback.toMs };
  const map = twin.activeColourMapId === undefined ? null : (twin.colourMaps[twin.activeColourMapId] ?? null);
  const stats = bindingsOf(twin, map).flatMap(
    (binding) => twin.sources[binding.sourceId]?.tags.filter((entry) => entry.tag === binding.tag) ?? [],
  );
  if (stats.length === 0) return null;
  return { fromMs: minOf(stats.map((entry) => entry.fromMs)), toMs: maxOf(stats.map((entry) => entry.toMs)) };
}

/** Frames of the data replay, or the reason there are none. */
export function replaySource(
  doc: CadDocument,
  input: ReplaySourceInput,
  ids: OverlayIds,
  port: TimeSeriesPort | null,
): MotionFrames | SourceRefusal {
  const named = [...ids.trace, ...ids.readouts];
  if (named.length > 0)
    return refusal(
      'MOV_UNKNOWN_ID',
      `a replay source has nothing to trace or read: drop overlays.trace / overlays.readouts (${named.join(', ')})`,
      named,
    );
  const twin = doc.twin;
  if (port === null) return refusal('TWIN_STORE_UNAVAILABLE', 'this host has no time-series store (ctx.timeSeries)');
  if (twin === undefined || twin.activeColourMapId === undefined)
    return refusal('TWIN_NO_COLOUR_MAP', 'no active live colour map: bind_data_source, set_tag_binding and colour_by_live_value first');
  const range = dataRange(doc);
  const fromMs = input.from === undefined ? (range?.fromMs ?? null) : parseDataTime(input.from);
  const toMs = input.to === undefined ? (range?.toMs ?? null) : parseDataTime(input.to);
  if (fromMs === null || toMs === null) {
    const invalid = (input.from !== undefined && fromMs === null) || (input.to !== undefined && toMs === null);
    return invalid
      ? refusal('TWIN_TIME_INVALID', 'from / to must be ISO-8601 with an explicit offset or epoch milliseconds')
      : refusal('TWIN_NO_DATA', 'the bound tags hold no data to take a time range from: give from and to');
  }
  if (!(fromMs < toMs)) return refusal('TWIN_TIME_INVALID', `from (${fromMs}) must be before to (${toMs})`);
  const reader = createSeriesReader(twin, port);
  const lastT = input.frames > 1 ? frameTime(input.frames - 1, input.fps, 1) : input.duration;
  const dataAt = (frame: number): number => fromMs + (toMs - fromMs) * Math.min(1, frameTime(frame, input.fps, 1) / lastT);
  const timeline = Array.from(
    { length: input.frames },
    (_, k): AnimationTimelineEntry => ({ frame: k, tS: frameTime(k, input.fps, 1), readouts: {} }),
  );
  return { documentAt: (frame) => documentWithLiveColours(doc, port, dataAt(frame), reader), timeline, traces: [], warnings: [] };
}
