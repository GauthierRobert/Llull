/**
 * Geometry of a duct run (TR-HVC-01 on the shared linear-route kernel): the polyline of its legs, a spec elbow at every turn (radius = radiusFactor x the duct
 * dimension in the turn plane; mitred when the row has none), tangent points and arcs, and the straight segment bodies between them. Lengths along the run are
 * corner to corner (what friction and takeoff measure). Pure; mm.
 * @invariant a covering row the spec lacks, or a lining that fills the section, is HVC_COVERING_INVALID; every turn needs an elbow row of the run shape (elbow90 / elbow45 by angle, else elbow): HVC_NO_FITTING; a leg shorter than its tangents is HVC_ROUTE_INVALID
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import { polylineLength, turnsOf, unitVector, walkLegs, type TurnPlane } from '../../shared/linearRoute';
import { coveringProblem } from '../flow/covering';
import { sectionSize } from '../flow/section';
import type { DuctRun, DuctSection, DuctShape, HvacFitting, HvacFittingType, HvacSpec } from '../model';

/** Display step of an elbow arc, degrees (a rendering proportion). */
const ARC_STEP_DEG = 15;
/** An elbow of 90 +- this angle is a 90-degree elbow (and 45 likewise), degrees: a classification tolerance. */
const ANGLE_CLASS_TOLERANCE_DEG = 1;

export interface DuctElbow {
  readonly index: number;
  readonly point: Vec3;
  /** Distance of the corner from the run start, mm. */
  readonly atMm: number;
  readonly angleDeg: number;
  readonly plane: TurnPlane;
  readonly fitting: HvacFitting;
  readonly radiusMm: number;
  readonly tangentMm: number;
  readonly arc: readonly Vec3[];
}

export interface DuctSegment {
  readonly leg: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly startMm: number;
  readonly lengthMm: number;
  readonly bodyFrom: Vec3;
  readonly bodyTo: Vec3;
}

export interface DuctGeometry {
  readonly ok: true;
  readonly points: readonly Vec3[];
  readonly segments: readonly DuctSegment[];
  readonly elbows: readonly DuctElbow[];
  readonly lengthMm: number;
}

export interface DuctGeometryFailure {
  readonly ok: false;
  readonly code: 'HVC_NO_FITTING' | 'HVC_ROUTE_INVALID' | 'HVC_COVERING_INVALID';
  readonly reason: string;
}

/** The spec row of `type` for `shape` (a shape-specific row wins over an `any` row). */
export function fittingOf(spec: HvacSpec, types: readonly HvacFittingType[], shape: DuctShape): HvacFitting | undefined {
  for (const type of types) {
    const row =
      spec.fittings.find((fitting) => fitting.type === type && fitting.shape === shape) ??
      spec.fittings.find((fitting) => fitting.type === type && fitting.shape === 'any');
    if (row !== undefined) return row;
  }
  return undefined;
}

/** Elbow row for a turn of `angleDeg`: elbow90 / elbow45 when the angle is one, then the generic elbow. */
export function elbowFitting(spec: HvacSpec, shape: DuctShape, angleDeg: number): HvacFitting | undefined {
  const near = (value: number): boolean => Math.abs(angleDeg - value) <= ANGLE_CLASS_TOLERANCE_DEG;
  const types: HvacFittingType[] = near(90) ? ['elbow90', 'elbow'] : near(45) ? ['elbow45', 'elbow'] : ['elbow'];
  return fittingOf(spec, types, shape);
}

/** The duct dimension in the plane of a turn: across for a horizontal turn, up for a vertical one. */
const turnDimension = (section: DuctSection, plane: TurnPlane): number => sectionSize(section)[plane === 'horizontal' ? 0 : 1];

function arcPoints(corner: Vec3, before: Vec3, after: Vec3, angleDeg: number, radius: number, tangent: number): Vec3[] {
  if (!(radius > 0)) return [corner, corner];
  const entry = sub3(corner, scale3(before, tangent));
  const inward = unitVector(sub3(after, scale3(before, dot3(after, before))));
  const centre = add3(entry, scale3(inward, radius));
  const steps = Math.max(2, Math.ceil(angleDeg / ARC_STEP_DEG));
  return Array.from({ length: steps + 1 }, (_, k) => {
    const phi = ((angleDeg * k) / steps) * (Math.PI / 180);
    return add3(centre, add3(scale3(inward, -radius * Math.cos(phi)), scale3(before, radius * Math.sin(phi))));
  });
}

