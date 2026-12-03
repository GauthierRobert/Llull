/**
 * Beam section forces and moments (05 §13.x), measured on CalculiX 2.21: it has NO beam section-force output (`*EL FILE` / `*EL PRINT` have no such key and
 * `*SECTION PRINT` needs a surface of the internal 3D expansion, which has no user-visible numbers), so the stresses of the expansion are integrated over the
 * section. The deck prints `S` and `COORD` of every integration point of each rect / circ beam part (`*EL PRINT`, `beam/deck.ts`); at solve time per element and per
 * Gauss station the traction on the section (sxx, sxy, sxz: the tensor is in global axes) is integrated with the isoparametric weights of the section (`sectionRule.ts`) into
 * N, V1, V2, T, M1, M2. The Gauss-station values oscillate about the beam-theory value (a one-element 3D section), but their Gauss-weighted mean along the element is the
 * element-mean value to the 7 digits the .dat prints (cantilever: 437 499.9 against 437 500). Only these element means are stored (`FeResultsArtifact.beamSections`): the raw
 * tables (27 points x 2 tables per B32 element per load case) are dropped from the stored `dat`. The element ends follow at read time by statics (`sectionForces.ts`).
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
export type SectionComponents = readonly [N: number, V1: number, V2: number, T: number, M1: number, M2: number];

type Sections = NonNullable<FeResultsArtifact['beamSections']>;
type Dat = NonNullable<FeResultsArtifact['dat']>;

/** Station spacing tolerance: integration points of one Gauss station share their axial position to this fraction of the element length (the .dat prints 7 digits). */
const STATION_GAP = 1e-3;
/** A printed integration point lies on a rule point within this fraction of the section's reach. */
const RULE_MATCH = 1e-3;
/** Columns of a printed stress row (element, integration point, sxx, syy, szz, sxy, sxz, syz) and coordinate row (element, integration point, x, y, z). */
const STRESS_COLUMNS = 8;
const COORDINATE_COLUMNS = 5;
const STRESS_TITLE = 'stresses (elem';
const COORDINATE_TITLE = 'global coordinates';

type Stress6 = readonly [number, number, number, number, number, number];

interface PrintedPoint {
  readonly s: number;
  readonly u: number;
  readonly v: number;
  readonly stress: Stress6;
}

const forSet = (title: string, set: string): boolean => title.toUpperCase().includes(` FOR SET ${set.toUpperCase()} `);
const sameTime = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

/** Rows of the table of `prefix` for the element set `set` at `time`; undefined when it was not printed. */
const rowsOf = (tables: Dat['tables'], prefix: string, set: string, time: number): readonly (readonly number[])[] | undefined =>
  tables.find((table) => table.title.startsWith(prefix) && forSet(table.title, set) && sameTime(table.time, time))?.rows;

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

const NO_STRESS =
  'has no printed integration-point stresses (the results were solved before section forces were printed, or by another procedure): re-run fea_solve';

const noField = (part: BeamNodes, type: string): string =>
  `a ${part.section.kind} section of a ${type} beam has no section field in CalculiX 2.21 (the expansion of a pipe is B32R, whose stresses are not a section stress field: measured)`;

type Mean = Sections['steps'][number]['elements'][number];

/** The element means of one part at one step, or the reason they are unavailable. */
function partMeans(
  part: BeamNodes,
  block: FeMeshArtifact['blocks'][number],
  tables: { readonly stress: readonly (readonly number[])[]; readonly coordinates: readonly (readonly number[])[] },
): readonly Mean[] | string {
  const type = block.type === 'B31' ? 'B31' : 'B32';
  const rule = sectionRule(part.section, type);
  if (rule === null) return noField(part, type);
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
  const weights = STATION_WEIGHTS[type];
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const result: Mean[] = [];
  for (const row of block.elements) {
    const ends = endsOf(row);
    const a = ends === null ? undefined : part.at.get(ends.first);
    const b = ends === null ? undefined : part.at.get(ends.last);
    if (ends === null || a === undefined || b === undefined) return 'an element has an end node outside the mesh';
    const stresses = stress.get(ends.id);
    const places = coordinates.get(ends.id);
    if (stresses === undefined || places === undefined || stresses.length !== places.length) return `element ${ends.id} ${NO_STRESS}`;
    const points: PrintedPoint[] = stresses.flatMap((entry, index) => {
      const place = places[index];
      if (place === undefined) return [];
      const offset = sub3(place, a);
      return [{ s: dot3(offset, part.axis), u: dot3(offset, part.u), v: dot3(offset, part.v), stress: entry }];
    });
    const groups = stationsOf(points, Math.abs(dot3(sub3(b, a), part.axis)), weights.length, rule.length);
    const integrated = groups?.map((group) => integrate(group, rule, part));
    const stations = integrated?.filter((entry): entry is SectionComponents => entry !== null);
    if (stations === undefined || stations.length !== integrated?.length)
      return `element ${ends.id}: the printed integration points are not the ${weights.length} x ${rule.length} Gauss layout of a ${type} ${part.section.kind} section`;
    const mean = [0, 1, 2, 3, 4, 5].map(
      (index) => stations.reduce((sum, station, at) => sum + (weights[at] as number) * (station[index] as number), 0) / total,
    );
    result.push({ entityId: part.entityId, element: ends.id, mean });
  }
  return result;
}

/**
 * Solve-time extraction: the element means of every rect / circ beam part at every result step from the printed `.dat` tables, and `dat` without those tables.
 * @invariant a mesh without a beam part returns no sections and the `dat` unchanged; a part without printed tables or with a layout this reader does not know is listed in `skipped`, never silently dropped
 */
export function extractBeamSections(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  steps: FeResultsArtifact['steps'],
  dat: Dat,
): { readonly sections?: Sections; readonly dat: Dat } {
  const parts = beamNodesOf(doc, analysisId, mesh);
  const context = buildDeckContext(doc, analysisId, mesh);
  if ('code' in parts || parts.length === 0 || context === null) return { dat };
  const sets = parts.map((part) => context.elset(part.entityId));
  const isBeamTable = (title: string): boolean =>
    (title.startsWith(STRESS_TITLE) || title.startsWith(COORDINATE_TITLE)) && sets.some((set) => forSet(title, set));
  const skipped = new Map<string, string>();
  const perStep = steps.map((step) => {
    const elements: Mean[] = [];
    for (const part of parts) {
      const block = mesh.blocks.find(
        (candidate) => candidate.entityId === part.entityId && (candidate.type === 'B31' || candidate.type === 'B32'),
      );
      const set = context.elset(part.entityId);
      const stress = rowsOf(dat.tables, STRESS_TITLE, set, step.time);
      const coordinates = rowsOf(dat.tables, COORDINATE_TITLE, set, step.time);
      if (block === undefined || skipped.has(part.entityId)) continue;
      const found =
        sectionRule(part.section, block.type === 'B31' ? 'B31' : 'B32') === null
          ? noField(part, block.type)
          : stress === undefined || coordinates === undefined
            ? `${part.section.kind} part ${NO_STRESS}`
            : partMeans(part, block, { stress, coordinates });
      if (typeof found === 'string') skipped.set(part.entityId, found);
      else appendAll(elements, found);
    }
    return { step: step.step, elements };
  });
  return {
    sections: { steps: perStep, skipped: [...skipped].map(([entityId, reason]) => ({ entityId, reason })) },
    dat: { ...dat, tables: dat.tables.filter((table) => !isBeamTable(table.title)) },
  };
}
