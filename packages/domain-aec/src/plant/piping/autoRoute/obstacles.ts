/**
 * Obstacle boxes of an auto-route problem (02 RTE §5.12, V2): everything the new pipe must stay clear of, inflated by its own radius
 * (pipe OD / 2 + insulation + clearance) and rounded outward to whole µm.
 *
 * - clash bodies: what every registered clash source reports (`industrial/clash/clashSources`, the geometry `check_clashes` and
 *   `RTE_VALVE_OPERATOR_CLASH` use): for pipe runs the pipe pieces and elbows with their insulation, valves and their operators, flanges at
 *   their outside diameter, tees, olets and reducers. A tilted body is cut along its axis into boxes of a few diameters so its axis-aligned
 *   boxes do not swallow the space beside a slope. A run without bodies (it does not derive) is blocked by its legs, inflated by both radii;
 * - every other 3D entity (equipment, supports, steel, solids): its world bounding box. Derived run parts are not taken as entities;
 * - `keepOut` entity ids (any entity, derived parts included) and `keepOutBoxes`.
 * @invariant one geometry path: nothing here re-derives a run or measures a pipe; document order and body order make the list deterministic
 */

import { classInsulationMm } from '../insulation';
import { is3D, type CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { PipingModel } from '@aec/plant/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { OrientedBox } from '../../../industrial/clash/clashBoxes';
import { externalBodies, type ExternalBody } from '../../../industrial/clash/clashSources';
import { runPoints } from '../model';
import { pipeOutsideDiameter } from '../specLookup';
import type { ObstacleBox } from './lattice';
import { map3 } from '@lib/vec3';
import { maxOf } from '@lib/arrayExtrema';
import { appendAll } from '@lib/appendAll';

/** Keep-out inputs of a route request. */
export interface KeepOuts {
  readonly keepOut?: readonly string[] | undefined;
  readonly keepOutBoxes?: readonly { readonly min: Vec3; readonly max: Vec3 }[] | undefined;
}

export interface Obstacles {
  readonly obstacles: ObstacleBox[];
  readonly keepOutIds: ReadonlySet<string>;
}

export interface ObstacleRefusal {
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
}

/** A tilted body is cut into boxes whose length is at most this many section half-widths (at most `MAX_CUTS` cuts). */
const CUT_LENGTH_IN_SECTIONS = 4;
const MAX_CUTS = 32;
const AXIS_EPS = 1e-9;

type Corners = { min: Vec3; max: Vec3 };

const inflate = (id: string, min: Vec3, max: Vec3, extra: number): ObstacleBox => ({
  id,
  min: [Math.floor((min[0] - extra) * 1000), Math.floor((min[1] - extra) * 1000), Math.floor((min[2] - extra) * 1000)],
  max: [Math.ceil((max[0] + extra) * 1000), Math.ceil((max[1] + extra) * 1000), Math.ceil((max[2] + extra) * 1000)],
});

/** World AABB of an oriented box. */
function aabb(box: OrientedBox): Corners {
  const reach = [0, 1, 2].map((dim) => box.axes.reduce((sum, axis, k) => sum + Math.abs(axis[dim] as number) * (box.half[k] as number), 0));
  return { min: map3(box.center, (v, dim) => v - (reach[dim] as number)), max: map3(box.center, (v, dim) => v + (reach[dim] as number)) };
}

const axisAligned = (box: OrientedBox): boolean => box.axes.every((axis) => axis.some((v) => Math.abs(Math.abs(v) - 1) < AXIS_EPS));

/** The oriented box as one or several axis-aligned boxes covering it: a tilted body is cut along its longest axis (the one with the largest half size). */
export function aabbs(box: OrientedBox): Corners[] {
  const long = box.half[0] >= box.half[1] && box.half[0] >= box.half[2] ? 0 : box.half[1] >= box.half[2] ? 1 : 2;
  const length = 2 * (box.half[long] as number);
  const section = maxOf(box.half.filter((_, k) => k !== long));
  const wanted = Math.ceil(length / (CUT_LENGTH_IN_SECTIONS * section || 1));
  const cuts = axisAligned(box) ? 1 : Math.min(MAX_CUTS, Math.max(1, wanted));
  if (cuts === 1) return [aabb(box)];
  const axis = box.axes[long] as Vec3;
  return Array.from({ length: cuts }, (_, cut) => {
    const offset = -length / 2 + ((cut + 0.5) * length) / cuts;
    const center = map3(box.center, (v, dim) => v + (axis[dim] as number) * offset);
    const half = map3(box.half, (v, k) => (k === long ? length / (2 * cuts) : v));
    return aabb({ ...box, center, half });
  });
}

const contains = (outer: ObstacleBox, inner: ObstacleBox): boolean =>
  inner.min.every((v, dim) => v >= (outer.min[dim] as number)) && inner.max.every((v, dim) => v <= (outer.max[dim] as number));

/** Boxes of one group's bodies; a box inside another box of the same part is dropped (a solid inside its insulation envelope). */
function bodyBoxes(bodies: readonly ExternalBody[], radius: number): ObstacleBox[] {
  const byPart = new Map<string, ObstacleBox[]>();
  for (const body of bodies) {
    const key = body.accessoryOf === undefined ? body.id : `${body.accessoryOf}/${body.id}`;
    const list = byPart.get(key) ?? [];
    byPart.set(key, list);
    const tag = body.kind === 'envelope' ? '~ins' : '';
    aabbs(body.box).forEach(({ min, max }, cut) => list.push(inflate(`${body.id}${tag}${cut > 0 ? `.${cut}` : ''}`, min, max, radius)));
  }
  const kept = (boxes: readonly ObstacleBox[]): ObstacleBox[] =>
    boxes.filter((box, index) => !boxes.some((other, k) => k !== index && contains(other, box) && (!contains(box, other) || k < index)));
  return [...byPart.values()].flatMap(kept);
}

/**
 * @failure an unknown `keepOut` id -> ObstacleRefusal RTE_UNKNOWN_KEEPOUT
 */
export function collectObstacles(doc: CadDocument, piping: PipingModel, radius: number, request: KeepOuts): Obstacles | ObstacleRefusal {
  const keepOut = new Set(request.keepOut ?? []);
  const unknown = [...keepOut].filter((id) => doc.entities[id] === undefined);
  if (unknown.length > 0)
    return { code: 'RTE_UNKNOWN_KEEPOUT', message: `no entity ${unknown.join(', ')}`, ids: unknown, paths: ['keepOut'] };
  const groups = new Map<string, ExternalBody[]>();
  for (const body of externalBodies(doc)) groups.set(body.group, [...(groups.get(body.group) ?? []), body]);
  const runIds = new Set(piping.runOrder);
  const derived = new Set(Object.values(piping.entityIds).flat());
  const obstacles: ObstacleBox[] = [];
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity === undefined || runIds.has(id) || (derived.has(id) && !keepOut.has(id)) || !is3D(entity)) continue;
    const { min, max } = entityBoundsInDoc(doc, entity);
    if ([...min, ...max].every(Number.isFinite)) obstacles.push(inflate(id, min, max, radius));
  }
  for (const bodies of groups.values()) appendAll(obstacles, bodyBoxes(bodies, radius));
  for (const runId of piping.runOrder) {
    const run = piping.runs[runId];
    const other = run === undefined ? undefined : piping.lines[run.lineId];
    if (run === undefined || other === undefined || groups.has(runId)) continue;
    const otherRadius =
      ((run.spec === undefined
        ? pipeOutsideDiameter(doc, other.spec, other.dn, other.specRevision)
        : pipeOutsideDiameter(doc, run.spec, other.dn, run.specRevision)) ?? 0) /
        2 +
      classInsulationMm(other.insulation, 'pipe');
    const points = runPoints(run);
    for (let leg = 0; leg + 1 < points.length; leg++) {
      const [a, b] = [points[leg] as Vec3, points[leg + 1] as Vec3];
      const min: Vec3 = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
      const max: Vec3 = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
      obstacles.push(inflate(`${runId}#leg${leg}`, min, max, radius + otherRadius));
    }
  }
  (request.keepOutBoxes ?? []).forEach((box, index) => {
    const id = `keepOutBox#${index}`;
    keepOut.add(id);
    const lower: Vec3 = [Math.min(box.min[0], box.max[0]), Math.min(box.min[1], box.max[1]), Math.min(box.min[2], box.max[2])];
    const upper: Vec3 = [Math.max(box.min[0], box.max[0]), Math.max(box.min[1], box.max[1]), Math.max(box.min[2], box.max[2])];
    obstacles.push(inflate(id, lower, upper, radius));
  });
  return { obstacles, keepOutIds: keepOut };
}

const strictlyInside = (p: readonly [number, number, number], box: ObstacleBox): boolean =>
  p.every((v, axis) => v > (box.min[axis] as number) && v < (box.max[axis] as number));

/**
 * The boxes that own a port point (an obstacle whose inflated box strictly contains it, a keep-out never) and the rest, which the port stubs must
 * clear. Owners are told apart from their siblings by position, not by id: the pieces of one part (two legs of an elbow, plate and hub of a flange,
 * the cuts of a tilted body) share an id.
 */
export function portOwnership(
  relevant: readonly ObstacleBox[],
  keepOutIds: ReadonlySet<string>,
  points: readonly (readonly [number, number, number])[],
): { ownerIds: string[]; stubObstacles: ObstacleBox[] } {
  const owns = (box: ObstacleBox): boolean => !keepOutIds.has(box.id) && points.some((point) => strictlyInside(point, box));
  return { ownerIds: [...new Set(relevant.filter(owns).map((box) => box.id))], stubObstacles: relevant.filter((box) => !owns(box)) };
}
