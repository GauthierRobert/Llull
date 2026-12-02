/**
 * The surface a tap stands on (FR-S3P-21): the outside of a derived part of a run (a pipe, a fitting or a valve body), the neck of an equipment nozzle, or the shell of an
 * equipment, as a point and the outward direction. Derived afresh from the document, so a tap whose host moved or vanished is found stale by comparing with the stored point.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { RoutedPart, TapHost } from '@aec/plant/types';
import { add3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import { elementsOf, getBuilding } from '../../../building/model';
import type { EquipmentElement } from '../../../building/types';
import { directionToWorld, placeNozzle, toWorld } from '../../equipment/geometry/ports';
import type { NozzleRecord } from '../../equipment/plantData';
import { isFailure } from '../deriveTypes';
import { getPiping } from '../model';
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

/** The outer crown of an elbow / bend / mitre at its middle: arc centre + the bisector x (R + OD / 2). */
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
  const end = unit(sub3(add3(centre, scale3(to.direction, half)), arcCentre));
  const middle = unit(add3(start, end));
  if (len3(middle) === 0) return null;
  return { point: add3(arcCentre, scale3(middle, radius + od / 2)), direction: middle, radiusMm: od / 2 };
}

function partSurface(doc: CadDocument, host: Extract<TapHost, { kind: 'part' }>): TapSurface | TapSurfaceFailure {
  const piping = getPiping(doc);
  const run = Object.hasOwn(piping.runs, host.runId) ? piping.runs[host.runId] : undefined;
  const fail = (code: TapSurfaceFailure['code'], message: string): TapSurfaceFailure => ({
    code,
    message,
    ids: [host.partId],
    path: 'on.runPart.partId',
  });
  if (run === undefined) return fail('RTE_TAP_HOST_UNKNOWN', `no run "${host.runId}" for the part ${host.partId}`);
  const derivation = deriveRun(doc, run);
  if (isFailure(derivation)) return fail('RTE_TAP_HOST_INVALID', `run ${run.id} does not derive: ${derivation.message}`);
  const part = derivation.parts.find((candidate) => candidate.id === host.partId);
  if (part === undefined) return fail('RTE_TAP_HOST_UNKNOWN', `run ${run.id} has no part ${host.partId} (piping_takeoff lists them)`);
  if (NO_TAP.has(part.kind))
    return fail('RTE_TAP_HOST_INVALID', `a ${part.kind} is a mating or branch part: a tap goes on a pipe, a fitting or a valve body`);
  const od = part.dims['bodyDiameter'] ?? part.dims['outsideDiameter'];
  if (od === undefined || !(od > 0)) return fail('RTE_TAP_HOST_INVALID', `part ${part.id} has no outside diameter in its row`);
  if (part.kind === 'elbow') {
    const crown = elbowSurface(part, od);
    return crown ?? fail('RTE_TAP_HOST_INVALID', `elbow ${part.id} has no bend geometry`);
  }
  const [first, second] = part.ports;
  if (first === undefined || second === undefined) return fail('RTE_TAP_HOST_INVALID', `part ${part.id} has fewer than two ports`);
  const axis = unit(sub3(second.position, first.position));
  const length = len3(sub3(second.position, first.position));
  const along = host.atMm ?? length / 2;
  if (!(along >= 0 && along <= length + 1e-6))
    return {
      code: 'RTE_TAP_HOST_INVALID',
      message: `atMm ${along} is outside the ${+length.toFixed(3)} mm part ${part.id}`,
      ids: [part.id],
      path: 'on.runPart.atMm',
    };
  const direction = radial(axis, host.direction, part.ports[2] === undefined ? undefined : part.ports[2].direction);
  if (direction === null)
    return {
      code: 'RTE_TAP_HOST_INVALID',
      message: 'the direction is along the axis of the part: give one across it',
      ids: [part.id],
      path: 'on.runPart.direction',
    };
  const onAxis = add3(first.position, scale3(axis, along));
  return { point: add3(onAxis, scale3(direction, od / 2)), direction, radiusMm: od / 2 };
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
