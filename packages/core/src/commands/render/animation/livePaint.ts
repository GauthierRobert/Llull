/** The live colour map painted over every non-replay source of render_animation (RV1 §5g): each frame's document painted at one data time. */

import type { CadDocument } from '../../../model/types';
import type { TimeSeriesPort } from '../../../geometry/timeSeries';
import { createSeriesReader } from '../../../geometry/twinValues';
import { documentWithLiveColours } from '../../../geometry/liveColours';
import type { AnimationWarning, MotionFrames } from './types';

const UNAVAILABLE: AnimationWarning = {
  code: 'TWIN_STORE_UNAVAILABLE',
  message:
    'a live colour map is active but this host has no time-series store (ctx.timeSeries): the entities are drawn in their normal colours',
};

/**
 * `motion` with each frame painted by the active colour map at `atMs` (null: the replay head, else the latest sample); `motion` itself when no map is
 * active, and with a warning (pictures unpainted) when the host has no store.
 */
export function withLivePaint(motion: MotionFrames, doc: CadDocument, port: TimeSeriesPort | null, atMs: number | null): MotionFrames {
  const twin = doc.twin;
  if (twin === undefined || twin.activeColourMapId === undefined || twin.colourMaps[twin.activeColourMapId] === undefined) return motion;
  if (port === null) return { ...motion, warnings: [...motion.warnings, UNAVAILABLE] };
  const reader = createSeriesReader(twin, port);
  let last: { readonly frame: number; readonly document: CadDocument } | undefined;
  const documentAt = (frame: number): CadDocument => {
    if (last?.frame === frame) return last.document;
    const document = documentWithLiveColours(motion.documentAt(frame), port, atMs, reader);
    last = { frame, document };
    return document;
  };
  return { ...motion, documentAt };
}
