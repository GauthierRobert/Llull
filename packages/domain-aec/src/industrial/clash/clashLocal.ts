/**
 * Local clash query (gap 12 S3P-M2, FR-S3P-34): the clashes of a few changed building elements against everything near them, without the whole-model
 * passes of `findClashes` (no slab / stair / opening / instance-array passes). Same rules as `findClashes` for the passes it runs.
 * @invariant every clash returned equals the clash `findClashes` reports for the same pair (same kind, same depth); the result is a subset of the full result
 */

import { maxOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import type { BuildingElement } from '@aec/building/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { getBuilding } from '../../building/model';
import { type OrientedBox, boxOverlap, elementBoxes } from './clashBoxes';
import { solidIndex } from './clashBroadPhase';
import { externalClashes } from './clashPlant';
import { externalBodies } from './clashSources';
import { CLEARANCE_OBSTACLES, type Clash, connected, hostedById, relevant } from './clash';

interface Solid {
  readonly elementId: string;
  readonly element: BuildingElement;
  readonly box: OrientedBox;
}

const zoneOf = (box: OrientedBox, clearance: number): OrientedBox => ({
  ...box,
  half: [box.half[0] + clearance, box.half[1] + clearance, box.half[2]],
});

/**
 * Clashes (hard, insulation, clearance zone) that involve at least one element or external-body group (pipe run) of `changed`, deeper than `tolerance`.
 * @invariant cost: one box per element plus a BVH over them; narrow tests only for the changed elements' neighbours
 */
export function findLocalClashes(
  doc: CadDocument,
  changed: ReadonlySet<string>,
  tolerance: number,
  spatialIndex?: SpatialIndexPort | null,
): Clash[] {
  const building = getBuilding(doc);
  const solids: Solid[] = [];
  for (const element of Object.values(building.elements))
    for (const box of elementBoxes(doc, building, element)) solids.push({ elementId: element.id, element, box });
  const focus = solids.flatMap((solid, index) => (changed.has(solid.elementId) ? [index] : []));
  const bodiesChanged = [...changed].some((id) => building.elements[id] === undefined);
  const index =
    focus.length === 0 && !bodiesChanged
      ? null
      : solidIndex(
          solids.map((solid) => solid.box),
          spatialIndex,
        );
  const reach = Math.max(0, maxOf(solids.map((solid) => (solid.element.category === 'equipment' ? solid.element.clearance : 0))));
  const found = new Map<string, Clash>();
  const record = (clash: Clash): void => {
    const key = `${clash.kind}:${clash.a}:${clash.b}`;
    const existing = found.get(key);
    if (!existing || existing.depth < clash.depth) found.set(key, clash);
  };
  const sorted = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);
  for (const i of focus) {
    const first = solids[i] as Solid;
    const near = index?.nearBox(zoneOf(first.box, reach)) ?? solids.keys();
    for (const j of near) {
      const second = solids[j] as Solid;
      if (second.elementId === first.elementId) continue;
      const [a, b] = sorted(first.elementId, second.elementId);
      if (
        relevant(first.element.category, second.element.category) &&
        !connected(doc, building, first.element, second.element, first.box, second.box)
      ) {
        const depth = boxOverlap(first.box, second.box);
        if (depth > tolerance) record({ a, b, kind: 'hard', depth });
      }
      for (const [holder, other] of [
        [first, second],
        [second, first],
      ] as const) {
        const equipment = holder.element;
        if (equipment.category !== 'equipment' || equipment.clearance <= 0 || !CLEARANCE_OBSTACLES.has(other.element.category)) continue;
        if (hostedById(building, other.elementId, equipment.id)) continue;
        const depth = boxOverlap(zoneOf(holder.box, equipment.clearance), other.box);
        if (depth > tolerance) record({ a: holder.elementId, b: other.elementId, kind: 'clearance', depth });
      }
    }
  }
  const bodies = externalBodies(doc);
  const focusBodies = bodies.flatMap((body, at) => (changed.has(body.group) ? [at] : []));
  if (bodies.length > 0 && (focus.length > 0 || focusBodies.length > 0)) {
    const bodyIndex = solidIndex(
      bodies.map((body) => body.box),
      spatialIndex,
    );
    const nearBodies = (box: OrientedBox): Iterable<number> => bodyIndex?.nearBox(box) ?? bodies.keys();
    const nearSolids = (box: OrientedBox): Iterable<number> => index?.nearBox(box) ?? solids.keys();
    const bodySet = new Set(focusBodies);
    const solidSet = new Set(focus);
    for (const at of focusBodies) {
      const box = (bodies[at] as (typeof bodies)[number]).box;
      for (const near of nearBodies(box)) bodySet.add(near);
      for (const near of nearSolids(box)) solidSet.add(near);
    }
    for (const at of focus) for (const near of nearBodies((solids[at] as Solid).box)) bodySet.add(near);
    const groupOf = new Map(bodies.map((body) => [body.id, body.group]));
    const involved = (id: string): boolean => changed.has(id) || changed.has(groupOf.get(id) ?? '');
    const subsetBodies = [...bodySet].sort((x, y) => x - y).map((at) => bodies[at] as (typeof bodies)[number]);
    const subsetSolids = [...solidSet].sort((x, y) => x - y).map((at) => solids[at] as Solid);
    for (const clash of externalClashes(subsetBodies, subsetSolids, tolerance)) if (involved(clash.a) || involved(clash.b)) record(clash);
  }
  const clashes = [...found.values()];
  return clashes.filter((clash) => clash.kind !== 'clearance' || !found.has(`hard:${[clash.a, clash.b].sort().join(':')}`));
}
