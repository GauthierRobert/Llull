/**
 * The surface a tap stands on (FR-S3P-21): the outside of a derived part of a run (a pipe, a fitting or a valve body), the neck of an equipment nozzle, or the shell of an
 * equipment, as a point and the outward direction. Derived afresh from the document, so a tap whose host moved or vanished is found stale by comparing with the stored point.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { PipeRun, RoutedPart, TapHost } from '@aec/plant/types';
import { add3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import { elementsOf, getBuilding } from '../../../building/model';
import type { EquipmentElement } from '../../../building/types';
import { directionToWorld, placeNozzle, toWorld } from '../../equipment/geometry/ports';
import type { NozzleRecord } from '../../equipment/plantData';
import { isFailure } from '../deriveTypes';
import { getPiping, locateOnRun, runPoints } from '../model';
import { deriveRun } from '../routeParts';

export interface TapSurface {
  readonly point: Vec3;
  /** Outward unit direction of the surface at the point. */
  readonly direction: Vec3;
  /** Outside radius of the host at the point (mm) and what it was taken from. */
  readonly radiusMm: number;
}

export interface TapSurfaceFailure {
  readonly code: 'RTE_TAP_HOST_UNKNOWN' | 'RTE_TAP_HOST_INVALID';
  readonly message: string;
  readonly ids: readonly string[];
  readonly path: string;
}

const unit = (v: Vec3): Vec3 => {
  const length = len3(v);
  return length > 0 ? scale3(v, 1 / length) : [0, 0, 0];
};

/** The direction `hint` projected perpendicular to `axis`, else the first of +Z, +Y, +X that is not along the axis (nor along `avoid`). */
function radial(axis: Vec3, hint: Vec3 | undefined, avoid?: Vec3): Vec3 | null {
  const candidates: Vec3[] =
    hint === undefined
      ? [
          [0, 0, 1],
          [0, 1, 0],
          [1, 0, 0],
        ]
      : [hint];
  for (const candidate of candidates) {
    const perpendicular = sub3(candidate, scale3(axis, dot3(candidate, axis)));
    if (len3(perpendicular) < 1e-6) continue;
    const direction = unit(perpendicular);
    if (hint === undefined && avoid !== undefined && dot3(direction, avoid) > 0.99) continue;
    return direction;
  }
  return null;
}

const NO_TAP: ReadonlySet<RoutedPart['kind']> = new Set(['flange', 'gasket', 'boltSet', 'olet', 'stubIn', 'sleeve']);

/**
 * The outer surface of an elbow / bend / mitre: the crown at the middle of the bend; a mitre is the polygon of its cuts (tangent points on the radius R, cut i at polar angle
 * (i - 1/2) x turn / cuts and radius R / cos(half deflection)), tapped at the middle of the middle segment, on the pipe wall.
 */
function elbowSurface(part: RoutedPart, od: number): TapSurface | null {
  const [from, to] = part.ports;
  const [radius, turn, centre] = [part.radius, part.angleDeg, part.centre];
  if (from === undefined || to === undefined || radius === undefined || turn === undefined || centre === undefined) return null;
  const travel = scale3(from.direction, -1);
  const inward = unit(sub3(to.direction, scale3(travel, dot3(to.direction, travel))));
  if (len3(inward) === 0) return null;
  const half = Math.tan((turn * Math.PI) / 360) * radius;
  const arcCentre = add3(sub3(centre, scale3(travel, half)), scale3(inward, radius));
  const start = unit(sub3(sub3(centre, scale3(travel, half)), arcCentre));
  const joints = part.dims['mitreJoints'];
  if (joints !== undefined) {
    const delta = (turn * Math.PI) / 180 / joints;
    const radialAt = (angle: number): Vec3 => add3(scale3(start, Math.cos(angle)), scale3(travel, Math.sin(angle)));
    const vertex = (i: number): Vec3 =>
      i === 0 || i === joints + 1
        ? add3(arcCentre, scale3(radialAt(i === 0 ? 0 : joints * delta), radius))
        : add3(arcCentre, scale3(radialAt((i - 0.5) * delta), radius / Math.cos(delta / 2)));
    const segment = Math.floor((joints + 1) / 2);
    const [a, b] = [vertex(segment), vertex(segment + 1)];
    const normal = radialAt(Math.min(Math.max(segment, 0), joints) * delta);
    return { point: add3(scale3(add3(a, b), 0.5), scale3(normal, od / 2)), direction: normal, radiusMm: od / 2 };
  }
  const end = unit(sub3(add3(centre, scale3(to.direction, half)), arcCentre));
  const middle = unit(add3(start, end));
  if (len3(middle) === 0) return null;
  return { point: add3(arcCentre, scale3(middle, radius + od / 2)), direction: middle, radiusMm: od / 2 };
}

