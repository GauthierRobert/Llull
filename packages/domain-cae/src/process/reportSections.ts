/** Sections of `process_report`: the stored phases with their probe readings, the beam curvature fit and the overhang checks of the built parts. */

import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { AnalysisCase, FeMeshArtifact, FeResultsArtifact, ResultsSummary } from '@core/model/analysis';
import type { AmBuildSettings } from '@core/model/am';
import type { CadDocument } from '@core/model/types';
import { is3D } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { rotatedEntityBounds } from '@core/geometry/rotatedBounds';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { cross3, dot3, normalize3 } from '@lib/vec3';
import { isRecord } from '@lib/isRecord';
import { evaluateProbes, type ProbeReading } from '../results/probes';
import { fitCurvature } from './curvature';
import { buildPartsOf } from './layers';

export interface CurvatureRequest {
  readonly probeIds: readonly string[];
  readonly axis: 'x' | 'y' | 'z';
}

/** Footprint containment slack, document units (a part flush with the plate edge). */
const FOOTPRINT_SLACK = 1e-9;

const AXIS = { x: 0, y: 1, z: 2 } as const;
/** Probe quantities a curvature fit reads: one Cartesian displacement component (u_mag is not signed, u_radial is not along a fixed axis). */
const DISPLACEMENTS: readonly string[] = ['u_x', 'u_y', 'u_z'];

/** Problem with a curvature request against the case probes, or null: at least three distinct probes of one displacement component, distinct positions along the axis. */
export function curvatureProblem(analysis: AnalysisCase, request: CurvatureRequest): string | null {
  const ids = [...new Set(request.probeIds)];
  if (ids.length < 3) return 'curvature.probeIds needs at least three distinct probes';
  const unknown = ids.filter((id) => !Object.hasOwn(analysis.probes, id));
  if (unknown.length > 0) return `no probe ${unknown.map((id) => `'${id}'`).join(', ')} in the case`;
  const quantities = new Set(ids.map((id) => analysis.probes[id]?.quantity));
  const [quantity] = [...quantities];
  if (quantities.size !== 1 || quantity === undefined || !DISPLACEMENTS.includes(quantity))
    return 'curvature probes must all read the same displacement component (u_x, u_y or u_z)';
  const positions = new Set(ids.map((id) => analysis.probes[id]?.point[AXIS[request.axis]]));
  return positions.size < 3 ? `the probes need three distinct positions along ${request.axis}` : null;
}

export interface PhaseRow {
  readonly name: string;
  readonly step: number | null;
  readonly maxDisplacement: { readonly value: number; readonly at: readonly number[] } | null;
  readonly maxVonMises: { readonly value: number; readonly at: readonly number[]; readonly entityId: string } | null;
  readonly probes: readonly {
    readonly probeId: string;
    readonly name: string;
    readonly quantity: string;
    readonly unit: string;
    readonly value: number | null;
  }[];
}

/** One row per stored phase (end of build, then each release step): extremes of the summary and the reading of every probe. */
export function phaseRows(
  sets: readonly { readonly name: string; readonly step: { readonly step: number } }[],
  readings: readonly ProbeReading[],
  summary: ResultsSummary,
): PhaseRow[] {
  return summary.loadCases.map((load) => ({
    name: load.name,
    step: sets.find((set) => set.name === load.name)?.step.step ?? null,
    maxDisplacement: { value: load.maxDisplacement.value, at: load.maxDisplacement.at },
    maxVonMises: { value: load.maxVonMises.value, at: load.maxVonMises.at, entityId: load.maxVonMises.entityId },
    probes: readings.map((reading) => ({
      probeId: reading.probeId,
      name: reading.name,
      quantity: reading.quantity,
      unit: reading.unit,
      value: reading.values.find((value) => value.loadCase === load.name)?.value ?? null,
    })),
  }));
}

/**
 * Quadratic fit u(s) of the requested probes in each phase.
 * @invariant a phase where a probe has no value has curvature null; s is the probe position along the axis in analysis length units
 */
