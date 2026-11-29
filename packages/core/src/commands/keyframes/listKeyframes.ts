/**
 * list_keyframes (RV1 RV-M8): read-only report of the keyframe tracks.
 * @affects []
 * @invariant read-only; a track whose target is gone (entity deleted, or moved into a component by create_component: tracks are not retargeted) or no longer takes the property is reported with `dangling` true and is ignored when the document is evaluated
 */

import { keyframeDuration } from '../../model/keyframes';
import { keyframeAppliesTo, keyframeTracksOf } from '../../geometry/keyframePose';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';

export const listKeyframes = defineCommand({
  name: 'list_keyframes',
  annotations: { readOnly: true },
  description:
    'List the keyframe tracks (add_keyframe): id, target, property, keys {t, value, interpolation}, and `dangling` true when the target entity / group no longer exists ' +
    'or no longer takes the property (such a track is ignored when rendering; remove it with clear_keyframes). data.durationS is the last key time over all tracks. Read-only.',
  params: z.object({ targetId: z.string().optional().describe('Only the tracks of this entity or group id.') }),
  run: (doc, params): CommandResult => {
    const tracks = keyframeTracksOf(doc).filter((track) => params.targetId === undefined || track.targetId === params.targetId);
    const rows = tracks.map((track) => {
      const entity = Object.hasOwn(doc.entities, track.targetId) ? doc.entities[track.targetId] : undefined;
      const group = entity === undefined && Object.hasOwn(doc.groups, track.targetId);
      const live =
        entity === undefined
          ? group && (track.property === 'position' || track.property === 'rotation')
          : keyframeAppliesTo(track.property, entity);
      return {
        id: track.id,
        targetId: track.targetId,
        targetKind: entity?.kind ?? (group ? 'group' : null),
        property: track.property,
        keys: track.keys,
        dangling: !live,
      };
    });
    const dangling = rows.filter((row) => row.dangling).length;
    const durationS = keyframeDuration(tracks);
    return report(
      doc,
      `list_keyframes: ${rows.length} track(s), ${rows.reduce((sum, row) => sum + row.keys.length, 0)} key(s), ${durationS} s${dangling === 0 ? '' : `, ${dangling} dangling`}.`,
      { tracks: rows, durationS },
    );
  },
});
