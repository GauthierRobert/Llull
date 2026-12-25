/**
 * Area-load path of floor slabs and equipment onto the beams under them. Every load is rastered into small cells; a cell bears on the
 * NEAREST supporting beam in plan, which for a rectangular bay is the 45° tributary rule (two triangles on the short sides, two trapezoids
 * on the long sides). Cells equidistant from two beams split between them.
 */

import { appendAll } from '@lib/appendAll';
import { clamp } from '@lib/clamp';
import { planPoint } from '@lib/vec2';
import { pointInPolygon, polygonArea, projectOntoSegment, type Point2 } from '@lib/polygon';
import { elementsOf } from '../../building/model';
import { GRAVITY, round } from '../../shared/numeric';
import { findGratingType } from '../../plant/structures/grating/gratingTypes';
import { layoutSteelStair } from '../../plant/structures/stair/steelStairLayout';
import { stairSizes, treadMassKgM2, treadThickness } from '../../plant/structures/stair/steelStairMeasure';
import type { ModelUnits } from './steelMemberBars';
import { slabOwnWeight } from './steelSlabWeight';
import { depositArea, type BeamLoads } from './steelBeamLoads';
import { maxOf, minOf } from '@lib/arrayExtrema';

interface AreaLoadParams {
  /** kN/m² on every floor slab (permanent), on top of its own weight. */
  readonly floorDeadLoad: number;
  /** Add the own weight of the floor slabs (thickness x unit weight); false when `floorDeadLoad` contains it. */
  readonly slabSelfWeight: boolean;
  /** kN/m² on the floor area not occupied by equipment (imposed). */
  readonly imposedLoad: number;
  /** Imposed load of steel-stair landings (kN/m², cited source); absent = landings are not loaded. */
  readonly stairLandingLoad?: { readonly imposedKPa: number; readonly source: string } | undefined;
}

export interface FloorLoadReport {
  /** Element id of the surface: a floor slab, a grating panel (06 STA, `kind` "grating") or `<stair id>:landing-<n>` (`kind` "landing"). */
  readonly slabId: string;
  readonly kind: 'slab' | 'grating' | 'landing';
  /** Imposed load used on this surface, kN/m² (a grating panel: its own `imposedLoadKPa`, else the `imposedLoad` default). */
  readonly imposedKnM2: number;
  /** Own weight of the surface in the permanent load, kN/m² (0 for a slab when it is left out). */
  readonly selfWeightKnM2: number;
  readonly mark: string;
  readonly levelId: string;
  /** Net floor area (openings removed), m². */
  readonly areaM2: number;
  readonly deadKn: number;
  readonly imposedKn: number;
  readonly supportingBeams: number;
}

export interface EquipmentLoadReport {
  readonly id: string;
  readonly mark: string;
  readonly name: string;
  readonly levelId: string;
  readonly weightKg: number;
  /** Weight delivered to steel beams, kN. */
  readonly carriedKn: number;
  readonly support: 'floor' | 'beams' | 'mixed' | 'grade';
}

type AreaLoadResult = { readonly floors: FloorLoadReport[]; readonly equipment: EquipmentLoadReport[]; readonly warnings: string[] };

interface Surface {
  readonly slabId: string;
  readonly kind: 'slab' | 'grating' | 'landing';
  /** kN/m² permanent (own weight included) and imposed on this surface. */
  readonly deadKnM2: number;
  readonly selfWeightKnM2: number;
  readonly imposedKnM2: number;
  readonly mark: string;
  readonly levelId: string;
  readonly polygon: Point2[];
  readonly openings: Point2[][];
  readonly top: number;
  readonly beams: BeamLoads[];
}

type Footprint = { readonly center: Point2; readonly size: readonly [number, number]; readonly angle: number; readonly base: number };

const TIE = 1e-6;
const BEAM_BAND_BELOW = 60;
const BEAM_BAND_ABOVE = 20;
const STAND_ON_TOLERANCE = 100;

const toPoint2 = (point: readonly number[], toMm: (value: number) => number): Point2 => [toMm(point[0] ?? 0), toMm(point[1] ?? 0)];

const insidePlan = (point: Point2, surface: Pick<Surface, 'polygon' | 'openings'>): boolean =>
  pointInPolygon(point, surface.polygon) && !surface.openings.some((opening) => pointInPolygon(point, opening));

