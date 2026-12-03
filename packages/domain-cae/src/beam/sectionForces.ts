/**
 * Beam section forces and moments (05 §13.x), measured on CalculiX 2.21: it has NO beam section-force output (`*EL FILE` / `*EL PRINT` have no such key and
 * `*SECTION PRINT` needs a surface of the internal 3D expansion, which has no user-visible numbers), so the stresses of the expansion are integrated over the
 * section. The deck prints `S` and `COORD` of every integration point of each rect / circ beam part (`*EL PRINT`, `beam/deck.ts`); per element and per Gauss
 * station the traction on the section (sxx, sxy, sxz: the tensor is in global axes) is integrated with the isoparametric weights of the section
 * (`sectionRule.ts`) into N, V1, V2, T, M1, M2. The Gauss-station values oscillate about the beam-theory value (a one-element 3D section), but their Gauss-weighted
 * mean along the element is the element-mean value to the 7 digits the .dat prints (cantilever below: 437 499.9 against 437 500). So each element carries the
 * MEAN of N, V1, V2, T, M1, M2 and its end values come from equilibrium: N, V1, V2, T keep the mean (piecewise constant), the moments follow dM/dx = -axis x V.
 */

import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { maxOf } from '@lib/arrayExtrema';
import { dot3, sub3 } from '@lib/vec3';
import { buildDeckContext } from '../decks/context';
import { type BeamNodes, beamNodesOf } from './results';
import { sectionRule, STATION_WEIGHTS, type RulePoint } from './sectionRule';

/** N, V1, V2, T, M1, M2: the force and moment the material on the +axis side of the section exerts on the other side, about the section centroid, in the section axes. */
type SectionComponents = readonly [N: number, V1: number, V2: number, T: number, M1: number, M2: number];

export const SECTION_COMPONENTS = ['N', 'V1', 'V2', 'T', 'M1', 'M2'] as const;

export interface BeamElementForces {
  readonly entityId: string;
  readonly element: number;
  /** The element's end nodes in its own order; `start` is at the first, `end` at the last. */
  readonly nodes: readonly [number, number];
  readonly start: SectionComponents;
  readonly end: SectionComponents;
}

export interface BeamForcesResult {
  readonly elements: readonly BeamElementForces[];
  /** Parts whose forces are not available (name and reason); the others are in `elements`. */
  readonly skipped: readonly { readonly entityId: string; readonly reason: string }[];
  /** World unit vectors of each part's section frame: axis (N, T, M about it), 1-axis (V1, M1), 2-axis (V2, M2). */
  readonly frames: readonly { readonly entityId: string; readonly axis: Vec3; readonly axis1: Vec3; readonly axis2: Vec3 }[];
}

type Failure = { readonly code: string; readonly message: string };
const unavailable = (message: string): Failure => ({ code: 'FEA_BEAM_FORCES_UNAVAILABLE', message });

/** Station spacing tolerance: integration points of one Gauss station share their axial position to this fraction of the element length (the .dat prints 7 digits). */
const STATION_GAP = 1e-3;
/** A printed integration point lies on a rule point within this fraction of the section's reach. */
const RULE_MATCH = 1e-3;
/** Columns of a printed stress row (element, integration point, sxx, syy, szz, sxy, sxz, syz) and coordinate row (element, integration point, x, y, z). */
const STRESS_COLUMNS = 8;
const COORDINATE_COLUMNS = 5;

type Stress6 = readonly [number, number, number, number, number, number];
type Table = NonNullable<FeResultsArtifact['dat']>['tables'];

interface PrintedPoint {
  readonly s: number;
  readonly u: number;
  readonly v: number;
  readonly stress: Stress6;
}

/** Rows of the table of `prefix` for the element set `set` at `time`; undefined when it was not printed. */
const rowsOf = (tables: Table, prefix: string, set: string, time: number): readonly (readonly number[])[] | undefined =>
  tables.find(
    (table) =>
      table.title.startsWith(prefix) &&
      table.title.toUpperCase().includes(` FOR SET ${set.toUpperCase()} `) &&
      Math.abs(table.time - time) <= 1e-6 * Math.max(1, Math.abs(time)),
  )?.rows;

/** The printed rows by element, each element's rows in integration-point order; null when a row has not the printed column count. */
function byElement<T>(rows: readonly (readonly number[])[], columns: number, read: (row: readonly number[]) => T): Map<number, T[]> | null {
  const grouped = new Map<number, T[]>();
  for (const row of [...rows].sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number))) {
    if (row.length !== columns) return null;
    const element = row[0] as number;
    grouped.set(element, [...(grouped.get(element) ?? []), read(row)]);
  }
  return grouped;
}

