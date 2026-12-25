/**
 * Everything derived from a conveyor record and from a chute record (gap 12 S3P-CIV-03): the path, the loaded cross-section, the capacity, the head pulley and its discharge trajectory, the findings (stable codes) and,
 * for a chute, the stream from the head to its receiver with the drop height, the impact angle and the offset of the free landing from the target.
 * @invariant pure; read from the records and the other conveyors only, never stored: a revised conveyor re-derives its chutes
 */

import type { Vec3 } from '@core/model/vectors';
import {
  beltMassPerMetreKg,
  beltSurfaceRadiusMm,
  capacity,
  crossSection,
  loadCentroidRadiusMm,
  minConcaveRadiusMm,
  minConvexRadiusMm,
  trajectory,
  type Capacity,
  type CrossSection,
  type Trajectory,
} from './beltMath';
import { maxOf } from '@lib/arrayExtrema';
import { materialRow, type ChuteRecord, type ConveyorRecord, type MaterialHandlingSlice } from './model';
import { pathOf, pointAlong, type ConveyorPath } from './path';

export interface Finding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly objectIds: readonly string[];
}

const rad = (degrees: number): number => (degrees * Math.PI) / 180;

export interface Analysis {
  readonly record: ConveyorRecord;
  readonly path: ConveyorPath;
  readonly section: CrossSection;
  readonly capacity: Capacity;
  /** Radius of the load centroid on the head pulley (pulley + belt + half the load depth), mm: the release condition and the trajectory use it. */
  readonly centroidRadiusMm: number;
  /** Centre of the head pulley, world mm. */
  readonly headCentre: Vec3;
  readonly headSlopeDeg: number;
  readonly findings: readonly Finding[];
}

/** World point of `local` = (forward mm, up mm) from `centre` along the plan heading of `record`. */
export function inPlane(record: ConveyorRecord, centre: Vec3, forwardMm: number, upMm: number): Vec3 {
  const h = rad(record.headingDeg);
  return [centre[0] + Math.cos(h) * forwardMm, centre[1] + Math.sin(h) * forwardMm, centre[2] + upMm];
}

function findingsOf(record: ConveyorRecord, path: ConveyorPath, section: CrossSection, load: Capacity): Finding[] {
  const found: Finding[] = [];
  const material = materialRow(record.material);
  const limit = material?.maxInclineDeg;
  if (limit !== undefined && path.maxSlopeDeg > limit)
    found.push({
      code: 'CNV_INCLINE',
      severity: 'error',
      message: `${record.mark}: the steepest slope ${+path.maxSlopeDeg.toFixed(2)} degrees is above ${limit} degrees, the maximum conveying inclination of ${record.material}`,
      objectIds: [record.id],
    });
  const minConvex = minConvexRadiusMm(record.beltWidthMm, record.troughDeg);
  record.sections.forEach((entry, index) => {
    if (entry.kind !== 'curve') return;
    if (entry.curve === 'convex' && entry.radiusMm < minConvex)
      found.push({
        code: 'CNV_CONVEX_RADIUS',
        severity: 'error',
        message: `${record.mark}: convex curve ${index + 1} radius ${entry.radiusMm} mm is below the minimum ${Math.round(minConvex)} mm of a ${record.beltWidthMm} mm belt troughed at ${record.troughDeg} degrees`,
        objectIds: [record.id],
      });
    if (entry.curve === 'concave' && record.tensionN !== undefined) {
      const slope = maxOf(path.stations.filter((station) => station.section === index).map((station) => Math.abs(station.slopeDeg)));
      const minConcave = minConcaveRadiusMm(record.tensionN, beltMassPerMetreKg(record.beltWidthMm), slope);
      if (entry.radiusMm < minConcave)
        found.push({
          code: 'CNV_CONCAVE_RADIUS',
          severity: 'error',
          message: `${record.mark}: concave curve ${index + 1} radius ${entry.radiusMm} mm is below ${Math.round(minConcave)} mm, the radius at which the belt tension ${record.tensionN} N lifts the empty belt off the idlers (belt mass only)`,
          objectIds: [record.id],
        });
    }
  });
  if (path.maxSlopeDeg >= record.surchargeDeg)
    found.push({
      code: 'CNV_SLOPE_SURCHARGE',
      severity: 'warning',
      message: `${record.mark}: the steepest slope ${+path.maxSlopeDeg.toFixed(2)} degrees reaches the surcharge angle ${record.surchargeDeg} degrees: the surcharge slides off, the capacity counts the trough only`,
      objectIds: [record.id],
    });
  if (record.requiredTph !== undefined && load.tph < record.requiredTph)
    found.push({
      code: 'CNV_CAPACITY',
      severity: 'error',
      message: `${record.mark}: the capacity ${+load.tph.toFixed(1)} t/h (cross-section ${Math.round(section.areaMm2)} mm2 at ${record.beltSpeedMs} m/s) is below the required ${record.requiredTph} t/h`,
      objectIds: [record.id],
    });
  return found;
}