/** True when `point` lies in the (rotated) rectangle of the footprint. */
function insideFootprint(point: Point2, footprint: Footprint): boolean {
  const dx = point[0] - footprint.center[0];
  const dy = point[1] - footprint.center[1];
  const cos = Math.cos(footprint.angle);
  const sin = Math.sin(footprint.angle);
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;
  return Math.abs(u) <= footprint.size[0] / 2 && Math.abs(v) <= footprint.size[1] / 2;
}

/** Beams whose top of steel lies within the band under a surface at `top` (thickness folded in). */
export function beamsUnder(beams: ReadonlyArray<BeamLoads>, bottom: number, top: number): BeamLoads[] {
  return beams.filter((beam) => beam.top >= bottom - BEAM_BAND_BELOW && beam.top <= top + BEAM_BAND_ABOVE);
}

/** Deposit `permanent` / `imposed` kN of the cell at `point` on its nearest beam(s). */
function bear(point: Point2, beams: ReadonlyArray<BeamLoads>, permanent: number, imposed: number, floor: boolean): void {
  const found = beams.map((beam) => ({ beam, ...projectOntoSegment(point, beam.a, beam.b) }));
  const nearest = minOf(found.map((entry) => entry.distance));
  const tied = found.filter((entry) => entry.distance <= nearest + TIE);
  for (const { beam, t } of tied) {
    depositArea(beam, t * beam.lengthM * 1000, permanent / tied.length, imposed / tied.length);
    if (floor) beam.floorSupport = true;
  }
}

/** Cell centres of a polygon raster of side `cell` inside the surface. */
function rasterCells(surface: Surface): { centres: Point2[]; area: number } {
  const xs = surface.polygon.map((point) => point[0]);
  const ys = surface.polygon.map((point) => point[1]);
  const [minX, maxX] = [minOf(xs), maxOf(xs)];
  const [minY, maxY] = [minOf(ys), maxOf(ys)];
  const cell = clamp(Math.sqrt(((maxX - minX) * (maxY - minY)) / 40000), 25, 200);
  const centres: Point2[] = [];
  for (let x = minX + cell / 2; x < maxX; x += cell) {
    for (let y = minY + cell / 2; y < maxY; y += cell) {
      if (insidePlan([x, y], surface)) centres.push([x, y]);
    }
  }
  const gross = polygonArea(surface.polygon);
  const net = gross - surface.openings.reduce((sum, opening) => sum + polygonArea(opening), 0);
  return { centres, area: Math.max(0, net) / 1e6 };
}

function surfacesOf(units: ModelUnits, beams: ReadonlyArray<BeamLoads>, params: AreaLoadParams, warnings: string[]): Surface[] {
  const { building, toMm, elevationMm } = units;
  const surfaces: Surface[] = [];
  for (const slab of elementsOf(building, 'slab')) {
    const top = elevationMm(slab.levelId) + toMm(slab.offset);
    if (slab.role !== 'floor') {
      const boundary = slab.boundary.map((point) => toPoint2(point, toMm));
      if (nearInPlan(beamsUnder(beams, top - toMm(slab.thickness), top), boundary, 0).length > 0)
        warnings.push(`${slab.role} slab ${slab.mark} rests on steel beams but is not loaded on them (only role floor is)`);
      continue;
    }
    const own = params.slabSelfWeight ? slabOwnWeight(units.source, slab, toMm) : { knM2: 0, unknown: [] };
    if (own.unknown.length > 0)
      warnings.push(
        `floor slab ${slab.mark}: the own weight of ${own.unknown.map((name) => `'${name}'`).join(', ')} is not included (no density known); give the material a density (create_material) or put it in floorDeadLoad`,
      );
    surfaces.push({
      slabId: slab.id,
      kind: 'slab',
      deadKnM2: params.floorDeadLoad + own.knM2,
      selfWeightKnM2: own.knM2,
      imposedKnM2: params.imposedLoad,
      mark: slab.mark,
      levelId: slab.levelId,
      polygon: slab.boundary.map((point) => toPoint2(point, toMm)),
      openings: (slab.openings ?? []).map((opening) => opening.map((point) => toPoint2(point, toMm))),
      top,
      beams: beamsUnder(beams, top - toMm(slab.thickness), top),
    });
  }
  for (const grating of elementsOf(building, 'grating')) {
    const type = findGratingType(grating.gratingType);
    if (type === undefined) continue;
    const top = elevationMm(grating.levelId) + toMm(grating.topOffset);
    surfaces.push({
      slabId: grating.id,
      kind: 'grating',
      deadKnM2: (type.massKgM2 * GRAVITY) / 1000,
      selfWeightKnM2: (type.massKgM2 * GRAVITY) / 1000,
      imposedKnM2: grating.imposedLoadKPa ?? params.imposedLoad,
      mark: grating.mark,
      levelId: grating.levelId,
      polygon: grating.boundary.map((point) => toPoint2(point, toMm)),
      openings: [],
      top,
      beams: beamsUnder(beams, top - type.barDepthMm, top),
    });
  }
  appendAll(surfaces, landingSurfaces(units, beams, params, warnings));
  return surfaces;
}

