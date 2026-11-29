/**
 * remove_keyframe (RV1 RV-M8): delete the key at a time of one track; the last key removes the track.
 * @affects doc.keyframes (the track loses a key or disappears; the field is dropped when no track remains)
 * @failure no track of that target and property -> KEY_TARGET_UNKNOWN; no key at t (within 1e-9 s) -> KEY_VALUE_INVALID, document unchanged
 */

import { KEYFRAME_PROPERTIES, keyIndexAt } from '../../model/keyframes';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { keyframeRejection } from './refusals';
import { withTracks } from './tracks';

export const removeKeyframe = defineCommand({
  name: 'remove_keyframe',
  description:
    'Delete the key at time t of the track of (targetId, property) (list_keyframes shows the keyed times). The last key of a track removes the track. ' +
    'Errors: KEY_TARGET_UNKNOWN (no such track), KEY_VALUE_INVALID (no key at t).',
  params: z.object({
    targetId: z.string().describe('Entity or group id of the track.'),
    property: z.enum(KEYFRAME_PROPERTIES).describe('Property of the track.'),
    t: z.number().describe('Time in seconds of the key to remove (matched within 1e-9 s).'),
  }),
  run: (doc, params): CommandResult => {
    const { targetId, property, t } = params;
    const fail = (code: string, message: string): CommandResult =>
      keyframeRejection(doc, 'remove_keyframe', code, message, [targetId], ['targetId']);
    const track = Object.values(doc.keyframes ?? {}).find(
      (candidate) => candidate.targetId === targetId && candidate.property === property,
    );
    if (track === undefined) return fail('KEY_TARGET_UNKNOWN', `no ${property} track on '${targetId}'`);
    const index = keyIndexAt(track.keys, t);
    if (index < 0)
      return fail('KEY_VALUE_INVALID', `track '${track.id}' has no key at t=${t} s (keys at ${track.keys.map((key) => key.t).join(', ')})`);
    const keys = track.keys.filter((_, at) => at !== index);
    const tracks = { ...doc.keyframes };
    if (keys.length === 0) delete tracks[track.id];
    else tracks[track.id] = { ...track, keys };
    return report(
      withTracks(doc, tracks),
      `remove_keyframe: removed the ${property} key at t=${t} s of '${targetId}' (${keys.length === 0 ? 'track removed' : `${keys.length} key(s) left`}).`,
      { trackId: track.id, keys: keys.length },
    );
  },
});
