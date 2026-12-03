/**
 * The known loads inside beam elements (05 §13.x), read from the deck's own load accumulation (`caseLoads`): nodal forces and moments by node (a B32 MID node is inside an
 * element, so the section force jumps there), the uniform gravity / linear inertial field (every element carries rho A g) and the nodes a support holds (an unknown reaction).
 * `sectionForces.ts` corrects the element end values by statics with them.
 */

import type { Vec3 } from '@core/model/vectors';
import { caseLoads } from '../decks/mechanical';
import type { DeckContext } from '../decks/context';
import { densityToAnalysis } from '../decks/units';
import { beamNodeLengths } from './lineLoad';

export interface BeamLoadModel {
  /** Nodal force and moment (analysis units, global axes) by node id. */
  readonly nodal: ReadonlyMap<number, { readonly force: Vec3; readonly moment: Vec3 }>;
  /** Per-length line loads (force per unit length, analysis units, global axes) by beam part: a distributed load on every element of the part, NOT a nodal one. */
  readonly line: ReadonlyMap<string, Vec3>;
  /** Uniform acceleration field of the case (gravity plus the linear part of an inertial load), analysis units. */
  readonly gravity: Vec3;
  /** Case-wide reason the statics correction is not available (rotation terms of an inertial load), else null. */
  readonly unreliable: string | null;
  /** Nodes held by a support (fixed / pinned / displacement / symmetry): a reaction acts there that is not a known load. */
  readonly held: ReadonlySet<number>;
}

/**
 * @failure the deck's refusal for the case (a load target without nodes, two inertial loads) -> `{ code, message }`
 */
export function beamLoadModel(ctx: DeckContext, loadCase: string): BeamLoadModel | { readonly code: string; readonly message: string } {
  const acc = caseLoads(ctx, loadCase);
  if ('code' in acc) return { code: acc.code, message: acc.message };
  const nodal = new Map<number, { force: [number, number, number]; moment: [number, number, number] }>();
  for (const [node, dof, value] of acc.forces.values()) {
    const entry = nodal.get(node) ?? { force: [0, 0, 0], moment: [0, 0, 0] };
    const target = dof <= 3 ? entry.force : entry.moment;
    target[(dof - 1) % 3] = (target[(dof - 1) % 3] as number) + value;
    nodal.set(node, entry);
  }
  // the deck lumps a per-length load on the nodes (L/6, 4L/6, L/6); the physical load is distributed, so it leaves the nodal loads and acts as a body force of its part
  // the raw vector assumes the static step writes loads with factor 1 (mechanicalStepLines without options); a step written with options must use options.scale(load) here too
  const line = new Map<string, Vec3>();
  for (const id of ctx.analysis.loadOrder) {
    const load = ctx.analysis.loads[id];
    const entityId = load?.target?.entityId;
    if (
      load === undefined ||
      load.loadCase !== loadCase ||
      load.kind !== 'force' ||
      load.distribution !== 'per_length' ||
      load.vector === undefined ||
      entityId === undefined
    )
      continue;
    const lengths = beamNodeLengths(ctx.mesh, entityId);
    if (lengths === null) continue;
    const previous = line.get(entityId) ?? [0, 0, 0];
    line.set(entityId, [previous[0] + load.vector[0], previous[1] + load.vector[1], previous[2] + load.vector[2]]);
    for (const [node, length] of lengths) {
      const entry = nodal.get(node);
      if (entry === undefined) continue;
      for (let axis = 0; axis < 3; axis++) entry.force[axis] = (entry.force[axis] as number) - (load.vector[axis] as number) * length;
    }
  }
  const held = new Set<number>();
  for (const id of ctx.analysis.constraintOrder)
    for (const node of Object.hasOwn(ctx.mesh.nodeSets, `C_${id}`) ? (ctx.mesh.nodeSets[`C_${id}`] ?? []) : []) held.add(node);
  return {
    nodal,
    line,
    gravity: [acc.gravity[0] as number, acc.gravity[1] as number, acc.gravity[2] as number],
    unreliable:
      acc.centrifugal.length > 0 || acc.angular.length > 0
        ? 'the load case has centrifugal / angular-acceleration terms of an inertial load, whose body force varies along the element: end values are the element means'
        : null,
    held,
  };
}

/** Body force per unit length (analysis units, global axes) of a beam part: density x section area x the acceleration field; null without a material. */
export function bodyForcePerLength(ctx: DeckContext, entityId: string, area: number, gravity: Vec3): Vec3 | null {
  const material = ctx.materialOf(entityId);
  if (material === null) return null;
  const mass = densityToAnalysis(material.density, ctx.doc.units, ctx.unitSystem) * area;
  return [mass * gravity[0], mass * gravity[1], mass * gravity[2]];
}
