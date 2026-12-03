/** PHY-16 M3: the `*BOUNDARY` rows of a rotation-controlled nonlinear step: every node of the target gets the displacement of a rigid rotation about a line. */

import type { AnalysisCase, SolutionControl } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { hypotOf } from '@lib/hypotOf';
import type { DeckContext } from '../decks/context';
import { row } from '../decks/format';
import { nodeCoordinates } from '../results/fields';

type RotationControl = Extract<SolutionControl, { readonly kind: 'rotation' }>;

/**
 * Rodrigues rotation of the point `x` by `angleRad` about the line through `centre` with the UNIT direction `axis`:
 * u = R (x - c) + c - x, all in the unit of the arguments.
 * @invariant exact for the identity (angle 0 gives [0, 0, 0] up to -0); the component of u along the axis is 0 for every point
 */
export function rotationDisplacement(x: Vec3, centre: Vec3, axis: Vec3, angleRad: number): Vec3 {
  const v: Vec3 = [x[0] - centre[0], x[1] - centre[1], x[2] - centre[2]];
  const [c, s] = [Math.cos(angleRad), Math.sin(angleRad)];
  const along = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
  const cross: Vec3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
  const k = (1 - c) * along;
  return [
    (c - 1) * v[0] + s * cross[0] + k * axis[0],
    (c - 1) * v[1] + s * cross[1] + k * axis[1],
    (c - 1) * v[2] + s * cross[2] + k * axis[2],
  ];
}

/** True when the part is a plane-stress / plane-strain one (nodes in z = 0, no z degree of freedom to prescribe). */
export const isPlanarPart = (analysis: AnalysisCase, entityId: string): boolean => {
  const kind = analysis.parts[entityId]?.kind;
  return kind === 'plane_stress' || kind === 'plane_strain';
};

/**
 * One `node, dof, dof, value` row per node of the step target and per component: all three for a solid target (the component along the axis is
 * written as 0, so the boundary conditions do not depend on the axis value), dof 1 and 2 only for a plane target (its axis is z, `axisAlongZ`). Node coordinates are the
 * mesh ones (analysis length unit); the axis point is converted from document units with `lengthToAnalysis`.
 * @invariant ascending node ids, dof 1..3; an unresolved node id or an axis of zero length gives no row
 */
export function rotationBoundaryLines(ctx: DeckContext, stepId: string, control: RotationControl): string[] {
  const length = hypotOf(control.axis);
  if (!(length > 0)) return [];
  const axis: Vec3 = [control.axis[0] / length, control.axis[1] / length, control.axis[2] / length];
  const centre: Vec3 = [
    control.axisPoint[0] * ctx.lengthToAnalysis,
    control.axisPoint[1] * ctx.lengthToAnalysis,
    control.axisPoint[2] * ctx.lengthToAnalysis,
  ];
  const coordinates = nodeCoordinates(ctx.mesh);
  const angle = (control.angleDeg * Math.PI) / 180;
  const planar = isPlanarPart(ctx.analysis, control.target.entityId);
  const lines: string[] = [];
  for (const node of [...(ctx.mesh.nodeSets[`S_${stepId}`] ?? [])].sort((a, b) => a - b)) {
    const at = coordinates.get(node);
    if (at === undefined) continue;
    const u = rotationDisplacement(at, centre, axis, angle);
    u.forEach((value, component) => {
      if (!planar || component < 2) lines.push(row(node, component + 1, component + 1, value));
    });
  }
  return lines;
}