/** The analysis of `record`, or the problem text of its path. */
export function analyse(record: ConveyorRecord): Analysis | { readonly problem: string } {
  const path = pathOf(record);
  if ('problem' in path) return path;
  const section = crossSection(record.beltWidthMm, record.troughDeg, record.surchargeDeg);
  const load = capacity(section, record.beltSpeedMs, record.densityKgM3, path.maxSlopeDeg, record.surchargeDeg);
  const last = path.stations[path.stations.length - 1];
  const head = last?.point ?? record.origin;
  const slope = last?.slopeDeg ?? 0;
  const [h, a] = [rad(record.headingDeg), rad(slope)];
  const radius = record.headPulleyDiameterMm / 2;
  const centre: Vec3 = [
    head[0] + Math.cos(h) * Math.sin(a) * radius,
    head[1] + Math.sin(h) * Math.sin(a) * radius,
    head[2] - Math.cos(a) * radius,
  ];
  return {
    record,
    path,
    section,
    capacity: load,
    centroidRadiusMm: loadCentroidRadiusMm(record.headPulleyDiameterMm, section),
    headCentre: centre,
    headSlopeDeg: slope,
    findings: findingsOf(record, path, section, load),
  };
}

export interface WorldTrajectory {
  readonly trajectory: Trajectory;
  readonly points: readonly Vec3[];
  readonly release: Vec3;
  readonly landing: Vec3;
}

/** The head discharge of `analysis` down to the world elevation `targetZMm`, in world points; null when the target is above the release point. */
export function headDischarge(analysis: Analysis, targetZMm: number, samples = 24): WorldTrajectory | null {
  const { record, headCentre, headSlopeDeg } = analysis;
  const result = trajectory(
    record.beltSpeedMs,
    analysis.centroidRadiusMm,
    beltSurfaceRadiusMm(record.headPulleyDiameterMm),
    headSlopeDeg,
    targetZMm - headCentre[2],
    samples,
  );
  if (result === null) return null;
  const points = result.points.map((point) => inPlane(record, headCentre, point.xMm, point.yMm));
  return { trajectory: result, points, release: points[0] as Vec3, landing: points[points.length - 1] as Vec3 };
}

export interface ChuteAnalysis {
  readonly chute: ChuteRecord;
  readonly from: Analysis;
  readonly target: Vec3;
  /** Receiver belt (surface direction) at the target, when the receiver is a conveyor. */
  readonly receiver: { readonly analysis: Analysis; readonly slopeDeg: number } | null;
  readonly discharge: WorldTrajectory;
  readonly dropMm: number;
  readonly impactDeg: number;
  readonly offsetMm: number;
  /** Stream polyline: the free fall from the release point, then the spoon to the target. */
  readonly stream: readonly Vec3[];
  readonly findings: readonly Finding[];
}

