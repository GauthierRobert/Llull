/** Re-reading a stored measurement (EN7) from the geometry it references: the value is never stored, so it follows its entities. */

import type { CadDocument, Entity, Vec3 } from '../model/types';
import type { Measurement, MeasurementKind, MeasurementRef } from '../model/measurements';
import { boundsCenter, entityBoundsInDoc } from './bounds';
import { closedShapeArea } from './shapeArea';
import { shapePerimeter } from './shapePerimeter';
import { sheetArea } from './sheetArea';
import { angleFromCosine, toDegrees } from '../lib/angle';
import { dot3, sub3, len3, distance3 } from '../lib/vec3';

/** `ok`: value read; `dangling`: a referenced entity no longer exists; `invalid`: the references cannot give this kind of value now. */
type MeasurementStatus = 'ok' | 'dangling' | 'invalid';

export interface MeasurementReading {
  readonly status: MeasurementStatus;
  /** Null unless `status` is `ok`. A `point` measurement reads its distance from the origin, its coordinates are in `vector`. */
  readonly value: number | null;
  /** `doc.units` for lengths, `doc.units²` for areas, `°` for angles. */
  readonly unit: string;
  readonly vector?: Vec3;
  /** Why the status is not `ok`. */
  readonly problem?: string;
}

/** Unit of the value of a kind in a document. */
const measurementUnit = (doc: Pick<CadDocument, 'units'>, kind: MeasurementKind): string =>
  kind === 'area' ? `${doc.units}²` : kind === 'angle' ? '°' : doc.units;

type Located = { readonly point: Vec3 } | { readonly status: MeasurementStatus; readonly problem: string };
type Resolved = { readonly entity: Entity } | { readonly status: MeasurementStatus; readonly problem: string };

const entityOf = (doc: CadDocument, ref: MeasurementRef): Resolved => {
  if (!('entityId' in ref)) return { status: 'invalid', problem: 'a fixed point is not an entity' };
  const entity = Object.hasOwn(doc.entities, ref.entityId) ? doc.entities[ref.entityId] : undefined;
  return entity === undefined ? { status: 'dangling', problem: `entity '${ref.entityId}' not found` } : { entity };
};

const locate = (doc: CadDocument, ref: MeasurementRef): Located => {
  if ('point' in ref) return { point: ref.point };
  const resolved = entityOf(doc, ref);
  return 'entity' in resolved ? { point: boundsCenter(entityBoundsInDoc(doc, resolved.entity)) } : resolved;
};

const radiusOf = (entity: Entity): number | null =>
  entity.kind === 'circle' || entity.kind === 'arc' || entity.kind === 'sphere' || entity.kind === 'cylinder' ? entity.radius : null;

const areaOf = (entity: Entity): number | null => (entity.kind === 'nurbs_surface' ? sheetArea(entity) : closedShapeArea(entity));

/** The entity of the single reference, measured by `measure` (null: this kind of entity has no such value). */
function entityValue(
  doc: CadDocument,
  refs: readonly MeasurementRef[],
  kind: string,
  measure: (e: Entity) => number | null,
): Partial<MeasurementReading> {
  const resolved = refs[0] === undefined ? { status: 'invalid' as const, problem: 'no reference' } : entityOf(doc, refs[0]);
  if (!('entity' in resolved)) return resolved;
  const value = measure(resolved.entity);
  return value === null || !Number.isFinite(value)
    ? { status: 'invalid', problem: `'${resolved.entity.id}' is a ${resolved.entity.kind}: it has no ${kind}` }
    : { status: 'ok', value };
}

function locations(doc: CadDocument, refs: readonly MeasurementRef[]): { points: Vec3[] } | { status: MeasurementStatus; problem: string } {
  const points: Vec3[] = [];
  for (const ref of refs) {
    const located = locate(doc, ref);
    if (!('point' in located)) return located;
    points.push(located.point);
  }
  return { points };
}

function lineAngle(doc: CadDocument, refs: readonly MeasurementRef[]): Partial<MeasurementReading> {
  const vectors: Vec3[] = [];
  for (const ref of refs) {
    const resolved = entityOf(doc, ref);
    if (!('entity' in resolved)) return resolved;
    if (resolved.entity.kind !== 'line')
      return { status: 'invalid', problem: `'${resolved.entity.id}' is a ${resolved.entity.kind}, not a line` };
    vectors.push([resolved.entity.end[0] - resolved.entity.start[0], resolved.entity.end[1] - resolved.entity.start[1], 0]);
  }
  return angleBetween(vectors[0], vectors[1]);
}

function angleBetween(a: Vec3 | undefined, b: Vec3 | undefined): Partial<MeasurementReading> {
  if (a === undefined || b === undefined || len3(a) < 1e-12 || len3(b) < 1e-12)
    return { status: 'invalid', problem: 'degenerate (zero length) arm' };
  return { status: 'ok', value: toDegrees(angleFromCosine(dot3(a, b) / (len3(a) * len3(b)))) };
}

function pointAngle(doc: CadDocument, refs: readonly MeasurementRef[]): Partial<MeasurementReading> {
  const located = locations(doc, refs);
  if (!('points' in located)) return located;
  const [vertex, arm1, arm2] = located.points;
  return vertex === undefined || arm1 === undefined || arm2 === undefined
    ? { status: 'invalid', problem: 'an angle needs 3 locations' }
    : angleBetween(sub3(arm1, vertex), sub3(arm2, vertex));
}

function evaluate(doc: CadDocument, m: Measurement): Partial<MeasurementReading> {
  switch (m.kind) {
    case 'distance': {
      const located = locations(doc, m.refs);
      const [a, b] = 'points' in located ? located.points : [];
      if (!('points' in located)) return located;
      return a === undefined || b === undefined
        ? { status: 'invalid', problem: 'a distance needs 2 locations' }
        : { status: 'ok', value: distance3(a, b) };
    }
    case 'angle':
      return m.refs.length === 2 ? lineAngle(doc, m.refs) : pointAngle(doc, m.refs);
    case 'area':
      return entityValue(doc, m.refs, 'area', areaOf);
    case 'perimeter':
      return entityValue(doc, m.refs, 'perimeter', shapePerimeter);
    case 'radius':
      return entityValue(doc, m.refs, 'radius', radiusOf);
    case 'point': {
      const located = locations(doc, m.refs);
      const vector = 'points' in located ? located.points[0] : undefined;
      if (!('points' in located)) return located;
      return vector === undefined
        ? { status: 'invalid', problem: 'a point needs 1 location' }
        : { status: 'ok', value: len3(vector), vector };
    }
  }
}

/** Reads `m` against `doc`: never throws; a missing entity gives `dangling`, an unmeasurable one `invalid`. */
export function evaluateMeasurement(doc: CadDocument, m: Measurement): MeasurementReading {
  const read = evaluate(doc, m);
  return {
    status: read.status ?? 'invalid',
    value: read.value ?? null,
    unit: measurementUnit(doc, m.kind),
    ...(read.vector === undefined ? {} : { vector: read.vector }),
    ...(read.problem === undefined ? {} : { problem: read.problem }),
  };
}