/** Beams whose plan extent meets the polygon's bounding box grown by `margin` (mm): a beam far away in plan cannot carry the plate. */
export function nearInPlan(beams: ReadonlyArray<BeamLoads>, polygon: ReadonlyArray<Point2>, margin: number): BeamLoads[] {
  const xs = polygon.map((point) => point[0]);
  const ys = polygon.map((point) => point[1]);
  const [x0, x1, y0, y1] = [minOf(xs) - margin, maxOf(xs) + margin, minOf(ys) - margin, maxOf(ys) + margin];
  return beams.filter(
    (beam) =>
      Math.max(beam.a[0], beam.b[0]) >= x0 &&
      Math.min(beam.a[0], beam.b[0]) <= x1 &&
      Math.max(beam.a[1], beam.b[1]) >= y0 &&
      Math.min(beam.a[1], beam.b[1]) <= y1,
  );
}

/** Plates of the landings of steel stairs as surfaces (self weight of the tread type + the cited imposed load); a warning when no load is requested. */
function landingSurfaces(units: ModelUnits, beams: ReadonlyArray<BeamLoads>, params: AreaLoadParams, warnings: string[]): Surface[] {
  const { building, toMm, elevationMm, source } = units;
  const surfaces: Surface[] = [];
  for (const stair of elementsOf(building, 'steelStair')) {
    if (stair.landings.length === 0) continue;
    const load = params.stairLandingLoad;
    if (load === undefined) {
      warnings.push(
        `steel stair ${stair.mark}: ${stair.landings.length} landing(s) are not loaded; give stairLandingLoad { imposedKPa, source } to load them (no live-load source is assumed)`,
      );
      continue;
    }
    const layout = layoutSteelStair(stair, stairSizes(source, stair));
    const thickness = toMm(treadThickness(source, stair.tread));
    layout.landings.forEach((plate, index) => {
      const top = elevationMm(stair.levelId) + toMm(plate.top);
      const polygon = plate.corners.map((point) => toPoint2(point, toMm));
      surfaces.push({
        slabId: `${stair.id}:landing-${index + 1}`,
        kind: 'landing',
        deadKnM2: (treadMassKgM2(source, stair.tread) * GRAVITY) / 1000,
        selfWeightKnM2: (treadMassKgM2(source, stair.tread) * GRAVITY) / 1000,
        imposedKnM2: load.imposedKPa,
        mark: `${stair.mark} landing ${index + 1}`,
        levelId: stair.levelId,
        polygon,
        openings: [],
        top,
        beams: nearInPlan(beamsUnder(beams, top - thickness, top), polygon, toMm(stairSizes(source, stair).stringerDepth)),
      });
    });
  }
  return surfaces;
}

function footprintsOf(units: ModelUnits): Array<{ id: string; footprint: Footprint }> {
  const { building, toMm, elevationMm } = units;
  const footprints: Array<{ id: string; footprint: Footprint }> = [];
  for (const equipment of elementsOf(building, 'equipment')) {
    footprints.push({
      id: equipment.id,
      footprint: {
        center: toPoint2(equipment.location, toMm),
        size: [toMm(equipment.size[0]), toMm(equipment.size[1])],
        angle: equipment.angle,
        base: elevationMm(equipment.levelId),
      },
    });
  }
  return footprints;
}

