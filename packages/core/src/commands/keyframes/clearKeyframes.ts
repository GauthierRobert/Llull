/**
 * clear_keyframes (RV1 RV-M8): delete whole tracks, all of them or those of one target and / or property.
 * @affects doc.keyframes (matching tracks removed; the field is dropped when none remain)
 * @failure no track matches -> KEY_TARGET_UNKNOWN, document unchanged
 */

import { KEYFRAME_PROPERTIES, type KeyframeTrack } from '../../model/keyframes';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { keyframeRejection } from './refusals';
import { withTracks } from './tracks';

export const clearKeyframes = defineCommand({
  name: 'clear_keyframes',
  description:
    'Delete keyframe tracks: every track, or only those of `targetId` and / or `property` (both given: that one track). Error KEY_TARGET_UNKNOWN when no track matches. Returns data.removed (track ids).',
  params: z.object({
    targetId: z.string().optional().describe('Only the tracks of this entity or group id. Default: every target.'),
    property: z.enum(KEYFRAME_PROPERTIES).optional().describe('Only the tracks of this property. Default: every property.'),
  }),
  run: (doc, params): CommandResult => {
    const { targetId, property } = params;
    const matches = (track: KeyframeTrack): boolean =>
      (targetId === undefined || track.targetId === targetId) && (property === undefined || track.property === property);
    const removed = Object.values(doc.keyframes ?? {}).filter(matches);
    if (removed.length === 0)
      return keyframeRejection(
        doc,
        'clear_keyframes',
        'KEY_TARGET_UNKNOWN',
        'no keyframe track matches',
        targetId === undefined ? [] : [targetId],
        ['targetId'],
      );
    const kept = Object.fromEntries(Object.entries(doc.keyframes ?? {}).filter(([, track]) => !matches(track)));
    return report(
      withTracks(doc, kept),
      `clear_keyframes: removed ${removed.length} track(s) (${removed.map((track) => track.id).join(', ')}).`,
      { removed: removed.map((track) => track.id) },
    );
  },
});