/** Geometry of `run` under `spec` with `section` (default: the run's own; `auto` = no elbow radius yet). */
export function ductGeometry(
  run: Pick<DuctRun, 'start' | 'legs' | 'shape' | 'section' | 'insulationId' | 'liningId' | 'elbowRadiusFactor'>,
  spec: HvacSpec,
  section: DuctSection | 'auto' = run.section,
): DuctGeometry | DuctGeometryFailure {
  const covering = coveringProblem(run, spec, section);
  if (covering !== null) return { ok: false, code: 'HVC_COVERING_INVALID', reason: covering };
  const walked = walkLegs(run.start, run.legs);
  if (!walked.ok) return { ok: false, code: 'HVC_ROUTE_INVALID', reason: walked.reason };
  const { points } = walked;
  const starts: number[] = [0];
  for (let k = 1; k < points.length; k++) starts.push((starts[k - 1] as number) + len3(sub3(points[k] as Vec3, points[k - 1] as Vec3)));
  const elbows: DuctElbow[] = [];
  for (const turn of turnsOf(points)) {
    if (turn.angleDeg > 179)
      return {
        ok: false,
        code: 'HVC_ROUTE_INVALID',
        reason: `the run reverses at point ${turn.index} (${+turn.angleDeg.toFixed(2)} degrees)`,
      };
    const fitting = elbowFitting(spec, run.shape, turn.angleDeg);
    if (fitting === undefined)
      return {
        ok: false,
        code: 'HVC_NO_FITTING',
        reason: `spec ${spec.id} has no elbow row for ${run.shape} ducts (turn ${turn.index}, ${+turn.angleDeg.toFixed(2)} degrees)`,
      };
    const factor = run.elbowRadiusFactor ?? fitting.radiusFactor;
    const radius = section === 'auto' || factor === undefined ? 0 : factor * turnDimension(section, turn.plane);
    const tangent = radius * Math.tan((turn.angleDeg * Math.PI) / 360);
    elbows.push({
      index: turn.index,
      point: turn.point,
      atMm: starts[turn.index] as number,
      angleDeg: turn.angleDeg,
      plane: turn.plane,
      fitting,
      radiusMm: radius,
      tangentMm: tangent,
      arc: arcPoints(turn.point, turn.before, turn.after, turn.angleDeg, radius, tangent),
    });
  }
  const tangentAt = (index: number): number => elbows.find((elbow) => elbow.index === index)?.tangentMm ?? 0;
  const segments: DuctSegment[] = [];
  for (let leg = 0; leg + 1 < points.length; leg++) {
    const [from, to] = [points[leg] as Vec3, points[leg + 1] as Vec3];
    const lengthMm = len3(sub3(to, from));
    const [cutStart, cutEnd] = [tangentAt(leg), tangentAt(leg + 1)];
    if (cutStart + cutEnd > lengthMm + 1e-9)
      return {
        ok: false,
        code: 'HVC_ROUTE_INVALID',
        reason: `leg ${leg} is ${+lengthMm.toFixed(3)} mm: shorter than its elbow tangents (${+cutStart.toFixed(3)} + ${+cutEnd.toFixed(3)} mm)`,
      };
    const u = unitVector(sub3(to, from));
    segments.push({
      leg,
      from,
      to,
      startMm: starts[leg] as number,
      lengthMm,
      bodyFrom: add3(from, scale3(u, cutStart)),
      bodyTo: sub3(to, scale3(u, cutEnd)),
    });
  }
  return { ok: true, points, segments, elbows, lengthMm: polylineLength(points) };
}

/** Point and leg direction at `atMm` along the run (clamped to the run). */
export function pointAlong(geometry: DuctGeometry, atMm: number): { point: Vec3; direction: Vec3; leg: number } {
  const segments = geometry.segments;
  const index = segments.findIndex((segment) => atMm <= segment.startMm + segment.lengthMm + 1e-9);
  const segment = (index < 0 ? segments.at(-1) : segments[index]) as DuctSegment;
  const u = unitVector(sub3(segment.to, segment.from));
  const offset = Math.max(0, Math.min(segment.lengthMm, atMm - segment.startMm));
  return { point: add3(segment.from, scale3(u, offset)), direction: u, leg: segment.leg };
}

/** Distance along the run of `{ leg, distance }`, or null when outside the leg. */
export function alongOf(geometry: DuctGeometry, leg: number, distance: number): number | null {
  const segment = geometry.segments[leg];
  if (segment === undefined || !(distance >= 0) || distance > segment.lengthMm + 1e-9) return null;
  return segment.startMm + distance;
}

/** Whether `atMm` lies on a straight stretch (outside every elbow's tangent zone, `marginMm` extra), interior or at an end. */
export function onStraight(geometry: DuctGeometry, atMm: number, marginMm = 0): boolean {
  return geometry.elbows.every(
    (elbow) => Math.abs(atMm - elbow.atMm) >= elbow.tangentMm + marginMm - 1e-9 && Math.abs(atMm - elbow.atMm) > 1e-6,
  );
}