function applyFloors(surfaces: ReadonlyArray<Surface>, footprints: ReadonlyArray<Footprint>, warnings: string[]): FloorLoadReport[] {
  return surfaces.map((surface): FloorLoadReport => {
    const { centres, area } = rasterCells(surface);
    const report = {
      slabId: surface.slabId,
      kind: surface.kind,
      imposedKnM2: surface.imposedKnM2,
      selfWeightKnM2: surface.selfWeightKnM2,
      mark: surface.mark,
      levelId: surface.levelId,
    };
    if (surface.beams.length === 0 || centres.length === 0) {
      warnings.push(
        `${surface.kind === 'grating' ? 'grating panel' : surface.kind === 'landing' ? 'stair landing' : 'floor slab'} ${surface.mark} (${surface.levelId}) has no steel beam at its level: its load is not carried by any member`,
      );
      return { ...report, areaM2: area, deadKn: 0, imposedKn: 0, supportingBeams: 0 };
    }
    const standing = footprints.filter((footprint) => Math.abs(footprint.base - surface.top) <= STAND_ON_TOLERANCE);
    const cellArea = area / centres.length;
    let deadKn = 0;
    let imposedKn = 0;
    for (const centre of centres) {
      const occupied = surface.kind !== 'landing' && standing.some((footprint) => insideFootprint(centre, footprint));
      const dead = surface.deadKnM2 * cellArea;
      const imposed = occupied ? 0 : surface.imposedKnM2 * cellArea;
      bear(centre, surface.beams, dead, imposed, true);
      deadKn += dead;
      imposedKn += imposed;
    }
    const supporting = new Set(surface.beams.filter((beam) => beam.floorSupport).map((beam) => beam.bar.id));
    return { ...report, areaM2: area, deadKn, imposedKn, supportingBeams: supporting.size };
  });
}

function applyEquipment(
  units: ModelUnits,
  surfaces: ReadonlyArray<Surface>,
  beams: ReadonlyArray<BeamLoads>,
  warnings: string[],
): EquipmentLoadReport[] {
  const reports: EquipmentLoadReport[] = [];
  const located = footprintsOf(units);
  for (const { id, footprint } of located) {
    const equipment = units.building.elements[id];
    if (equipment?.category !== 'equipment') continue;
    const weightKn = (Math.max(0, equipment.weight) * GRAVITY) / 1000;
    const [length, width] = footprint.size;
    const cell = clamp(Math.min(length / 4, width / 4), 5, 100);
    const nu = clamp(Math.ceil(length / cell), 1, 300);
    const nv = clamp(Math.ceil(width / cell), 1, 300);
    const onBeams = beamsUnder(beams, footprint.base - 1, footprint.base);
    const share = weightKn / (nu * nv);
    let carried = 0;
    let viaFloor = 0;
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const u = -length / 2 + ((i + 0.5) * length) / nu;
        const v = -width / 2 + ((j + 0.5) * width) / nv;
        const point: Point2 = planPoint(footprint.center, footprint.angle, [u, v]);
        const surface = surfaces.find(
          (candidate) =>
            Math.abs(candidate.top - footprint.base) <= STAND_ON_TOLERANCE && candidate.beams.length > 0 && insidePlan(point, candidate),
        );
        const target = surface?.beams ?? onBeams;
        if (target.length === 0) continue;
        bear(point, target, share, 0, false);
        carried += share;
        if (surface) viaFloor += share;
      }
    }
    const support = carried === 0 ? 'grade' : viaFloor === carried ? 'floor' : viaFloor === 0 ? 'beams' : 'mixed';
    if (weightKn > 0 && carried < weightKn * 0.999) {
      warnings.push(
        carried === 0
          ? `equipment ${equipment.mark} (${equipment.name}) stands on grade: no steel beam or floor at its base, its ${round(weightKn, 1)} kN is not carried by the structure`
          : `equipment ${equipment.mark} (${equipment.name}): ${round(weightKn - carried, 1)} kN of ${round(weightKn, 1)} kN stand outside the floor / beams and are not carried`,
      );
    }
    reports.push({
      id,
      mark: equipment.mark,
      name: equipment.name,
      levelId: equipment.levelId,
      weightKg: equipment.weight,
      carriedKn: carried,
      support,
    });
  }
  return reports;
}

/**
 * Deposit floor dead / imposed load and equipment weight on the beams.
 * @invariant carried equipment weight = weight × share of its footprint cells over a floor or beams
 */
export function applyAreaLoads(units: ModelUnits, beams: ReadonlyArray<BeamLoads>, params: AreaLoadParams): AreaLoadResult {
  const warnings: string[] = [];
  const surfaces = surfacesOf(units, beams, params, warnings);
  const floors = applyFloors(
    surfaces,
    footprintsOf(units).map((entry) => entry.footprint),
    warnings,
  );
  const equipment = applyEquipment(units, surfaces, beams, warnings);
  return { floors, equipment, warnings };
}
