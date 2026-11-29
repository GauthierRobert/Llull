/**
 * Instance-array members as clash bodies (VIS1): each member is the oriented box of its component's local extent at the member transform,
 * tested against the building solids, the solid bodies of the clash sources and the members of OTHER arrays through one BVH over all boxes.
 * @invariant members of one array never clash with each other (a pattern is intentional); a member is named `<arrayId>#<index>`; no member is
 *   reported on a level-scoped run (an array has no level); pairs are visited in ascending (member, other) order, so the result is deterministic
 * @invariant members are boxes of the component extent (the same prototype geometry `instanceBoundsFromDoc` uses), exact for any rotation / scale
 */

import type { CadDocument, Vec3 } from '@core/model/types';
import { instanceLocalCorners, boundsOfPoints } from '@core/geometry/bounds';
import { decodedTransforms, omittedMembers } from '@core/geometry/instanceArrays';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { INSTANCE_STRIDE, instanceMemberId } from '@core/model/instanceArray';
import { applyEulerXYZ } from '@lib/eulerRotation';
import { type OrientedBox, boxOverlap } from './clashBoxes';
import { CLASH_BVH_THRESHOLD, solidIndex } from './clashBroadPhase';
import type { ExternalBody } from './clashSources';

export interface MemberClash {
  readonly a: string;
  readonly b: string;
  readonly kind: 'hard';
  readonly depth: number;
}

interface Target {
  readonly id: string;
  /** Array id of a member (never clashes with its own array), null for a solid or body. */
  readonly arrayId: string | null;
  readonly box: OrientedBox;
}

const AXES: readonly [Vec3, Vec3, Vec3] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const ORIGIN_3: Vec3 = [0, 0, 0];

/** The members of every decodable array as boxes (ids `<arrayId>#<index>`), in array then table order. */
function memberTargets(doc: CadDocument): Target[] {
  const targets: Target[] = [];
  for (const array of Object.values(doc.instanceArrays ?? {})) {
    const table = decodedTransforms(array);
    const corners = instanceLocalCorners(doc, array.componentId);
    if (table === null || corners.length === 0) continue;
    const local = boundsOfPoints(corners);
    const center: Vec3 = [(local.min[0] + local.max[0]) / 2, (local.min[1] + local.max[1]) / 2, (local.min[2] + local.max[2]) / 2];
    const [sx, sy, sz] = array.scale ?? [1, 1, 1];
    const half: Vec3 = [
      ((local.max[0] - local.min[0]) / 2) * Math.abs(sx),
      ((local.max[1] - local.min[1]) / 2) * Math.abs(sy),
      ((local.max[2] - local.min[2]) / 2) * Math.abs(sz),
    ];
    const omitted = omittedMembers(array);
    for (let index = 0; index < array.count; index++) {
      if (omitted.has(index)) continue;
      const at = index * INSTANCE_STRIDE;
      const rotation: Vec3 = [table[at + 3] as number, table[at + 4] as number, table[at + 5] as number];
      const [cx, cy, cz] = applyEulerXYZ([center[0] * sx, center[1] * sy, center[2] * sz], ORIGIN_3, rotation);
      targets.push({
        id: instanceMemberId(array.id, index),
        arrayId: array.id,
        box: {
          center: [cx + (table[at] as number), cy + (table[at + 1] as number), cz + (table[at + 2] as number)],
          axes: [
            applyEulerXYZ(AXES[0], ORIGIN_3, rotation),
            applyEulerXYZ(AXES[1], ORIGIN_3, rotation),
            applyEulerXYZ(AXES[2], ORIGIN_3, rotation),
          ],
          half,
        },
      });
    }
  }
  return targets;
}

/** Hard clashes (deeper than `tolerance`) of array members (none on a level-limited run) against `solids`, the solid bodies of `bodies` and members of other arrays. @pure */
export function memberClashes(
  doc: CadDocument,
  levelIds: ReadonlySet<string> | null,
  solids: ReadonlyArray<{ readonly elementId: string; readonly box: OrientedBox }>,
  bodies: readonly ExternalBody[],
  tolerance: number,
  spatialIndex?: SpatialIndexPort | null,
  bvhThreshold: number = CLASH_BVH_THRESHOLD,
): MemberClash[] {
  const members = levelIds === null ? memberTargets(doc) : [];
  if (members.length === 0) return [];
  const others: Target[] = [
    ...solids.map((solid) => ({ id: solid.elementId, arrayId: null, box: solid.box })),
    ...bodies.filter((body) => body.kind === 'solid').map((body) => ({ id: body.id, arrayId: null, box: body.box })),
  ];
  const all = [...others, ...members];
  const index =
    all.length < bvhThreshold
      ? null
      : solidIndex(
          all.map((target) => target.box),
          spatialIndex,
        );
  const clashes: MemberClash[] = [];
  for (let m = 0; m < members.length; m++) {
    const member = members[m] as Target;
    const slot = others.length + m;
    const candidates = index?.nearBox(member.box) ?? Array.from(all.keys());
    for (const k of candidates) {
      if (k === slot || (k >= others.length && k < slot)) continue;
      const other = all[k] as Target;
      if (other.arrayId === member.arrayId) continue;
      const depth = boxOverlap(member.box, other.box);
      if (depth > tolerance)
        clashes.push({
          a: member.id < other.id ? member.id : other.id,
          b: member.id < other.id ? other.id : member.id,
          kind: 'hard',
          depth,
        });
    }
  }
  return clashes;
}