export function curvatureRows(
  analysis: AnalysisCase,
  readings: readonly ProbeReading[],
  request: CurvatureRequest,
  lengthToAnalysis: number,
  phases: readonly PhaseRow[],
): Record<string, unknown>[] {
  const ids = [...new Set(request.probeIds)];
  return phases.map((phase) => {
    const points = ids.map((id) => ({
      s: (analysis.probes[id]?.point[AXIS[request.axis]] ?? Number.NaN) * lengthToAnalysis,
      u: readings.find((reading) => reading.probeId === id)?.values.find((value) => value.loadCase === phase.name)?.value ?? Number.NaN,
    }));
    const fit = fitCurvature(points);
    return { phase: phase.name, ...(fit === null ? { curvature: null, points: points.length } : { ...fit }) };
  });
}

export interface OverhangOptions {
  readonly threshold?: { readonly downskinDeg: number; readonly source: string } | undefined;
  readonly bandsDeg?: readonly number[] | undefined;
}

const cornersOf = (doc: CadDocument, id: string): Vec3[] | null => {
  const entity = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
  if (entity === undefined || !is3D(entity)) return null;
  const { min, max } = rotatedEntityBounds(entity);
  return [min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z): Vec3 => [x, y, z])));
};

/** Two unit vectors orthogonal to the unit `b` and to each other. */
function planeBasis(b: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(b[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize3(cross3(b, helper));
  return [u, cross3(b, u)];
}

/**
 * Top of the build plate along the build direction for `partId`, or null when it cannot be stated: the largest dot(corner, b) over the corners of the plate's oriented
 * bounds (exact for a box plate, an upper bound otherwise); the plate footprint is approximated by its axis-aligned bounds, only when the part's bounds projected orthogonally to b lie inside the plate's (the plate must cover the footprint).
 * @invariant null when the plate or the part is missing / not a 3D solid, or the footprint of the part leaves the plate
 */
function plateTop(doc: CadDocument, am: AmBuildSettings, partId: string): number | null {
  const plate = cornersOf(doc, am.plateEntityId);
  const part = cornersOf(doc, partId);
  if (plate === null || part === null) return null;
  const b = normalize3(am.buildDirection);
  const [u, v] = planeBasis(b);
  const span = (corners: readonly Vec3[], axis: Vec3): [number, number] => {
    const values = corners.map((corner) => dot3(corner, axis));
    return [minOf(values), maxOf(values)];
  };
  const slack = FOOTPRINT_SLACK;
  const inside = [u, v].every((axis) => {
    const [partMin, partMax] = span(part, axis);
    const [plateMin, plateMax] = span(plate, axis);
    return partMin >= plateMin - slack && partMax <= plateMax + slack;
  });
  return inside ? maxOf(plate.map((corner) => dot3(corner, b))) : null;
}

/** `check_am_overhang` of every built part along the case build direction, composed through `execute` (a refusal is listed with its code, never thrown). */
export function overhangRows(
  doc: CadDocument,
  analysis: AnalysisCase,
  am: AmBuildSettings,
  options: OverhangOptions,
  ctx: ExecutionContext | undefined,
): Record<string, unknown>[] {
  return buildPartsOf(analysis, am).map((id) => {
    const plate = plateTop(doc, am, id);
    const result: CommandResult = execute(
      doc,
      'check_am_overhang',
      {
        id,
        buildDirection: am.buildDirection,
        ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
        ...(options.bandsDeg === undefined ? {} : { bandsDeg: options.bandsDeg }),
        ...(plate === null ? {} : { plate: { height: plate } }),
      },
      ctx,
    );
    const data: unknown = result.data;
    if (result.rejected === true || !isRecord(data))
      return { id, status: 'refused', code: result.error?.code ?? 'PRC_OVERHANG_INPUT_INVALID', message: result.summary };
    return {
      id,
      status: data['status'],
      method: data['method'],
      totalArea: data['totalArea'],
      downskinArea: data['downskinArea'],
      bands: data['bands'],
      onPlate: data['onPlate'],
      belowThreshold: data['belowThreshold'],
      findings: data['findings'],
    };
  });
}

/** Readings of a solved case (empty when no result set matches). */
export const readingsOf = (
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  lengthToAnalysis: number,
): ProbeReading[] => evaluateProbes(analysis, mesh, results, lengthToAnalysis);
