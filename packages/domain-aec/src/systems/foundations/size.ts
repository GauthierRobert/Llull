/**
 * Sizing of an equipment foundation (FR-S3P-15): plan from the equipment footprint (or the bolt pattern for a pedestal) + edge distance, anchor bolts from the
 * foundation port or the footprint corners, concrete / grout volumes, mass ratio and bearing pressure. Closed forms in mm / m3 / kg; pure functions of the
 * record and the current equipment.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { fromMm, toMm } from '@core/model/units';
import type { BuildingLevel, EquipmentElement } from '@aec/building/types';
import { getBuilding } from '../../building/model';
import { findEquipment, getServicePorts } from '../ports/model';
import { getFoundations, type FoundationRecord } from './model';

const GRAVITY = 9.80665;
/** Octagon area factor: area = 2 (sqrt 2 - 1) x across-flats squared. */
const OCTAGON_AREA = 2 * (Math.SQRT2 - 1);

export interface FoundationFinding {
  readonly code: string;
  readonly severity: 'warning';
  readonly message: string;
}

export interface SizedFoundation {
  readonly record: FoundationRecord;
  readonly element: EquipmentElement;
  readonly level: BuildingLevel;
  /** Equipment footprint [length, width], mm. */
  readonly footprintMm: readonly [number, number];
  /** Block plan [length, width] and height, mm (octagon: across flats twice). */
  readonly blockMm: readonly [number, number, number];
  /** Plan outline in the equipment frame, mm, counter-clockwise. */
  readonly outline: readonly Vec2[];
  /** Grout pad outline in the equipment frame, mm: the footprint clipped to the concrete (its volume is this area x the grout thickness). */
  readonly groutOutline: readonly Vec2[];
  /** Height of the equipment base above its level, mm (0 except for a raised imported shape). */
  readonly baseMm: number;
  /** Anchor bolts [x, y] in the equipment frame, mm, sorted by x then y. */
  readonly anchorBolts: ReadonlyArray<readonly [number, number]>;
  readonly anchorSource: 'port' | 'base';
  readonly volumeM3: number;
  readonly groutM3: number;
  readonly massKg: number;
  readonly machineKg: number;
  readonly massRatio: number | null;
  readonly formworkM2: number;
  readonly loads: {
    readonly machineKn: number;
    readonly foundationKn: number;
    readonly groutKn: number;
    readonly totalKn: number;
    readonly bearingKpa: number;
  };
  readonly findings: readonly FoundationFinding[];
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;

function boltsOf(doc: CadDocument, element: EquipmentElement): ReadonlyArray<readonly [number, number]> | null {
  const holes = Object.values(getServicePorts(doc).ports)
    .filter((port) => port.equipmentId === element.id && port.discipline === 'foundation' && port.boltHoles !== undefined)
    .flatMap((port) => port.boltHoles ?? []);
  return holes.length === 0 ? null : holes;
}

function octagon(acrossFlats: number): Vec2[] {
  const radius = acrossFlats / 2 / Math.cos(Math.PI / 8);
  return Array.from({ length: 8 }, (_unused, k): Vec2 => {
    const angle = Math.PI / 8 + (k * Math.PI) / 4;
    return [round6(radius * Math.cos(angle)), round6(radius * Math.sin(angle))];
  });
}

export interface FoundationProblem {
  readonly problem: string;
}

/** Regular polygon approximating a circle of `radius`, mm, counter-clockwise. */
function circlePoints(radius: number): Vec2[] {
  return Array.from(
    { length: 48 },
    (_unused, k): Vec2 => [round6(radius * Math.cos((k * Math.PI) / 24)), round6(radius * Math.sin((k * Math.PI) / 24))],
  );
}

const polygonArea = (points: readonly Vec2[]): number =>
  Math.abs(
    points.reduce(
      (sum, point, k) =>
        sum + point[0] * (points[(k + 1) % points.length] as Vec2)[1] - (points[(k + 1) % points.length] as Vec2)[0] * point[1],
      0,
    ),
  ) / 2;

/** Lowest point of the equipment above its level, mm (an imported shape can stand raised; every other template stands on the floor). */
function baseOffsetMm(doc: CadDocument, element: EquipmentElement): number {
  const template = element.plant?.template;
  if (template?.kind !== 'assembly' || template.parts.length === 0) return 0;
  return Math.max(0, toMm(doc, minOf(template.parts.map((part) => part.center[2] - part.size[2] / 2))));
}

/**
 * The sized foundation of `record` under its current equipment; null when the equipment or its level no longer exists or has no footprint, `{ problem }` when the
 * inputs leave no concrete (bolt inset beyond the footprint centre, a zero plan).
 */
export function sizeOrProblem(doc: CadDocument, record: FoundationRecord): SizedFoundation | FoundationProblem | null {
  const element = findEquipment(doc, record.id);
  const level = element === undefined ? undefined : getBuilding(doc).levels[element.levelId];
  if (element === undefined || level === undefined) return null;
  const footprint: [number, number] = [toMm(doc, element.size[0]), toMm(doc, element.size[1])];
  if (!(footprint[0] > 0 && footprint[1] > 0)) return null;
  const portHoles = boltsOf(doc, element);
  const inset = record.boltInsetMm;
  if (portHoles === null && inset * 2 >= Math.min(footprint[0], footprint[1]))
    return {
      problem: `boltInsetMm ${inset} leaves no bolt pattern: it must be below half of the smaller footprint side (${Math.min(footprint[0], footprint[1]) / 2} mm)`,
    };
  const base: Array<[number, number]> = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy): [number, number] => [sx * (footprint[0] / 2 - inset), sy * (footprint[1] / 2 - inset)]),
  );
  const sorted = (portHoles ?? base).map((hole): [number, number] => [round6(hole[0]), round6(hole[1])]);
  sorted.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const bolts = sorted.filter(
    (hole, k) => k === 0 || hole[0] !== (sorted[k - 1] as [number, number])[0] || hole[1] !== (sorted[k - 1] as [number, number])[1],
  );
  const reach = (axis: 0 | 1): number => maxOf(bolts.map((hole) => Math.abs(hole[axis])));
  const edge = record.edgeMm;
  const [halfX, halfY] =
    record.type === 'pedestal'
      ? [reach(0) + edge, reach(1) + edge]
      : [Math.max(footprint[0] / 2, reach(0)) + edge, Math.max(footprint[1] / 2, reach(1)) + edge];
  const round = element.shape === 'vertical_vessel';
  const octagonal = record.type === 'octagon';
  const boltDiameter = 2 * maxOf(bolts.map((hole) => Math.hypot(hole[0], hole[1])));
  const flats = round ? Math.max(footprint[0], footprint[1], boltDiameter) + 2 * edge : Math.hypot(2 * halfX, 2 * halfY);
  const blockMm: [number, number, number] = octagonal ? [flats, flats, record.heightMm] : [2 * halfX, 2 * halfY, record.heightMm];
  const planMm2 = octagonal ? OCTAGON_AREA * flats * flats : blockMm[0] * blockMm[1];
  if (!(planMm2 > 0) || !(blockMm[0] > 0) || !(blockMm[1] > 0))
    return { problem: `the concrete plan is ${blockMm[0]} x ${blockMm[1]} mm: give edgeMm > 0 or a bolt pattern with extent` };
  const volumeM3 = round6((planMm2 * record.heightMm) / 1e9);
  const [hx, hy] = [Math.min(footprint[0] / 2, halfX), Math.min(footprint[1] / 2, halfY)];
  const groutOutline: Vec2[] = round
    ? circlePoints(octagonal ? Math.min(footprint[0], footprint[1]) / 2 : Math.min(Math.min(footprint[0], footprint[1]) / 2, halfX, halfY))
    : octagonal
      ? [
          [-footprint[0] / 2, -footprint[1] / 2],
          [footprint[0] / 2, -footprint[1] / 2],
          [footprint[0] / 2, footprint[1] / 2],
          [-footprint[0] / 2, footprint[1] / 2],
        ]
      : [
          [-hx, -hy],
          [hx, -hy],
          [hx, hy],
          [-hx, hy],
        ];
  const groutM3 = round6((polygonArea(groutOutline) * record.groutMm) / 1e9);
  const massKg = round6(volumeM3 * record.densityKgM3);
  const machineKg = element.weight;
  const massRatio = machineKg > 0 ? round6(massKg / machineKg) : null;
  const perimeter = octagonal ? 8 * (flats / (1 + Math.SQRT2)) : 2 * (blockMm[0] + blockMm[1]);
  const kn = (kg: number): number => round6((kg * GRAVITY) / 1000);
  const groutKg = groutM3 * record.densityKgM3;
  const totalKn = round6(kn(machineKg) + kn(massKg) + kn(groutKg));
  const bearingKpa = round6(totalKn / (planMm2 / 1e6));
  const findings: FoundationFinding[] = [];
  if (record.rotating && massRatio === null)
    findings.push({
      code: 'EQF_WEIGHT_UNKNOWN',
      severity: 'warning',
      message: `${element.mark} has no weight: the mass ratio of rotating equipment cannot be judged`,
    });
  else if (record.rotating && massRatio !== null && massRatio < record.minMassRatio)
    findings.push({
      code: 'EQF_MASS_RATIO',
      severity: 'warning',
      message: `foundation of ${element.mark}: concrete ${massKg} kg / machine ${machineKg} kg = ${+massRatio.toFixed(4)} is below the minimum ${record.minMassRatio} for rotating equipment`,
    });
  if (record.soilBearingKpa !== undefined && bearingKpa > record.soilBearingKpa)
    findings.push({
      code: 'EQF_BEARING',
      severity: 'warning',
      message: `foundation of ${element.mark}: bearing pressure ${bearingKpa} kPa exceeds the allowable ${record.soilBearingKpa} kPa`,
    });
  return {
    record,
    element,
    level,
    footprintMm: footprint,
    blockMm,
    outline: octagonal
      ? octagon(flats)
      : [
          [-halfX, -halfY],
          [halfX, -halfY],
          [halfX, halfY],
          [-halfX, halfY],
        ],
    groutOutline,
    baseMm: baseOffsetMm(doc, element),
    anchorBolts: bolts,
    anchorSource: portHoles === null ? 'base' : 'port',
    volumeM3,
    groutM3,
    massKg,
    machineKg,
    massRatio,
    formworkM2: round6((perimeter * record.heightMm) / 1e6),
    loads: { machineKn: kn(machineKg), foundationKn: kn(massKg), groutKn: kn(groutKg), totalKn, bearingKpa },
    findings,
  };
}

