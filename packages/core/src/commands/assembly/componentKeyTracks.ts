/**
 * Keyframe tracks across `create_component`: the moved entities become members of a component and ONE instance (identity transform) stands in
 * their place. A transform track moves onto the instance only when the world motion stays identical; everything else is reported dangling.
 * @invariant carried only for a single moved entity: world = R(instance rotation) * member pose + instance position, so a position-only track becomes
 *   `value - entity position` (exact for every interpolation: a constant shift commutes with lerp, ease and step), and a rotation track (with an
 *   optional position track) needs the member pose to be the identity (position and rotation exactly [0,0,0]) so R(s) * R(0) = R(r) and q = p
 * @invariant colour, scale and every non-transform track stay dangling: expandInstance keeps each member's own colour and an instance scale is not the entity's
 * @invariant a carried track keeps its id (one track per target and property still holds: the instance is new)
 * @invariant a rotation track of a surviving group that held a moved entity stays on the group but is reported dangling when the group's
 *   member centroid (its pivot) moves: the instance sits at the origin, so the centroid shifts by -(sum of moved positions)/n
 */

import type { CadDocument, Entity, Vec3 } from '../../model/types';
import type { KeyframeTrack } from '../../model/keyframes';

export interface DanglingTrack {
  readonly trackId: string;
  readonly targetId: string;
  readonly property: string;
  readonly reason: string;
}

export interface KeyTrackOutcome {
  readonly keyframes: NonNullable<CadDocument['keyframes']>;
  readonly carried: readonly string[];
  readonly dangling: readonly DanglingTrack[];
}

const isZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;

const shifted = (track: KeyframeTrack, targetId: string, by: Vec3): KeyframeTrack => ({
  ...track,
  targetId,
  keys: track.keys.map((key) => {
    const v = key.value as Vec3;
    return { ...key, value: [v[0] - by[0], v[1] - by[1], v[2] - by[2]] as Vec3 };
  }),
});

/** Why the transform tracks of `entity` cannot move onto an identity instance without changing the motion, or null when they can. */
function transformObstacle(entity: Entity, hasRotationTrack: boolean): string | null {
  if (!hasRotationTrack) return null;
  return isZero(entity.position) && isZero(entity.rotation)
    ? null
    : 'a rotation track turns the entity about its own position, but the instance turns about the model origin (carried only when the entity pose is [0,0,0] / [0,0,0])';
}

const GROUP_PIVOT_SHIFTS =
  'group centroid shifts: the instance at the origin replaces the moved member(s), so the group turns about another pivot';

/** Member centroid of `memberIds` in `doc` (members without an entity skipped), or null when none is present. */
function centroidOf(doc: CadDocument, memberIds: readonly string[], instance: { id: string; position: Vec3 } | null): Vec3 | null {
  const positions = memberIds.flatMap((id) => {
    if (instance !== null && id === instance.id) return [instance.position];
    const entity = doc.entities[id];
    return entity === undefined ? [] : [entity.position];
  });
  if (positions.length === 0) return null;
  return [0, 1, 2].map((axis) => positions.reduce((sum, p) => sum + p[axis]!, 0) / positions.length) as unknown as Vec3;
}

/** Surviving groups holding a moved entity whose centroid moves once the moved entities collapse into an instance at the origin. */
function shiftedGroups(doc: CadDocument, moved: ReadonlySet<string>, instanceId: string, dissolvedGroups: readonly string[]): Set<string> {
  const shifted = new Set<string>();
  for (const [groupId, group] of Object.entries(doc.groups)) {
    if (dissolvedGroups.includes(groupId) || !group.memberIds.some((id) => moved.has(id))) continue;
    const after = [...new Set(group.memberIds.map((id) => (moved.has(id) ? instanceId : id)))];
    const before = centroidOf(doc, group.memberIds, null);
    const now = centroidOf(doc, after, { id: instanceId, position: [0, 0, 0] });
    if (before === null || now === null || before.some((c, axis) => c !== now[axis])) shifted.add(groupId);
  }
  return shifted;
}

/** The tracks of `doc` after `movedIds` (and the groups `dissolvedGroups`) were replaced by instance `instanceId`; null when no track was touched. */
export function carryKeyTracks(
  doc: CadDocument,
  movedIds: readonly string[],
  instanceId: string,
  dissolvedGroups: readonly string[],
): KeyTrackOutcome | null {
  const moved = new Set(movedIds);
  const pivotShifted = shiftedGroups(doc, moved, instanceId, dissolvedGroups);
  const turnsShiftedGroup = (track: KeyframeTrack): boolean => track.property === 'rotation' && pivotShifted.has(track.targetId);
  const touched = Object.values(doc.keyframes ?? {}).filter(
    (track) => moved.has(track.targetId) || dissolvedGroups.includes(track.targetId) || turnsShiftedGroup(track),
  );
  if (touched.length === 0) return null;
  const keyframes = { ...doc.keyframes };
  const carried: string[] = [];
  const dangling: DanglingTrack[] = [];
  const leave = (track: KeyframeTrack, reason: string): void => {
    dangling.push({ trackId: track.id, targetId: track.targetId, property: track.property, reason });
  };
  const only = moved.size === 1 ? doc.entities[[...moved][0] as string] : undefined;
  const ownTracks = touched.filter((track) => moved.has(track.targetId));
  const hasRotation = ownTracks.some((track) => track.property === 'rotation');
  const obstacle = only === undefined ? null : transformObstacle(only, hasRotation);
  for (const track of touched) {
    if (turnsShiftedGroup(track)) leave(track, GROUP_PIVOT_SHIFTS);
    else if (!moved.has(track.targetId))
      leave(track, 'its group was dissolved into the instance; a group offset has no instance equivalent');
    else if (only === undefined)
      leave(
        track,
        `${moved.size} entities moved into one instance: an instance track would move all of them, not just '${track.targetId}'`,
      );
    else if (track.property !== 'position' && track.property !== 'rotation')
      leave(
        track,
        `${track.property} cannot move onto the instance (members keep their own colour and the instance scale is not the entity's)`,
      );
    else if (obstacle !== null) leave(track, obstacle);
    else {
      keyframes[track.id] = track.property === 'position' ? shifted(track, instanceId, only.position) : { ...track, targetId: instanceId };
      carried.push(track.id);
    }
  }
  return { keyframes, carried, dangling };
}

/** Summary sentence and warning entries for `outcome`. */
export function keyTrackReport(outcome: KeyTrackOutcome): {
  sentence: string;
  warnings: { code: string; message: string; trackIds: string[] }[];
} {
  const ids = outcome.dangling.map((d) => d.trackId);
  const warnings =
    ids.length === 0
      ? []
      : [
          {
            code: 'KEY_TRACKS_DANGLING',
            message: `${ids.length} keyframe track(s) could not follow the entities into the component with the same world motion: ${outcome.dangling
              .map((d) => `${d.trackId} (${d.property} of '${d.targetId}': ${d.reason})`)
              .join('; ')}`,
            trackIds: ids,
          },
        ];
  const carried =
    outcome.carried.length === 0 ? '' : ` Keyframe track(s) [${outcome.carried.join(', ')}] now drive the instance (same world motion).`;
  const left =
    ids.length === 0
      ? ''
      : ` Warning KEY_TRACKS_DANGLING: track(s) [${ids.join(', ')}] could not be carried exactly and stay as they were (one naming an entity inside the component is ignored).`;
  return { sentence: carried + left, warnings };
}