const failure = (
  code: TapSurfaceFailure['code'],
  message: string,
  path = 'on.runPart.partId',
  ids: readonly string[] = [],
): TapSurfaceFailure => ({ code, message, ids, path });

/** The tappable part of `parts` that stands at `point` of the run centreline: an elbow whose centre is there, else a two-port part whose axis passes through it. */
function partAt(parts: readonly RoutedPart[], point: Vec3): RoutedPart | undefined {
  return parts.find((part) => {
    if (NO_TAP.has(part.kind)) return false;
    if (part.kind === 'elbow') return part.centre !== undefined && len3(sub3(part.centre, point)) <= 1;
    const [first, second] = part.ports;
    if (first === undefined || second === undefined) return false;
    const axis = sub3(second.position, first.position);
    const length = len3(axis);
    if (!(length > 0)) return false;
    const along = dot3(sub3(point, first.position), axis) / length;
    const side = len3(sub3(sub3(point, first.position), scale3(axis, along / length)));
    return side <= 0.5 && along >= -0.5 && along <= length + 0.5;
  });
}

function resolvedRun(doc: CadDocument, runId: string): { run: PipeRun; parts: readonly RoutedPart[]; points: Vec3[] } | TapSurfaceFailure {
  const piping = getPiping(doc);
  const run = Object.hasOwn(piping.runs, runId) ? piping.runs[runId] : undefined;
  if (run === undefined) return failure('RTE_TAP_HOST_UNKNOWN', `no run "${runId}"`, 'on.runPart.partId', [runId]);
  const derivation = deriveRun(doc, run);
  if (isFailure(derivation))
    return failure('RTE_TAP_HOST_INVALID', `run ${run.id} does not derive: ${derivation.message}`, 'on.runPart.partId', [run.id]);
  return { run, parts: derivation.parts, points: runPoints(run) };
}

/**
 * The stored host of a tap on part `partId` (`atMm` along a straight part from its first port): the run, the leg, the distance along the leg and the leg axis, so the part is found
 * again from where it stands even when the run is edited and the derived ordinals shift.
 */
export function partHost(
  doc: CadDocument,
  partId: string,
  atMm: number | undefined,
  direction: Vec3 | undefined,
): TapHost | TapSurfaceFailure {
  const runId = partId.slice(0, Math.max(0, partId.lastIndexOf('/')));
  const found = resolvedRun(doc, runId);
  if ('code' in found) return failure(found.code, `${found.message} for the part ${partId}`, 'on.runPart.partId', [partId]);
  const part = found.parts.find((candidate) => candidate.id === partId);
  if (part === undefined)
    return failure('RTE_TAP_HOST_UNKNOWN', `run ${runId} has no part ${partId} (piping_takeoff lists them)`, 'on.runPart.partId', [partId]);
  if (NO_TAP.has(part.kind))
    return failure(
      'RTE_TAP_HOST_INVALID',
      `a ${part.kind} is a mating or branch part: a tap goes on a pipe, a fitting or a valve body`,
      'on.runPart.partId',
      [partId],
    );
  const [first, second] = part.ports;
  let point: Vec3 | undefined = part.centre;
  if (part.kind !== 'elbow') {
    if (first === undefined || second === undefined)
      return failure('RTE_TAP_HOST_INVALID', `part ${part.id} has fewer than two ports`, 'on.runPart.partId', [partId]);
    const length = len3(sub3(second.position, first.position));
    const along = atMm ?? length / 2;
    if (!(along >= 0 && along <= length + 1e-6))
      return failure('RTE_TAP_HOST_INVALID', `atMm ${along} is outside the ${+length.toFixed(3)} mm part ${part.id}`, 'on.runPart.atMm', [
        part.id,
      ]);
    point = add3(first.position, scale3(unit(sub3(second.position, first.position)), along));
  }
  const located = point === undefined ? null : locateOnRun(found.run, point, 1);
  if (located === null)
    return failure('RTE_TAP_HOST_INVALID', `part ${part.id} does not lie on the centreline of run ${runId}`, 'on.runPart.partId', [partId]);
  const [a, b] = [found.points[located.leg] as Vec3, found.points[located.leg + 1] as Vec3];
  return {
    kind: 'part',
    runId,
    leg: located.leg,
    distanceMm: located.distance,
    axis: unit(sub3(b, a)),
    ...(direction === undefined ? {} : { direction }),
  };
}

