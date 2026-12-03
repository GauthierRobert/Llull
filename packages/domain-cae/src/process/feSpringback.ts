/** Pure parts of fe_springback_report (PHY-16 M3): the fibre nodes of a mesh, their deformed positions at one stored result set, the closed-form comparison. */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { nodeCoordinates, type ResultStep } from '../results/fields';
import { fitArc, type ArcFit } from './arcFit';
import type { BendMaterial } from './bendMaterial';
import { effectiveProperties, effectiveTangent, elasticLimitRadius, formedRadius, gardinerRatio, loadingParameter } from './springback';

/** Fewest nodes of a fibre that fit a circle with a meaningful residual. */
export const MIN_FIBRE_NODES = 5;

/** Largest relative root-mean-square residual (to the radius) of a fibre still called a circular arc. */
export const ARC_RESIDUAL_LIMIT = 0.01;

export interface Fibre {
  /** Node ids ordered by their position along the segment (from first to last). */
  readonly nodes: readonly number[];
}

/**
 * The nodes of `mesh` within `tolerance` of the segment `from`-`to` (all in the mesh length unit), ordered along it.
 * @invariant deterministic: ties on the segment parameter break on the node id
 */
export function fibreNodes(mesh: FeMeshArtifact, from: Vec3, to: Vec3, tolerance: number): Fibre {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const found: { node: number; t: number }[] = [];
  for (const [node, position] of nodeCoordinates(mesh)) {
    const v: Vec3 = [position[0] - from[0], position[1] - from[1], position[2] - from[2]];
    const t = (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / length2;
    if (t < 0 || t > 1) {
      const end = t < 0 ? 0 : 1;
      const gap = Math.hypot(
        position[0] - (from[0] + end * d[0]),
        position[1] - (from[1] + end * d[1]),
        position[2] - (from[2] + end * d[2]),
      );
      if (gap > tolerance) continue;
    } else if (Math.hypot(v[0] - t * d[0], v[1] - t * d[1], v[2] - t * d[2]) > tolerance) continue;
    found.push({ node, t });
  }
  found.sort((a, b) => a.t - b.t || a.node - b.node);
  return { nodes: found.map((entry) => entry.node) };
}

/** Entity ids of the parts that own at least one fibre node (the formed parts). */
export function fibreParts(mesh: FeMeshArtifact, fibre: Fibre): Set<string> {
  const on = new Set(fibre.nodes);
  const parts = new Set<string>();
  for (const block of mesh.blocks)
    if (block.elements.some((element) => element.slice(1).some((node) => on.has(node)))) parts.add(block.entityId);
  return parts;
}

/**
 * The fibre nodes at their deformed positions (mesh position + the DISP of `step`), fitted by a circle.
 * @failure a node without DISP in the stored increment -> `missing` lists it; non-finite -> `fit` null; collinear -> `fit` 'straight'
 */
export function fitDeformed(
  mesh: FeMeshArtifact,
  fibre: Fibre,
  step: ResultStep,
  normal: Vec3,
): { readonly fit: ArcFit | 'straight' | null; readonly missing: readonly number[] } {
  const coordinates = nodeCoordinates(mesh);
  const points: Vec3[] = [];
  const missing: number[] = [];
  for (const node of fibre.nodes) {
    const at = coordinates.get(node);
    const [ux, uy, uz] = step.fields['DISP']?.values[String(node)] ?? [];
    if (at === undefined || ux === undefined || uy === undefined || uz === undefined) missing.push(node);
    else points.push([at[0] + ux, at[1] + uy, at[2] + uz]);
  }
  return { fit: missing.length > 0 ? null : fitArc(points, normal), missing };
}

export interface ClosedFormRow {
  readonly stressState: BendMaterial['stressState'];
  readonly effectiveE: number;
  readonly effectiveYield: number;
  /** E_t' (MPa) in the stress state of the bend; 0 for the elastic-perfectly plastic closed form. */
  readonly effectiveTangent: number;
  readonly u: number;
  readonly regime: 'plastic' | 'elastic';
  readonly elasticLimitRadius: number;
  readonly closedFormRatio: number | null;
  readonly releasedRadius: number | null;
  readonly releasedAngleDeg: number | null;
}

/**
 * The closed form of springback.ts for a bend whose fibre curvature radius `radius` (mm) and angle `angleDeg` were formed (the fitted values): R_i := radius,
 * R_f = formedRadius(R_i, T, E', Y', E_t'), R_i / R_f = (1 - E_t'/E')(4u^3 - 3u + 1), and the angle from the unchanged fibre length, theta_f R_f = theta_i R_i.
 * @invariant elastic (u >= 1/2) gives null released values
 */
export function closedFormFor(radius: number, angleDeg: number, thickness: number, material: BendMaterial): ClosedFormRow {
  const nu = material.nu === null ? null : material.nu.value;
  const { E, Y } = effectiveProperties(material.E.value, material.Y.value, nu, material.stressState);
  const Et = material.tangent === null ? 0 : effectiveTangent(material.E.value, material.tangent.value, nu, material.stressState);
  const u = loadingParameter(radius, thickness, E, Y);
  const released = formedRadius(radius, thickness, E, Y, Et);
  const elastic = !Number.isFinite(released);
  return {
    stressState: material.stressState,
    effectiveE: E,
    effectiveYield: Y,
    effectiveTangent: Et,
    u,
    regime: elastic ? 'elastic' : 'plastic',
    elasticLimitRadius: elasticLimitRadius(E, thickness, Y),
    closedFormRatio: elastic ? null : gardinerRatio(u, Et / E),
    releasedRadius: elastic ? null : released,
    releasedAngleDeg: elastic ? null : (angleDeg * radius) / released,
  };
}
