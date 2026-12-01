/**
 * Clearance-distance hits: two physical bodies of a configured class pair (`clearanceMm`) closer than the pair's distance without overlapping.
 * The distance is the largest separation over the 15 separating axes of the two oriented boxes (a lower bound of the true distance, exact when the
 * boxes face each other along a face normal). Pairs the clash machinery treats as intentional connections are never reported.
 */

import { maxOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import type { BuildingElement } from '@aec/building/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { fromMm, toMm } from '@core/model/units';
import { cross3, dot3, sub3 } from '@lib/vec3';
import { getBuilding } from '../../building/model';
import { connected } from '../../industrial/clash/clash';
import { type OrientedBox, elementBoxes } from '../../industrial/clash/clashBoxes';
import { solidIndex } from '../../industrial/clash/clashBroadPhase';
import { externalBodies } from '../../industrial/clash/clashSources';
import { classPairKey } from './model';
import { type InterferenceHit, sortAspects } from './severity';

interface Body {
  readonly owner: string;
  readonly cls: string;
  readonly box: OrientedBox;
  readonly element?: BuildingElement;
  /** Run id of an external body. */
  readonly group?: string;
  readonly connectedTo: readonly string[];
}

/** Largest separation of two oriented boxes along their 15 separating axes (negative when they overlap). */
export function boxSeparation(a: OrientedBox, b: OrientedBox): number {
  const axes = [...a.axes, ...b.axes];
  for (const u of a.axes)
    for (const v of b.axes) {
      const axis = cross3(u, v);
      const length = Math.hypot(axis[0], axis[1], axis[2]);
      if (length > 1e-9) axes.push([axis[0] / length, axis[1] / length, axis[2] / length]);
    }
  const delta = sub3(b.center, a.center);
  const radius = (box: OrientedBox, axis: readonly [number, number, number]): number =>
    box.half[0] * Math.abs(dot3(box.axes[0], axis)) +
    box.half[1] * Math.abs(dot3(box.axes[1], axis)) +
    box.half[2] * Math.abs(dot3(box.axes[2], axis));
  let best = -Infinity;
  for (const axis of axes) best = Math.max(best, Math.abs(dot3(delta, axis)) - radius(a, axis) - radius(b, axis));
  return best;
}

/** The bodies of the classes that appear in a rule: building elements by category, pipe-run parts as class `pipe`. */
function bodiesOf(doc: CadDocument, classes: ReadonlySet<string>): Body[] {
  const building = getBuilding(doc);
  const bodies: Body[] = [];
  for (const element of Object.values(building.elements)) {
    if (!classes.has(element.category)) continue;
    for (const box of elementBoxes(doc, building, element))
      bodies.push({ owner: element.id, cls: element.category, box, element, connectedTo: [] });
  }
  if (classes.has('pipe'))
    for (const body of externalBodies(doc))
      if (body.kind === 'solid' && body.accessoryOf === undefined)
        bodies.push({ owner: body.group, cls: 'pipe', box: body.box, group: body.group, connectedTo: body.connectedTo });
  return bodies;
}

function connectedByDesign(doc: CadDocument, first: Body, second: Body): boolean {
  if (first.group !== undefined && second.group !== undefined)
    return first.group === second.group || first.connectedTo.includes(second.group);
  if (first.group !== undefined) return first.connectedTo.includes(second.owner);
  if (second.group !== undefined) return second.connectedTo.includes(first.owner);
  if (first.element === undefined || second.element === undefined) return false;
  return connected(doc, getBuilding(doc), first.element, second.element, first.box, second.box);
}

/**
 * Hits for every configured class pair. `focus` limits the pairs to those with an owner in it.
 * @param rulesMm class-pair key (`classPairKey`) -> minimum gap in mm (> 0)
 * @invariant overlapping bodies (deeper than `toleranceMm`) are never reported here (they are overlap hits); deterministic
 */
export function distanceHits(
  doc: CadDocument,
  rulesMm: Readonly<Record<string, number>>,
  toleranceMm: number,
  focus?: ReadonlySet<string>,
  spatialIndex?: SpatialIndexPort | null,
): InterferenceHit[] {
  const rules = Object.entries(rulesMm).filter(([, distance]) => distance > 0);
  if (rules.length === 0) return [];
  const classes = new Set(rules.flatMap(([key]) => key.split('/')));
  const bodies = bodiesOf(doc, classes);
  const reach = fromMm(doc, maxOf(rules.map(([, distance]) => distance)));
  const index = solidIndex(
    bodies.map((body) => body.box),
    spatialIndex,
  );
  const tolerance = fromMm(doc, toleranceMm);
  const found = new Map<string, InterferenceHit>();
  bodies.forEach((first, i) => {
    if (focus !== undefined && !focus.has(first.owner)) return;
    const inflated: OrientedBox = { ...first.box, half: [first.box.half[0] + reach, first.box.half[1] + reach, first.box.half[2] + reach] };
    for (const j of index?.nearBox(inflated) ?? bodies.keys()) {
      const second = bodies[j] as Body;
      if (second.owner === first.owner || (focus !== undefined && focus.has(second.owner) && second.owner < first.owner)) continue;
      const limit = rulesMm[classPairKey(first.cls, second.cls)];
      if (limit === undefined || limit <= 0 || j === i) continue;
      const separation = boxSeparation(first.box, second.box);
      if (separation < -tolerance || connectedByDesign(doc, first, second)) continue;
      const gapMm = Math.max(0, toMm(doc, separation));
      if (!(gapMm < limit)) continue;
      const pair = first.owner <= second.owner ? ([first.owner, second.owner] as const) : ([second.owner, first.owner] as const);
      const key = `${pair[0]}|${pair[1]}`;
      const existing = found.get(key);
      if (existing === undefined || (existing.gapMm as number) > gapMm)
        found.set(key, { pair, aspects: sortAspects('physical', 'physical'), kind: 'distance', gapMm });
    }
  });
  return [...found.values()];
}
