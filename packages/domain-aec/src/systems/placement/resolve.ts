/** Resolution of a placement reference to a world plan point (document units) and, for a port, its plan direction. */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { fromMm } from '@core/model/units';
import { getBuilding } from '../../building/model';
import { equipmentPorts } from '../../plant/equipment/geometry/ports';
import { resolveServicePort } from '../ports/model';
import { getPlacement, type PlacementConstraint, type PlacementReference } from './model';

export interface ResolvedReference {
  readonly point: Vec2;
  /** Unit plan direction away from the equipment (ports only). */
  readonly direction?: Vec2;
}

const unit = (x: number, y: number): Vec2 | undefined => {
  const length = Math.hypot(x, y);
  return length > 1e-9 ? [x / length, y / length] : undefined;
};

/** The point (and port direction) `reference` names in `doc`, or null when it no longer resolves. */
export function resolveReference(doc: CadDocument, reference: PlacementReference): ResolvedReference | null {
  const building = getBuilding(doc);
  if (reference.kind === 'grid') {
    const answer = execute(doc, 'grid_point', {
      grid: reference.grid,
      radiusMm: reference.radiusMm,
      ...(reference.angleDeg === undefined ? {} : { angleDeg: reference.angleDeg }),
      ...(reference.angleLabel === undefined ? {} : { angleLabel: reference.angleLabel }),
    });
    const point = answer.rejected === true ? undefined : (answer.data as { point?: number[] } | undefined)?.point;
    return point === undefined ? null : { point: [fromMm(doc, point[0] as number), fromMm(doc, point[1] as number)] };
  }
  if (reference.kind === 'member') {
    const member = Object.hasOwn(building.elements, reference.memberId) ? building.elements[reference.memberId] : undefined;
    if (member?.category !== 'member') return null;
    const [a, b] = [member.start, member.end];
    return reference.at === 'start'
      ? { point: [a[0], a[1]] }
      : reference.at === 'end'
        ? { point: [b[0], b[1]] }
        : { point: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
  }
  const element = Object.hasOwn(building.elements, reference.equipmentId) ? building.elements[reference.equipmentId] : undefined;
  if (element?.category !== 'equipment') return null;
  if (reference.kind === 'equipment') return { point: [element.location[0], element.location[1]] };
  const service = resolveServicePort(doc, `${element.mark}:${reference.mark}`);
  const nozzle = service === null ? equipmentPorts(doc, element).find((port) => port.mark === reference.mark) : undefined;
  const found = service ?? nozzle;
  if (found === undefined || found === null) return null;
  const direction = unit(found.direction[0], found.direction[1]);
  return { point: [found.position[0], found.position[1]], ...(direction === undefined ? {} : { direction }) };
}

/** The plan location the constraint puts its equipment at, or null when the reference is gone. */
export function targetOf(doc: CadDocument, constraint: PlacementConstraint): Vec2 | null {
  const reference = resolveReference(doc, constraint.reference);
  if (reference === null) return null;
  const along = fromMm(doc, constraint.alongPortMm);
  const [dx, dy] = [fromMm(doc, constraint.offsetMm[0]), fromMm(doc, constraint.offsetMm[1])];
  const [ux, uy] = reference.direction ?? [0, 0];
  return [reference.point[0] + ux * along + dx, reference.point[1] + uy * along + dy];
}

/** Ids of the equipment whose position the constraint of `equipmentId` reads, directly or through other constraints (cycle check). */
export function dependsOn(doc: CadDocument, equipmentId: string, seen = new Set<string>()): Set<string> {
  if (seen.has(equipmentId)) return seen;
  seen.add(equipmentId);
  const slice = getPlacement(doc);
  const constraint = Object.hasOwn(slice.constraints, equipmentId) ? slice.constraints[equipmentId] : undefined;
  if (constraint?.reference.kind === 'equipment' || constraint?.reference.kind === 'port')
    dependsOn(doc, constraint.reference.equipmentId, seen);
  return seen;
}
