/** The `keyframes` source of render_animation (RV1 RV-M8): the document's keyframe tracks evaluated at t_k = k / fps by `geometry/keyframePose`, auto clips acting over that pose (`geometry/motionPose`) as in the viewport. */

import type { CadDocument } from '../../../model/types';
import type { Vec3 } from '../../../model/vectors';
import { keyframeDuration } from '../../../model/keyframes';
import { documentAtMotion } from '../../../geometry/motionPose';
import { keyframeAppliesTo, keyframeTracksOf, keyframeValueAt } from '../../../geometry/keyframePose';
import { frameTime } from './timeline';
import {
  own,
  refusal,
  type AnimationTimelineEntry,
  type AnimationWarning,
  type MotionFrames,
  type OverlayIds,
  type SourceRefusal,
  type TraceTrack,
} from './types';

export interface KeyframeSourceInput {
  readonly fps: number;
  readonly frames: number;
}

/** Video seconds of the run: the requested `duration`, else the last key time of the document. */
export const keyframeRunSeconds = (doc: CadDocument, duration: number | undefined): number =>
  duration ?? keyframeDuration(keyframeTracksOf(doc));

const isLive = (doc: CadDocument, targetId: string, property: Parameters<typeof keyframeAppliesTo>[0]): boolean => {
  const entity = own(doc.entities, targetId);
  if (entity !== undefined) return keyframeAppliesTo(property, entity);
  return own(doc.groups, targetId) !== undefined && (property === 'position' || property === 'rotation');
};

/** Frames of the keyframe animation, or the reason there are none. */
export function keyframeSource(doc: CadDocument, input: KeyframeSourceInput, ids: OverlayIds): MotionFrames | SourceRefusal {
  const tracks = keyframeTracksOf(doc);
  if (tracks.length === 0) return refusal('MOV_NO_MOTION', 'the document has no keyframe track: add one with add_keyframe');
  const dangling = tracks.filter((track) => !isLive(doc, track.targetId, track.property));
  const warnings: AnimationWarning[] =
    dangling.length === 0
      ? []
      : [
          {
            code: 'MOV_KEYFRAMES_DANGLING',
            message: `${dangling.length} track(s) are ignored because their target is gone or no longer takes the property: ${dangling.map((track) => track.id).join(', ')} (clear_keyframes)`,
          },
        ];
  if (dangling.length === tracks.length)
    return refusal('MOV_NO_MOTION', 'every keyframe track is dangling (its target is gone): see list_keyframes', undefined, warnings);
  if (ids.readouts.length > 0)
    return refusal(
      'MOV_UNKNOWN_ID',
      `a keyframes source has no readouts: drop overlays.readouts (${ids.readouts.join(', ')})`,
      ids.readouts,
      warnings,
    );
  const unknownTrace = ids.trace.filter((id) => own(doc.entities, id) === undefined);
  if (unknownTrace.length > 0) return refusal('MOV_UNKNOWN_ID', `trace: no entity ${unknownTrace.join(', ')}`, unknownTrace, warnings);
  const times = Array.from({ length: input.frames }, (_, k) => frameTime(k, input.fps, 1));
  const timeline = times.map((t, k): AnimationTimelineEntry => ({ frame: k, tS: t, readouts: {} }));
  const frames = new Map<number, CadDocument>();
  const documentAt = (frame: number): CadDocument => {
    const known = frames.get(frame);
    if (known !== undefined) return known;
    const made = documentAtMotion(doc, times[frame] ?? 0);
    frames.clear();
    frames.set(frame, made);
    return made;
  };
  const traces = ids.trace.map((id): TraceTrack => {
    const at = times.map((t): Vec3 => documentAtMotion(doc, t).entities[id]?.position ?? [0, 0, 0]);
    return { id, path: at, at };
  });
  return { documentAt, timeline, traces, warnings };
}

/** True when some non-dangling track has a different value at one of the `frames` frame times than at the first (any property: colour, scale, light, lens count). */
export function keyframesChange(doc: CadDocument, fps: number, frames: number): boolean {
  return keyframeTracksOf(doc).some((track) => {
    if (!isLive(doc, track.targetId, track.property)) return false;
    const first = JSON.stringify(keyframeValueAt(track, 0));
    for (let k = 1; k < frames; k += 1) if (JSON.stringify(keyframeValueAt(track, frameTime(k, fps, 1))) !== first) return true;
    return false;
  });
}