/** Traction `sigma . axis` of a stress (global axes) on the section with normal `axis`. */
function traction(stress: Stress6, axis: Vec3): Vec3 {
  const [sxx, syy, szz, sxy, sxz, syz] = stress;
  return [
    sxx * axis[0] + sxy * axis[1] + sxz * axis[2],
    sxy * axis[0] + syy * axis[1] + syz * axis[2],
    sxz * axis[0] + syz * axis[1] + szz * axis[2],
  ];
}

/** Integrates one station (the points sharing an axial position) with the section rule: [N, V1, V2, T, M1, M2]; null when a point is not on a rule point. */
function integrate(points: readonly PrintedPoint[], rule: readonly RulePoint[], part: BeamNodes): SectionComponents | null {
  const total = [0, 0, 0, 0, 0, 0];
  const reach = maxOf(rule.map((entry) => Math.hypot(entry.u, entry.v)));
  for (const point of points) {
    let best: RulePoint | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const entry of rule) {
      const distance = Math.hypot(entry.u - point.u, entry.v - point.v);
      if (distance < bestDistance) [best, bestDistance] = [entry, distance];
    }
    if (best === undefined || bestDistance > RULE_MATCH * reach) return null;
    const t = traction(point.stress, part.axis);
    const [tn, tu, tv] = [dot3(t, part.axis), dot3(t, part.u), dot3(t, part.v)];
    [tn, tu, tv, point.u * tv - point.v * tu, point.v * tn, -point.u * tn].forEach((value, index) => {
      total[index] = (total[index] as number) + value * best.weight;
    });
  }
  const [n, v1, v2, t, m1, m2] = total as [number, number, number, number, number, number];
  return [n, v1, v2, t, m1, m2];
}

/** The printed points of one element, grouped into axial stations (ascending); null when the layout is not the expected Gauss one. */
function stationsOf(points: readonly PrintedPoint[], length: number, stations: number, perStation: number): PrintedPoint[][] | null {
  const groups: PrintedPoint[][] = [];
  for (const point of [...points].sort((a, b) => a.s - b.s)) {
    const last = groups.at(-1);
    const anchor = last?.[0];
    if (last !== undefined && anchor !== undefined && point.s - anchor.s <= STATION_GAP * length) last.push(point);
    else groups.push([point]);
  }
  return groups.length === stations && groups.every((group) => group.length === perStation) ? groups : null;
}

/** First and last node of an element row `[id, n1, (mid,) n2]`. */
function endsOf(row: readonly number[]): { readonly id: number; readonly first: number; readonly last: number } | null {
  const [id, first] = row;
  const last = row.at(-1);
  return id === undefined || first === undefined || last === undefined || row.length < 3 ? null : { id, first, last };
}

/** Element mean of the stations and the end values by equilibrium (see the file comment). */
function elementForces(
  part: BeamNodes,
  ends: { readonly id: number; readonly first: number; readonly last: number },
  a: Vec3,
  b: Vec3,
  stations: readonly SectionComponents[],
  type: 'B31' | 'B32',
): BeamElementForces {
  const weights = STATION_WEIGHTS[type];
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const mean = (index: number): number =>
    stations.reduce((sum, station, at) => sum + (weights[at] as number) * (station[index] as number), 0) / total;
  const [n, v1, v2, t, m1, m2] = [mean(0), mean(1), mean(2), mean(3), mean(4), mean(5)];
  const half = (dot3(sub3(b, part.start), part.axis) - dot3(sub3(a, part.start), part.axis)) / 2;
  const at = (offset: number): SectionComponents => [n, v1, v2, t, m1 + v2 * offset, m2 - v1 * offset];
  return { entityId: part.entityId, element: ends.id, nodes: [ends.first, ends.last], start: at(-half), end: at(half) };
}

const NO_STRESS =
  'has no printed integration-point stresses (the results were solved before section forces were printed, or by another procedure): re-run fea_solve';