/** A chute or the reason it has no geometry (`CHT_*` code and text). */
export function analyseChute(
  slice: MaterialHandlingSlice,
  chute: ChuteRecord,
): ChuteAnalysis | { readonly code: string; readonly problem: string } {
  const source = Object.hasOwn(slice.conveyors, chute.fromConveyor) ? slice.conveyors[chute.fromConveyor] : undefined;
  if (source === undefined)
    return { code: 'CHT_CONVEYOR_UNKNOWN', problem: `the discharging conveyor ${chute.fromConveyor} no longer exists` };
  const from = analyse(source);
  if ('problem' in from) return { code: 'CHT_CONVEYOR_UNKNOWN', problem: `${source.mark}: ${from.problem}` };
  let target: Vec3;
  let receiver: ChuteAnalysis['receiver'] = null;
  if ('conveyor' in chute.to) {
    const record = Object.hasOwn(slice.conveyors, chute.to.conveyor) ? slice.conveyors[chute.to.conveyor] : undefined;
    const analysis = record === undefined ? null : analyse(record);
    if (analysis === null || 'problem' in analysis)
      return { code: 'CHT_RECEIVER_UNKNOWN', problem: `the receiving conveyor ${chute.to.conveyor} no longer exists or has no path` };
    const at = pointAlong(analysis.path, chute.to.alongMm);
    target = at.point;
    receiver = { analysis, slopeDeg: at.slopeDeg };
  } else target = [...chute.to.point] as Vec3;
  const discharge = headDischarge(from, target[2]);
  if (discharge === null)
    return {
      code: 'CHT_TARGET_ABOVE',
      problem: `the target at ${Math.round(target[2])} mm is above the release point of the stream: the head must be higher than the receiver`,
    };
  const landing = discharge.landing;
  const offset = Math.hypot(landing[0] - target[0], landing[1] - target[1]);
  const dropMm = from.headCentre[2] + (source.headPulleyDiameterMm / 2) * Math.cos(rad(from.headSlopeDeg)) - target[2];
  const [vx, vy] = discharge.trajectory.velocityMs;
  const landingVy = vy - 9.80665 * discharge.trajectory.landing.timeS;
  const h = rad(source.headingDeg);
  const velocity: Vec3 = [Math.cos(h) * vx, Math.sin(h) * vx, landingVy];
  let impactDeg = discharge.trajectory.landing.angleDeg;
  if (receiver !== null) {
    const [rh, rs] = [rad(receiver.analysis.record.headingDeg), rad(receiver.slopeDeg)];
    const normal: Vec3 = [-Math.cos(rh) * Math.sin(rs), -Math.sin(rh) * Math.sin(rs), Math.cos(rs)];
    const length = Math.hypot(velocity[0], velocity[1], velocity[2]);
    impactDeg =
      (Math.asin(Math.min(1, Math.abs(velocity[0] * normal[0] + velocity[1] * normal[1] + velocity[2] * normal[2]) / length)) * 180) /
      Math.PI;
  }
  const findings: Finding[] = [];
  if (dropMm > chute.maxDropMm)
    findings.push({
      code: 'CHT_DROP_HEIGHT',
      severity: 'warning',
      message: `${chute.mark}: the drop ${Math.round(dropMm)} mm is above the maximum ${chute.maxDropMm} mm (breakage, dust, wear)`,
      objectIds: [chute.id, chute.fromConveyor],
    });
  if (impactDeg > chute.maxImpactDeg)
    findings.push({
      code: 'CHT_IMPACT_ANGLE',
      severity: 'warning',
      message: `${chute.mark}: the stream meets the receiver at ${+impactDeg.toFixed(1)} degrees to its surface, above ${chute.maxImpactDeg} degrees (wear plate, impact bed or a spoon liner)`,
      objectIds: [chute.id],
    });
  if (offset > chute.widthMm)
    findings.push({
      code: 'CHT_TARGET_OFFSET',
      severity: 'warning',
      message: `${chute.mark}: the free stream lands ${Math.round(offset)} mm from the target, more than the chute width ${chute.widthMm} mm: the spoon has to redirect it`,
      objectIds: [chute.id],
    });
  const stream = [...discharge.points, target];
  return { chute, from, target, receiver, discharge, dropMm, impactDeg, offsetMm: offset, stream, findings };
}
