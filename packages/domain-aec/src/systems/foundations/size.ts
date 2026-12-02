/**
 * Sizing of an equipment foundation (FR-S3P-15): plan from the equipment footprint (or the bolt pattern for a pedestal) + edge distance, anchor bolts from the
 * foundation port or the footprint corners, concrete / grout volumes, mass ratio and bearing pressure. Closed forms in mm / m3 / kg; pure functions of the
 * record and the current equipment.
 */

import { maxOf } from '@lib/arrayExtrema';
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

/** The sized foundation of `record` under its current equipment, or null when the equipment or its level no longer exists or has no footprint. */
export function sizeFoundation(doc: CadDocument, record: FoundationRecord): SizedFoundation | null {
  const element = findEquipment(doc, record.id);
  const level = element === undefined ? undefined : getBuilding(doc).levels[element.levelId];
  if (element === undefined || level === undefined) return null;
  const footprint: [number, number] = [toMm(doc, element.size[0]), toMm(doc, element.size[1])];
  if (!(footprint[0] > 0 && footprint[1] > 0)) return null;
  const portHoles = boltsOf(doc, element);
  const inset = record.boltInsetMm;
  const base: Array<[number, number]> = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy): [number, number] => [sx * Math.max(footprint[0] / 2 - inset, 0), sy * Math.max(footprint[1] / 2 - inset, 0)]),
  );
  const bolts = (portHoles ?? base).map((hole): [number, number] => [round6(hole[0]), round6(hole[1])]);
  bolts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const reach = (axis: 0 | 1): number => maxOf(bolts.map((hole) => Math.abs(hole[axis])));
  const edge = record.edgeMm;
  const [halfX, halfY] =
    record.type === 'pedestal'
      ? [reach(0) + edge, reach(1) + edge]
      : [Math.max(footprint[0] / 2, reach(0)) + edge, Math.max(footprint[1] / 2, reach(1)) + edge];
  const round = element.shape === 'vertical_vessel';
  const flats = round ? Math.max(footprint[0], footprint[1]) + 2 * edge : Math.hypot(2 * halfX, 2 * halfY);
  const octagonal = record.type === 'octagon';
  const blockMm: [number, number, number] = octagonal ? [flats, flats, record.heightMm] : [2 * halfX, 2 * halfY, record.heightMm];
  const planMm2 = octagonal ? OCTAGON_AREA * flats * flats : blockMm[0] * blockMm[1];
  const volumeM3 = round6((planMm2 * record.heightMm) / 1e9);
  const footprintArea = round ? (Math.PI / 4) * footprint[0] * footprint[1] : footprint[0] * footprint[1];
  const groutM3 = round6((footprintArea * record.groutMm) / 1e9);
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

/** Sized foundations of `doc` in record order (records whose equipment is gone are skipped). */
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
  const top = sized.level.elevation - fromMm(doc, sized.record.groutMm);
  return { top, bottom: top - fromMm(doc, sized.record.heightMm) };
}
