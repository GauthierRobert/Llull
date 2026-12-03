/**
 * The objects a space is measured against: building elements and the registered clash-source bodies grouped by run. Each object keeps the AABB of every one of
 * its solid boxes (`parts`): membership tests the parts, so an L-shaped run or wall does not claim the empty inside corner of its overall extent.
 */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../building/model';
import { boxExtent, elementBoxes } from '../../industrial/clash/clashBoxes';
import { externalBodies } from '../../industrial/clash/clashSources';
import type { Vec3 } from '@core/model/vectors';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import { type Extent, type MembershipRule, containsExtent, containsPoint, overlaps, type Volume } from './volume';

export interface SpaceObject extends Extent {
  /** Element id, or the run / group id of a clash-source body. */
  readonly id: string;
  /** Mark of an element; the group id of a clash-source body. */
  readonly tag: string;
  /** Building category (`equipment`, `member`, `pipe` ...) or `run` for a clash-source group. */
  readonly kind: string;
  /** AABB of each solid box of the object. */
  readonly parts: readonly Extent[];
  /** Volume-weighted centre of the solid boxes. */
  readonly centroid: Vec3;
}

type Mutable = { min: [number, number, number]; max: [number, number, number] };

function unite(into: Mutable | undefined, extent: Extent): Mutable {
  if (into === undefined) return { min: [...extent.min], max: [...extent.max] };
  for (const axis of [0, 1, 2] as const) {
    into.min[axis] = Math.min(into.min[axis], extent.min[axis]);
    into.max[axis] = Math.max(into.max[axis], extent.max[axis]);
  }
  return into;
}

interface Accumulator {
  extent: Mutable | undefined;
  readonly parts: Extent[];
  weighted: [number, number, number];
  volume: number;
}

const empty = (): Accumulator => ({ extent: undefined, parts: [], weighted: [0, 0, 0], volume: 0 });

function add(into: Accumulator, box: OrientedBox): void {
  const extent = boxExtent(box);
  into.extent = unite(into.extent, extent);
  into.parts.push(extent);
  const volume = Math.max(8 * box.half[0] * box.half[1] * box.half[2], 1e-9);
  into.volume += volume;
  for (const axis of [0, 1, 2] as const) into.weighted[axis] += box.center[axis] * volume;
}

function objectOf(id: string, tag: string, kind: string, accumulator: Accumulator): SpaceObject | null {
  const extent = accumulator.extent;
  if (extent === undefined) return null;
  const [wx, wy, wz] = accumulator.weighted;
  const centroid: Vec3 = [wx / accumulator.volume, wy / accumulator.volume, wz / accumulator.volume];
  return { id, tag, kind, min: extent.min, max: extent.max, parts: accumulator.parts, centroid };
}

/**
 * Whether `object` is a member of `volume`: centroid = its volume-weighted centre is inside; overlap = one of its parts overlaps with more than `minDepthMm`;
 * inside = every part is inside.
 * @invariant each part is the AABB of one oriented box (conservative for a box rotated off the axes)
 */
export function objectIsMember(volume: Volume, object: SpaceObject, rule: MembershipRule, minDepthMm?: number): boolean {
  if (rule === 'centroid') return containsPoint(volume, object.centroid);
  return rule === 'overlap'
    ? object.parts.some((part) => overlaps(volume, part, minDepthMm))
    : object.parts.every((part) => containsExtent(volume, part));
}

/**
 * Every measurable object of `doc`, sorted by tag then id: elements with at least one solid box, and one object per group of solid clash-source bodies.
 * @invariant accessory bodies (operator envelopes) and envelope / clearance bodies are not objects
 */
export function spaceObjects(doc: CadDocument): SpaceObject[] {
  const known = objectsMemo.get(doc);
  if (known !== undefined) return [...known];
  const objects = measureObjects(doc);
  objectsMemo.set(doc, objects);
  return [...objects];
}

const objectsMemo = new WeakMap<CadDocument, SpaceObject[]>();

function measureObjects(doc: CadDocument): SpaceObject[] {
  const building = getBuilding(doc);
  const objects: SpaceObject[] = [];
  for (const element of Object.values(building.elements)) {
    const accumulator = empty();
    for (const box of elementBoxes(doc, building, element)) add(accumulator, box);
    const object = objectOf(element.id, element.mark, element.category, accumulator);
    if (object !== null) objects.push(object);
  }
  const groups = new Map<string, Accumulator>();
  for (const body of externalBodies(doc)) {
    if (body.kind !== 'solid' || body.accessoryOf !== undefined) continue;
    const accumulator = groups.get(body.group) ?? empty();
    add(accumulator, body.box);
    groups.set(body.group, accumulator);
  }
  for (const [group, accumulator] of groups) {
    const object = objectOf(group, group, 'run', accumulator);
    if (object !== null) objects.push(object);
  }
  return objects.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
