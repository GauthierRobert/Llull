/**
 * Clashes of external bodies (pipe parts and their insulation envelopes, `clashSources`) against building solids and against each other: a sweep along
 * x finds the boxes whose extents overlap, then the oriented-box test (`boxOverlap`) gives the penetration depth.
 * @invariant an `insulation` or `clearance` (keep-clear zone) clash is reported only for a pair that has no hard clash of its own; bodies of one group, and groups connected to each other
 *   by design, never clash
 */

import type { CadDocument, Vec3 } from '@core/model/types';
import { getBuilding } from '../../building/model';
import { type OrientedBox, boxExtent, boxOverlap, elementBoxes } from './clashBoxes';
import { type SolidIndex, solidIndex } from './clashBroadPhase';
import type { ExternalBody } from './clashSources';

export interface ExternalClash {
  readonly a: string;
  readonly b: string;
  readonly kind: 'hard' | 'insulation' | 'clearance';
  /** Penetration depth in document units. */
  readonly depth: number;
}

interface Item {
  readonly id: string;
  /** Run id of an external body, the element id of a building solid. */
  readonly group: string;
  readonly envelope: boolean;
  readonly zone: boolean;
  readonly external: boolean;
  readonly connectedTo: readonly string[];
  readonly box: OrientedBox;
  /** `<element id>#<box index>` of a building solid (the exemption key of a crossing box). */
  readonly boxKey?: string;
  readonly min: Vec3;
  readonly max: Vec3;
  /** Position among the `solids` passed in (building solids only). */
  readonly input?: number;
}

const itemOf = (
  id: string,
  group: string,
  kind: ExternalBody['kind'] | 'building',
  connectedTo: readonly string[],
  box: OrientedBox,
): Item => ({
  id,
  group,
  envelope: kind === 'envelope',
  zone: kind === 'clearance',
  external: kind !== 'building',
  connectedTo,
  box,
  ...boxExtent(box),
});

const disjoint = (a: Item, b: Item): boolean => a.max[1] < b.min[1] || b.max[1] < a.min[1] || a.max[2] < b.min[2] || b.max[2] < a.min[2];

/**
 * The index pairs (i < j, ascending) of `items` (sorted by min x) that include an external item and whose extents touch, found with BVHs over the building solids and over the
 * external items instead of a sweep along x (a plant of many bodies per x column makes the sweep quadratic). The sweep tests exactly these pairs, in this order.
 */
function candidatePairs(items: readonly Item[], given?: SolidIndex | null): ReadonlyArray<readonly [number, number]> {
  const externals: number[] = [];
  const solids: number[] = [];
  items.forEach((item, at) => (item.external ? externals : solids).push(at));
  const everything = (): ReadonlyArray<readonly [number, number]> => {
    const pairs: Array<readonly [number, number]> = [];
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) if ((items[i] as Item).external || (items[j] as Item).external) pairs.push([i, j]);
    return pairs;
  };
  /** Solid item positions by their position in the `solids` input: a prebuilt index answers in input numbers. */
  const byInput: number[] = [];
  for (const at of solids) byInput[(items[at] as Item).input as number] = at;
  const solidTree = solids.length === 0 ? null : (given ?? solidIndex(solids.map((at) => (items[at] as Item).box)));
  const externalTree = solidIndex(externals.map((at) => (items[at] as Item).box));
  if ((solids.length > 0 && solidTree === null) || externalTree === null) return everything();
  const count = items.length;
  const codes = new Set<number>();
  for (const at of externals) {
    const box = (items[at] as Item).box;
    if (solidTree !== null)
      for (const k of solidTree.nearBox(box))
        pushCode(codes, at, given === undefined || given === null ? (solids[k] as number) : (byInput[k] as number), count);
    for (const k of externalTree.nearBox(box)) pushCode(codes, at, externals[k] as number, count);
  }
  const sorted = Float64Array.from(codes).sort();
  return Array.from(sorted, (code): readonly [number, number] => [Math.floor(code / count), code % count]);
}

function pushCode(codes: Set<number>, a: number, b: number, count: number): void {
  if (a !== b) codes.add(a < b ? a * count + b : b * count + a);
}