function partSurface(doc: CadDocument, host: Extract<TapHost, { kind: 'part' }>): TapSurface | TapSurfaceFailure {
  const found = resolvedRun(doc, host.runId);
  if ('code' in found) return found;
  const [a, b] = [found.points[host.leg], found.points[host.leg + 1]];
  const axisNow = a === undefined || b === undefined ? null : unit(sub3(b, a));
  const length = a === undefined || b === undefined ? 0 : len3(sub3(b, a));
  if (a === undefined || axisNow === null || dot3(axisNow, host.axis) < 1 - 1e-9 || host.distanceMm > length + 0.5)
    return failure(
      'RTE_TAP_HOST_UNKNOWN',
      `the stretch of run ${host.runId} the tap stood on is gone (leg ${host.leg} is not where it was): give a new host with on`,
      'on.runPart',
    );
  const point = add3(a, scale3(axisNow, host.distanceMm));
  const part = partAt(found.parts, point);
  if (part === undefined)
    return failure(
      'RTE_TAP_HOST_UNKNOWN',
      `no pipe, fitting or valve body of run ${host.runId} stands at ${host.distanceMm} mm of leg ${host.leg} now: give a new host with on`,
      'on.runPart',
    );
  const od = part.dims['bodyDiameter'] ?? part.dims['outsideDiameter'];
  if (od === undefined || !(od > 0))
    return failure('RTE_TAP_HOST_INVALID', `part ${part.id} has no outside diameter in its row`, 'on.runPart', [part.id]);
  if (part.kind === 'elbow')
    return elbowSurface(part, od) ?? failure('RTE_TAP_HOST_INVALID', `elbow ${part.id} has no bend geometry`, 'on.runPart', [part.id]);
  const direction = radial(axisNow, host.direction, part.ports[2] === undefined ? undefined : part.ports[2].direction);
  if (direction === null)
    return failure('RTE_TAP_HOST_INVALID', 'the direction is along the axis of the part: give one across it', 'on.runPart.direction', [
      part.id,
    ]);
  return { point: add3(point, scale3(direction, od / 2)), direction, radiusMm: od / 2 };
}

/** The equipment of `reference` (element id or mark) and its level, or why not. */
export function equipmentOf(doc: CadDocument, reference: string): { element: EquipmentElement } | TapSurfaceFailure {
  const building = getBuilding(doc);
  const byId = Object.hasOwn(building.elements, reference) ? building.elements[reference] : undefined;
  const element =
    byId?.category === 'equipment' ? byId : elementsOf(building, 'equipment').find((candidate) => candidate.mark === reference);
  return element === undefined
    ? { code: 'RTE_TAP_HOST_UNKNOWN', message: `no equipment "${reference}" (its tag or element id)`, ids: [reference], path: 'on' }
    : { element };
}

function frameOf(doc: CadDocument, element: EquipmentElement): { level: { elevation: number } } | TapSurfaceFailure {
  const level = getBuilding(doc).levels[element.levelId];
  return level === undefined
    ? { code: 'RTE_TAP_HOST_INVALID', message: `equipment ${element.mark} has no level`, ids: [element.id], path: 'on' }
    : { level };
}