function partForces(
  part: BeamNodes,
  block: FeMeshArtifact['blocks'][number],
  tables: { readonly stress: readonly (readonly number[])[]; readonly coordinates: readonly (readonly number[])[] },
): readonly BeamElementForces[] | string {
  const type = block.type === 'B31' ? 'B31' : 'B32';
  const rule = sectionRule(part.section, type);
  if (rule === null)
    return `a ${part.section.kind} section of a ${type} beam has no section field in CalculiX 2.21 (the expansion of a pipe is B32R, whose stresses are not a section stress field: measured)`;
  const stress = byElement<Stress6>(tables.stress, STRESS_COLUMNS, (row) => [
    row[2] as number,
    row[3] as number,
    row[4] as number,
    row[5] as number,
    row[6] as number,
    row[7] as number,
  ]);
  const coordinates = byElement<Vec3>(tables.coordinates, COORDINATE_COLUMNS, (row) => [
    row[2] as number,
    row[3] as number,
    row[4] as number,
  ]);
  if (stress === null || coordinates === null) return 'its printed integration-point tables have not the expected columns';
  const result: BeamElementForces[] = [];
  for (const row of block.elements) {
    const ends = endsOf(row);
    const a = ends === null ? undefined : part.at.get(ends.first);
    const b = ends === null ? undefined : part.at.get(ends.last);
    if (ends === null || a === undefined || b === undefined) return `an element has an end node outside the mesh`;
    const stresses = stress.get(ends.id);
    const places = coordinates.get(ends.id);
    if (stresses === undefined || places === undefined || stresses.length !== places.length) return `element ${ends.id} ${NO_STRESS}`;
    const points: PrintedPoint[] = stresses.flatMap((entry, index) => {
      const place = places[index];
      if (place === undefined) return [];
      const offset = sub3(place, a);
      return [{ s: dot3(offset, part.axis), u: dot3(offset, part.u), v: dot3(offset, part.v), stress: entry }];
    });
    const groups = stationsOf(points, Math.abs(dot3(sub3(b, a), part.axis)), STATION_WEIGHTS[type].length, rule.length);
    const integrated = groups?.map((group) => integrate(group, rule, part));
    const sections = integrated?.filter((entry): entry is SectionComponents => entry !== null);
    if (sections === undefined || sections.length !== integrated?.length)
      return `element ${ends.id}: the printed integration points are not the ${STATION_WEIGHTS[type].length} x ${rule.length} Gauss layout of a ${type} ${part.section.kind} section`;
    result.push(elementForces(part, ends, a, b, sections, type));
  }
  return result;
}

/**
 * Section forces and moments of every beam element of a solved static case, in the analysis force / length units.
 * @invariant read-only: from the verified results' `.dat` tables only; conventions: N tension positive; V1 / V2 along the section 1 / 2 axes, T about the beam axis, M1 / M2 about the 1 / 2 axes,
 *   all as the +axis side acts on the -axis side (cantilever tip load P along +1: V1 = +P, M2 = +P (L - x))
 * @failure no beam part -> FEA_BEAM_FORCES_UNAVAILABLE; the case has no printed stress tables (modal / buckling, or solved by an older llull) -> same; a pipe part is listed in `skipped`
 */
export function beamSectionForces(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  step: { readonly time: number },
  entityId: string | undefined,
): BeamForcesResult | Failure {
  const parts = beamNodesOf(doc, analysisId, mesh);
  if ('code' in parts) return unavailable(parts.message);
  const wanted = parts.filter((part) => entityId === undefined || part.entityId === entityId);
  if (wanted.length === 0)
    return unavailable(entityId === undefined ? 'the analysis has no beam part' : `'${entityId}' is not a beam part of the analysis`);
  const context = buildDeckContext(doc, analysisId, mesh);
  const tables = results.dat?.tables ?? [];
  const elements: BeamElementForces[] = [];
  const skipped: { entityId: string; reason: string }[] = [];
  for (const part of wanted) {
    const block = mesh.blocks.find(
      (candidate) => candidate.entityId === part.entityId && (candidate.type === 'B31' || candidate.type === 'B32'),
    );
    const set = context?.elset(part.entityId);
    const stress = set === undefined ? undefined : rowsOf(tables, 'stresses (elem', set, step.time);
    const coordinates = set === undefined ? undefined : rowsOf(tables, 'global coordinates', set, step.time);
    if (block === undefined) continue;
    if (stress === undefined || coordinates === undefined) {
      skipped.push({ entityId: part.entityId, reason: `${part.section.kind} part ${NO_STRESS}` });
      continue;
    }
    const found = partForces(part, block, { stress, coordinates });
    if (typeof found === 'string') skipped.push({ entityId: part.entityId, reason: found });
    else appendAll(elements, found);
  }
  if (elements.length === 0)
    return unavailable(`no section forces: ${skipped.map((entry) => `'${entry.entityId}': ${entry.reason}`).join('; ')}`);
  return { elements, skipped, frames: wanted.map((part) => ({ entityId: part.entityId, axis: part.axis, axis1: part.u, axis2: part.v })) };
}