/** The sized foundation of `record`, or null when it is gone or degenerate (see `sizeOrProblem`). */
export function sizeFoundation(doc: CadDocument, record: FoundationRecord): SizedFoundation | null {
  const sized = sizeOrProblem(doc, record);
  return sized === null || 'problem' in sized ? null : sized;
}

/** Foundations whose current equipment leaves no valid concrete (equipment shrank, a port moved the bolts): the record stays, there is no body. */
export function degenerateFoundations(doc: CadDocument): Array<{ readonly id: string; readonly tag: string; readonly problem: string }> {
  const slice = getFoundations(doc);
  return slice.foundationOrder.flatMap((id) => {
    const record = Object.hasOwn(slice.foundations, id) ? slice.foundations[id] : undefined;
    const sized = record === undefined ? null : sizeOrProblem(doc, record);
    return sized !== null && 'problem' in sized ? [{ id, tag: findEquipment(doc, id)?.mark ?? id, problem: sized.problem }] : [];
  });
}

/** Sized foundations of `doc` in record order (records whose equipment is gone or degenerate are skipped). */
export function sizedFoundations(doc: CadDocument): SizedFoundation[] {
  const slice = getFoundations(doc);
  return slice.foundationOrder.flatMap((id) => {
    const record = Object.hasOwn(slice.foundations, id) ? slice.foundations[id] : undefined;
    const sized = record === undefined ? null : sizeFoundation(doc, record);
    return sized === null ? [] : [sized];
  });
}

/** World outline [x, y] (document units) of the foundation plan. */
export function worldOutline(sized: SizedFoundation, doc: CadDocument, outline: readonly Vec2[] = sized.outline): Vec2[] {
  const [cos, sin] = [Math.cos(sized.element.angle), Math.sin(sized.element.angle)];
  return outline.map((point): Vec2 => {
    const [x, y] = [fromMm(doc, point[0]), fromMm(doc, point[1])];
    return [sized.element.location[0] + cos * x - sin * y, sized.element.location[1] + sin * x + cos * y];
  });
}

/** Top and bottom of the concrete above the level elevation (document units, negative below the equipment base). */
export function concreteLevels(sized: SizedFoundation, doc: CadDocument): { readonly top: number; readonly bottom: number } {
  const top = sized.level.elevation + fromMm(doc, sized.baseMm) - fromMm(doc, sized.record.groutMm);
  return { top, bottom: top - fromMm(doc, sized.record.heightMm) };
}