function nozzleSurface(doc: CadDocument, host: Extract<TapHost, { kind: 'nozzle' }>): TapSurface | TapSurfaceFailure {
  const found = equipmentOf(doc, host.equipmentId);
  if ('code' in found) return found;
  const { element } = found;
  const framed = frameOf(doc, element);
  if ('code' in framed) return framed;
  const nozzle = element.plant?.nozzles.find((candidate) => candidate.mark === host.nozzleId);
  const placement = element.plant === undefined || nozzle === undefined ? null : placeNozzle(element.plant.template, nozzle);
  if (nozzle === undefined || placement === null)
    return {
      code: 'RTE_TAP_HOST_UNKNOWN',
      message: `equipment ${element.mark} has no placed nozzle ${host.nozzleId}`,
      ids: [element.id],
      path: 'on.nozzle.portId',
    };
  const [base, face] = [toWorld(element, framed.level, placement.base), toWorld(element, framed.level, placement.face)];
  const axis = unit(sub3(face, base));
  const length = len3(sub3(face, base));
  const fromFace = host.atMm ?? length / 2;
  if (!(length > 0) || !(fromFace >= 0 && fromFace <= length))
    return {
      code: 'RTE_TAP_HOST_INVALID',
      message: `the neck of ${element.mark}:${nozzle.mark} is ${+length.toFixed(3)} mm: atMm ${fromFace} is not on it`,
      ids: [element.id],
      path: 'on.nozzle.atMm',
    };
  const direction = radial(axis, host.direction);
  if (direction === null)
    return {
      code: 'RTE_TAP_HOST_INVALID',
      message: 'the direction is along the neck axis',
      ids: [element.id],
      path: 'on.nozzle.direction',
    };
  const radius = nozzle.neckOutsideDiameter / 2;
  return { point: add3(sub3(face, scale3(axis, fromFace)), scale3(direction, radius)), direction, radiusMm: radius };
}

const virtualNozzle = (location: NozzleRecord['location']): NozzleRecord => ({
  mark: 'TAP',
  dn: 1,
  rating: 'CL150',
  facing: 'RF',
  location,
  projection: 0,
  neckOutsideDiameter: 0,
  neckWall: 0,
  flange: { outsideDiameter: 0, thickness: 0, placeholder: true, unverified: true },
});

function shellSurface(doc: CadDocument, host: Extract<TapHost, { kind: 'shell' }>): TapSurface | TapSurfaceFailure {
  const found = equipmentOf(doc, host.equipmentId);
  if ('code' in found) return found;
  const { element } = found;
  const framed = frameOf(doc, element);
  if ('code' in framed) return framed;
  const fail = (message: string): TapSurfaceFailure => ({
    code: 'RTE_TAP_HOST_INVALID',
    message,
    ids: [element.id],
    path: 'on.equipmentShell',
  });
  if (element.plant === undefined)
    return fail(`equipment ${element.mark} has no parametric shell (add_vessel, add_storage_tank, add_heat_exchanger ...)`);
  if ((host.elevationMm === undefined) === (host.stationMm === undefined))
    return fail('give exactly one of elevationMm (vertical shells) and stationMm (horizontal shells)');
  const location: NozzleRecord['location'] =
    host.elevationMm !== undefined
      ? { on: 'shell', elevation: host.elevationMm, orientationDeg: host.orientationDeg }
      : { on: 'shell', station: host.stationMm as number, orientationDeg: host.orientationDeg };
  const placement = placeNozzle(element.plant.template, virtualNozzle(location));
  if (placement === null)
    return fail(
      `the shell of ${element.mark} has no such location (an elevation suits vertical shells, a station horizontal ones; tanks take elevations)`,
    );
  const point = toWorld(element, framed.level, placement.base);
  const direction = unit(directionToWorld(element, placement.direction));
  return { point, direction, radiusMm: 0 };
}

/** The surface `host` presents now, or why it cannot be resolved. */
export function tapSurface(doc: CadDocument, host: TapHost): TapSurface | TapSurfaceFailure {
  switch (host.kind) {
    case 'part':
      return partSurface(doc, host);
    case 'nozzle':
      return nozzleSurface(doc, host);
    case 'shell':
      return shellSurface(doc, host);
  }
}

export const isSurface = (value: TapSurface | TapSurfaceFailure): value is TapSurface => 'point' in value;
