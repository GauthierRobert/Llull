/**
 * add_keyframe (RV1 RV-M8): set the value of one property of an entity (or of a group's offset) at a time; creates the track on its first key.
 * @affects doc.keyframes (one track per target and property); affected: [targetId] (a group target: [])
 * @invariant a key at the same time (within 1e-9 s) replaces the existing one; keys stay ascending; value omitted keys the target's current value (a group offset: zero)
 * @invariant ids: a new track gets a step-scoped `trk-<step>.<k>` id
 * @failure unknown target -> KEY_TARGET_UNKNOWN; property not applicable to the target, or a group with a property other than position / rotation -> KEY_PROPERTY_INVALID; t < 0, non-finite, bad value shape / range, no current value -> KEY_VALUE_INVALID; too many keys / tracks -> KEY_LIMIT
 */

import type { CadDocument } from '../../model/types';
import {
  KEYFRAME_INTERPOLATIONS,
  KEYFRAME_PROPERTIES,
  MAX_KEYFRAME_TRACKS,
  MAX_KEYS_PER_TRACK,
  keyIndexAt,
  keyframeValueProblem,
  type Keyframe,
  type KeyframeTrack,
  type KeyframeValue,
} from '../../model/keyframes';
import { currentKeyframeValue, keyframeAppliesTo } from '../../geometry/keyframePose';
import { nextId } from '../../lib/id';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { keyframeRejection } from './refusals';

const valueSchema = z.union([z.number(), z.string(), z.array(z.number())]);

export const addKeyframe = defineCommand({
  name: 'add_keyframe',
  description:
    'Key one property of an entity or group at a time (seconds >= 0). Keys of a (target, property) form one track the viewport player and ' +
    'render_animation source "keyframes" interpolate; before the first key the first value holds, after the last the last. Properties: ' +
    '"position" [x, y, z] and "rotation" (Euler XYZ radians, component-wise: [0, 0, 12.566] is two full turns) on any entity; "scale" [x, y, z] > 0 on ' +
    'instances; "color" "#rrggbb" on any entity; "intensity" >= 0, "lightColor" "#rrggbb", "coneAngle" (radians in (0, pi/2], spot lights) on lights; ' +
    '"focalLength" (mm), "focusDistance", "fStop" (all > 0) on cameras. A GROUP target takes position and rotation only, as OFFSETS added to the members ' +
    '(members turn about the centroid of their positions); entity values are absolute. `interpolation` from this key to the next: "linear" (default), ' +
    '"step" (hold, then jump) or "ease" (smoothstep); colours blend in linear RGB. A key at the same time replaces the old one. `value` omitted keys ' +
    "the target's current value (a group: zero offset). Errors: KEY_TARGET_UNKNOWN, KEY_PROPERTY_INVALID, KEY_VALUE_INVALID, KEY_LIMIT. Returns data.trackId, keys.",
  params: z.object({
    targetId: z.string().describe('Entity id, or group id for position / rotation offsets.'),
    property: z.enum(KEYFRAME_PROPERTIES).describe('The keyed property: see the command description for which targets take which.'),
    t: z.number().describe('Time in seconds, >= 0 and finite.'),
    value: valueSchema
      .optional()
      .describe(
        'The value at t: [x, y, z] for position / rotation / scale, "#rrggbb" for colours, a number otherwise. Default: the current value.',
      ),
    interpolation: z
      .enum(KEYFRAME_INTERPOLATIONS)
      .optional()
      .describe('From this key to the next: "linear" (default), "step" or "ease" (smoothstep).'),
  }),
  run: (doc, params): CommandResult => {
    const { targetId, property, t } = params;
    const fail = (code: string, message: string): CommandResult =>
      keyframeRejection(doc, 'add_keyframe', code, message, [targetId], ['targetId']);
    const entity = Object.hasOwn(doc.entities, targetId) ? doc.entities[targetId] : undefined;
    const isGroup = entity === undefined && Object.hasOwn(doc.groups, targetId);
    if (entity === undefined && !isGroup) return fail('KEY_TARGET_UNKNOWN', `no entity or group '${targetId}'`);
    if (isGroup && property !== 'position' && property !== 'rotation')
      return fail('KEY_PROPERTY_INVALID', `group '${targetId}' takes position and rotation offsets only, not ${property}`);
    if (entity !== undefined && !keyframeAppliesTo(property, entity))
      return fail('KEY_PROPERTY_INVALID', `${property} does not apply to ${entity.kind} '${targetId}'`);
    if (!Number.isFinite(t) || t < 0) return fail('KEY_VALUE_INVALID', `t must be a finite number of seconds >= 0, got ${t}`);
    const given: unknown = params.value ?? (entity === undefined ? [0, 0, 0] : currentKeyframeValue(entity, property));
    if (given === undefined) return fail('KEY_VALUE_INVALID', `${property} of '${targetId}' has no current value: give value`);
    const problem = keyframeValueProblem(property, given);
    if (problem !== null) return fail('KEY_VALUE_INVALID', problem);
    const value = given as KeyframeValue;
    const existing = Object.values(doc.keyframes ?? {}).find((track) => track.targetId === targetId && track.property === property);
    if (existing === undefined && Object.keys(doc.keyframes ?? {}).length >= MAX_KEYFRAME_TRACKS)
      return fail('KEY_LIMIT', `the document already has ${MAX_KEYFRAME_TRACKS} tracks`);
    const key: Keyframe = {
      t,
      value: typeof value === 'string' ? value.toLowerCase() : value,
      interpolation: params.interpolation ?? 'linear',
    };
    const kept = (existing?.keys ?? []).filter((_, index) => index !== keyIndexAt(existing?.keys ?? [], t));
    if (kept.length >= MAX_KEYS_PER_TRACK) return fail('KEY_LIMIT', `the track already has ${MAX_KEYS_PER_TRACK} keys`);
    const keys = [...kept, key].sort((a, b) => a.t - b.t);
    const track: KeyframeTrack = { id: existing?.id ?? nextId('trk'), targetId, property, keys };
    const next: CadDocument = { ...doc, keyframes: { ...doc.keyframes, [track.id]: track } };
    const replaced = kept.length !== (existing?.keys.length ?? 0);
    return {
      ...report(
        next,
        `add_keyframe: ${replaced ? 'replaced' : 'added'} ${property} key at t=${t} s on '${targetId}' (track '${track.id}', ${keys.length} key(s), ${key.interpolation}).`,
        { trackId: track.id, keys: keys.length, replaced },
      ),
      affected: entity === undefined ? [] : [targetId],
    };
  },
});