function considerPair(
  found: Map<string, ExternalClash>,
  first: Item,
  second: Item,
  tolerance: number,
  exempt: ((a: string, b: string) => boolean) | undefined,
): void {
  if (!(first.external || second.external) || first.id === second.id || first.group === second.group || disjoint(first, second)) return;
  if (first.zone && second.zone) return;
  if (
    first.connectedTo.includes(second.group) ||
    second.connectedTo.includes(first.group) ||
    first.connectedTo.includes(second.id) ||
    second.connectedTo.includes(first.id)
  )
    return;
  const depth = boxOverlap(first.box, second.box);
  if (!(depth > tolerance)) return;
  if (
    exempt !== undefined &&
    [
      [first, second],
      [second, first],
    ].some(
      ([mine, other]) => mine?.boxKey !== undefined && (exempt(mine.boxKey, other?.id ?? '') || exempt(mine.boxKey, other?.group ?? '')),
    )
  )
    return;
  const kind = first.zone || second.zone ? 'clearance' : first.envelope || second.envelope ? 'insulation' : 'hard';
  const [a, b] = first.id < second.id ? [first.id, second.id] : [second.id, first.id];
  const key = `${kind}:${a}:${b}`;
  const existing = found.get(key);
  if (existing === undefined || existing.depth < depth) found.set(key, { a, b, kind, depth });
}

/**
 * Clashes between `bodies` and `solids` (building elements as `{ elementId, box }`) and among the bodies, deeper than `tolerance`.
 * @invariant deterministic: the sweep order is (min x, id); with `focus` only pairs that include a focus id are tested (a pair's kind never depends on other pairs, so the result is the full result filtered to those pairs, same order)
 */
export function externalClashes(
  bodies: readonly ExternalBody[],
  solids: ReadonlyArray<{ readonly elementId: string; readonly box: OrientedBox; readonly boxIndex?: number }>,
  tolerance: number,
  exempt?: (a: string, b: string) => boolean,
  focus?: ReadonlySet<string>,
  solidTree?: SolidIndex | null,
): ExternalClash[] {
  if (bodies.length === 0) return [];
  const items: Item[] = [
    ...bodies.map((body) => itemOf(body.id, body.group, body.kind, body.connectedTo, body.box)),
    ...solids.map((solid, input) => ({
      ...itemOf(solid.elementId, solid.elementId, 'building', [], solid.box),
      boxKey: `${solid.elementId}#${solid.boxIndex ?? 0}`,
      input,
    })),
  ].sort((p, q) => (p.min[0] as number) - (q.min[0] as number) || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  const found = new Map<string, ExternalClash>();
  for (const [i, j] of candidatePairs(items, solidTree)) {
    const [first, second] = [items[i] as Item, items[j] as Item];
    if (second.min[0] > first.max[0]) continue;
    if (focus === undefined || focus.has(first.id) || focus.has(second.id)) considerPair(found, first, second, tolerance, exempt);
  }
  return [...found.values()].filter((clash) => clash.kind === 'hard' || !found.has(`hard:${clash.a}:${clash.b}`));
}

const NEAR_MARGIN = 1e-6;

/** The solids whose extent touches an accessory body, in their original order (a solid that touches none cannot clash with one). A non-finite extent never prunes. */
function nearAccessories<S extends { readonly box: OrientedBox }>(
  solids: readonly S[],
  accessories: readonly ExternalBody[],
): readonly S[] {
  const extents = accessories.map((accessory) => boxExtent(accessory.box));
  return solids.filter((solid) => {
    const { min, max } = boxExtent(solid.box);
    if (![...min, ...max].every(Number.isFinite)) return true;
    return extents.some(
      (other) =>
        !(other.min.every(Number.isFinite) && other.max.every(Number.isFinite)) ||
        (max[0] >= other.min[0] - NEAR_MARGIN &&
          min[0] <= other.max[0] + NEAR_MARGIN &&
          max[1] >= other.min[1] - NEAR_MARGIN &&
          min[1] <= other.max[1] + NEAR_MARGIN &&
          max[2] >= other.min[2] - NEAR_MARGIN &&
          min[2] <= other.max[2] + NEAR_MARGIN),
    );
  });
}

/**
 * The clashes of the accessory bodies (valve operators) among `bodies` with every other body and every building solid, deeper than `tolerance`.
 * @invariant empty when no body is an accessory (no building boxes are built then)
 */
export function accessoryClashes(
  doc: CadDocument,
  bodies: readonly ExternalBody[],
  tolerance: number,
): Array<ExternalClash & { readonly kind: 'hard' | 'insulation' }> {
  const accessories = new Set(bodies.filter((body) => body.accessoryOf !== undefined).map((body) => body.id));
  if (accessories.size === 0) return [];
  const building = getBuilding(doc);
  const all: Array<{ readonly elementId: string; readonly box: OrientedBox }> = [];
  for (const element of Object.values(building.elements))
    for (const box of elementBoxes(doc, building, element)) all.push({ elementId: element.id, box });
  const solids = nearAccessories(
    all,
    bodies.filter((body) => accessories.has(body.id)),
  );
  return externalClashes(bodies, solids, tolerance, undefined, accessories).flatMap((clash) =>
    clash.kind !== 'clearance' && (accessories.has(clash.a) || accessories.has(clash.b)) ? [{ ...clash, kind: clash.kind }] : [],
  );
}
