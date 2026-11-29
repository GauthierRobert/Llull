// Readout of a continuous-measure chain (2D picks): segment lengths, running total and the angle at the last vertex, read through the same
// evaluator the stored measurements use. Presentation only: Keep dispatches add_measurement, nothing is built here.

import { createEmptyDocument, type CadDocument, type DocumentUnit, type Vec2, type Vec3 } from '@core/model/types';
import { evaluateMeasurement } from '@core/geometry/measurementReading';
import type { MeasurementRef } from '@core/model/measurements';

export interface ChainReadout {
  /** Length of every segment, in document units. */
  segments: number[];
  total: number;
  /** Degrees at the last vertex between the last two segments; null with fewer than three distinct picks. */
  angle: number | null;
  /** `add_measurement` params for the last segment / the last vertex angle (null when there is nothing to keep). */
  keepDistance: { kind: 'distance'; refs: MeasurementRef[] } | null;
  keepAngle: { kind: 'angle'; refs: MeasurementRef[] } | null;
}

const at = (p: Vec2): Vec3 => [p[0], p[1], 0];

/** Consecutive repeats (a double-click delivers two clicks at one place) carry no length. */
const distinctPicks = (points: ReadonlyArray<Vec2>): Vec2[] =>
  points.filter((p, i) => i === 0 || p[0] !== points[i - 1]?.[0] || p[1] !== points[i - 1]?.[1]);

/** Point-only measurements read no entity, so an empty document in `units` is all the evaluator needs. */
export function chainReadout(units: DocumentUnit, points: ReadonlyArray<Vec2>): ChainReadout {
  const doc: CadDocument = { ...createEmptyDocument(), units };
  const picks = distinctPicks(points);
  const segments = picks.flatMap((to, i) => {
    const from = picks[i - 1];
    if (from === undefined) return [];
    const reading = evaluateMeasurement(doc, { id: '', kind: 'distance', refs: [{ point: at(from) }, { point: at(to) }] });
    return reading.value === null ? [] : [reading.value];
  });
  const [a, b, c] = picks.slice(-3);
  const last = picks.at(-1);
  const previous = picks.at(-2);
  const angleRefs: MeasurementRef[] | null = a && b && c ? [{ point: at(b) }, { point: at(a) }, { point: at(c) }] : null;
  const angle = angleRefs === null ? null : evaluateMeasurement(doc, { id: '', kind: 'angle', refs: angleRefs }).value;
  return {
    segments,
    total: segments.reduce((sum, length) => sum + length, 0),
    angle,
    keepDistance: last && previous ? { kind: 'distance', refs: [{ point: at(previous) }, { point: at(last) }] } : null,
    keepAngle: angle !== null && angleRefs !== null ? { kind: 'angle', refs: angleRefs } : null,
  };
}
