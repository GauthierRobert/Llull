/** Target keys of an analysis case: the names shared by the mesh request, the mesh artifact sets and the deck writers. */

import type { AnalysisCase } from '@core/model/analysis';
import type { FeaTarget } from '@core/model/feaTarget';
import type { Vec3 } from '@core/model/vectors';

/** One resolvable thing in a case. `entityId` null = a probe point, searched in every part. */
export interface KeyedTarget {
  readonly key: string;
  readonly entityId: string | null;
  readonly facesNear?: readonly Vec3[];
  readonly edgesNear?: readonly Vec3[];
  readonly pointsNear?: readonly Vec3[];
  readonly intersectPlane?: { readonly point: Vec3; readonly normal: Vec3 };
  /** A per-length beam line load: the target is every node of its entity's line, whatever its points say. */
  readonly wholeLine?: true;
}

/** The recorded face names only move the points: the mesher sees the points. */
const keyed = (key: string, { faceNames: _names, ...target }: FeaTarget): KeyedTarget => ({ key, ...target });

/** Mesh target key of the slave (S) / master (M) faces of a structural contact pair. */
export const pairTargetKey = (pairId: string, side: 'S' | 'M'): string => `CP_${pairId}_${side}`;

type ThermalCase = AnalysisCase['thermal'];

/** Boundary condition, cavity face and thermal contact targets, in that order. */
function pushThermalSurfaceTargets(out: KeyedTarget[], thermal: ThermalCase): void {
  for (const id of thermal?.bcOrder ?? []) {
    const bc = thermal?.bcs[id]?.bc;
    if (bc !== undefined && 'target' in bc) out.push(keyed(`B_${id}`, bc.target));
  }
  for (const cavity of Object.values(thermal?.cavities ?? {}))
    cavity.faces.forEach((face, index) => out.push(keyed(`V_${cavity.id}_${index}`, face.target)));
  for (const contact of Object.values(thermal?.contacts ?? {})) {
    out.push(keyed(`K_${contact.id}_M`, contact.master));
    out.push(keyed(`K_${contact.id}_S`, contact.slave));
  }
}

/** Displacement- and rotation-controlled step targets, then curve probe targets. */
function pushNonlinearTargets(out: KeyedTarget[], analysisCase: AnalysisCase): void {
  for (const id of analysisCase.nonlinear?.stepOrder ?? []) {
    const control = analysisCase.nonlinear?.steps[id]?.control;
    if (control?.kind === 'displacement' || control?.kind === 'rotation') out.push(keyed(`S_${id}`, control.target));
  }
  for (const id of analysisCase.nonlinear?.probeOrder ?? []) {
    const probe = analysisCase.nonlinear?.probes[id];
    if (probe !== undefined) out.push({ key: `N_${id}`, entityId: null, pointsNear: [probe.displacement.point] });
  }
}

/**
 * Every target of `analysisCase` with its key: `C_<constraintId>`, `L_<loadId>`, `B_<thermalBcId>`, `V_<cavityId>_<faceIndex>`, `K_<contactId>_M|S` (master / slave of a thermal contact), `CP_<pairId>_S|M` (slave / master of a structural contact pair), `R_<refinementIndex>`,
 * `P_<probeId>`, `S_<stepId>` (displacement- or rotation-controlled nonlinear step), `N_<curveProbeId>` (nearest node of a curve probe), `T_<limitId>`. Loads without a target (gravity), heat generation and entity-scoped limits have no key.
 * @invariant order: constraints, loads, thermal BCs, cavity faces, thermal contact faces, contact pair faces, refinements, probes, nonlinear steps, curve probes, limits (each in creation order)
 */
export function keyedTargets(analysisCase: AnalysisCase): KeyedTarget[] {
  const out: KeyedTarget[] = [];
  for (const id of analysisCase.constraintOrder) {
    const constraint = analysisCase.constraints[id];
    if (constraint !== undefined) out.push(keyed(`C_${id}`, constraint.target));
  }
  for (const id of analysisCase.loadOrder) {
    const load = analysisCase.loads[id];
    if (load?.target !== undefined)
      out.push({ ...keyed(`L_${id}`, load.target), ...(load.distribution === 'per_length' ? { wholeLine: true as const } : {}) });
  }
  const thermal = analysisCase.thermal ?? analysisCase.thermomech?.thermal;
  pushThermalSurfaceTargets(out, thermal);
  for (const id of analysisCase.contact?.pairOrder ?? []) {
    const pair = analysisCase.contact?.pairs[id];
    if (pair === undefined) continue;
    out.push(keyed(pairTargetKey(id, 'S'), pair.slave));
    out.push(keyed(pairTargetKey(id, 'M'), pair.master));
  }
  analysisCase.mesh.refinements.forEach((refinement, index) => out.push(keyed(`R_${index}`, refinement.target)));
  for (const [id, probe] of Object.entries(analysisCase.probes)) out.push({ key: `P_${id}`, entityId: null, pointsNear: [probe.point] });
  pushNonlinearTargets(out, analysisCase);
  for (const id of thermal?.limitOrder ?? []) {
    const scope = thermal?.limits[id]?.scope;
    if (scope !== undefined && 'target' in scope) out.push(keyed(`T_${id}`, scope.target));
  }
  return out;
}
