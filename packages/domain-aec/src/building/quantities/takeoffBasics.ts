import type { CadDocument } from '@core/model/types';
import type { BimCategory, BuildingElement, BuildingModel, CurvedWallElement, WallElement } from '@aec/building/types';
import { polygonArea } from '@lib/polygon';
import { toMetres } from '@core/model/units';
import { round } from '../../shared/numeric';
import { builtExtent, openingsOf } from '../geometry/wallGeometry';
import { stairConcreteVolume } from '../geometry/stairGeometry';

/** Category of a takeoff line (cost wildcards `<category>.*.<unit>`): a building category, or the own category of an object the plugins register (ducts, raceway, cables, excavation, provisions, markers, instruments), so a building rate never prices them. */
export type TakeoffCategory =
  | BimCategory
  | 'duct'
  | 'raceway'
  | 'cable'
  | 'excavation'
  | 'provision'
  | 'conveyor'
  | 'cableMarker'
  | 'instrument';

type TakeoffUnit = 'm' | 'm2' | 'm3' | 'ea' | 'kg';

export interface TakeoffLine {
  /** Stable rate key "<group>.<material>.<unit>", e.g. "wall.concrete.m3", "slab-roof.concrete.m2". */
  readonly key: string;
  /** Category, refined by role for slabs: "slab-floor" | "slab-roof" | "slab-foundation". */
  readonly group: string;
  readonly category: TakeoffCategory;
  readonly material: string;
  readonly description: string;
  readonly unit: TakeoffUnit;
  readonly quantity: number;
}

interface Scale {
  readonly length: (value: number) => number;
  readonly area: (value: number) => number;
  readonly volume: (value: number) => number;
}

export function scaleFor(doc: CadDocument): Scale {
  const metres = toMetres(doc, 1);
  return {
    length: (value) => value * metres,
    area: (value) => value * metres * metres,
    volume: (value) => value * metres * metres * metres,
  };
}

type WallQuantities = { readonly length: number; readonly netArea: number; readonly volume: number };

/** Built body (joints applied) in document units: length, net one-face area, volume. */
export function wallQuantities(building: BuildingModel, wall: WallElement | CurvedWallElement): WallQuantities {
  const extent = builtExtent(building, wall);
  const length = extent.end - extent.start;
  const openingArea = openingsOf(building, wall.id).reduce((sum, opening) => sum + opening.width * opening.height, 0);
  const netArea = length * wall.height - openingArea;
  return { length, netArea, volume: netArea * wall.thickness };
}

/** Slab plan area minus its openings (document units²). */
export function slabNetArea(slab: Extract<BuildingElement, { category: 'slab' }>): number {
  return (slab.openings ?? []).reduce((area, opening) => area - polygonArea(opening), polygonArea(slab.boundary));
}

export function columnSectionArea(column: Extract<BuildingElement, { category: 'column' }>): number {
  return column.shape === 'circular' ? Math.PI * (column.width / 2) ** 2 : column.width * column.depth;
}

export function stairVolume(stair: Extract<BuildingElement, { category: 'stair' }>): number {
  return stairConcreteVolume(stair);
}

const REBAR_KG_PER_M3 = 7850;

const REBAR_LAP_FACTOR = 1.1;

/** Mass (kg) of a footing's two-way bottom mat incl. 10% laps; 0 when unreinforced. */
export function footingRebarMass(footing: Extract<BuildingElement, { category: 'footing' }>, scale: Scale): number {
  const { reinforcement } = footing;
  if (!reinforcement) return 0;
  const [diameter, spacing, cover, width, length] = [
    reinforcement.barDiameter,
    reinforcement.spacing,
    reinforcement.cover,
    footing.width,
    footing.length,
  ].map(scale.length) as [number, number, number, number, number];
  const barLength = (extent: number): number => Math.max(0, extent - 2 * cover);
  const barCount = (extent: number): number => Math.max(0, Math.floor((extent - 2 * cover) / spacing) + 1);
  const total = barCount(length) * barLength(width) + barCount(width) * barLength(length);
  return total * ((Math.PI * diameter ** 2) / 4) * REBAR_KG_PER_M3 * REBAR_LAP_FACTOR;
}

export class TakeoffAccumulator {
  private readonly lines = new Map<string, TakeoffLine>();

  /** Adds `quantity` per `[unit, what, quantity]` row; each line is described "<label> — <what>". */
  add(
    category: TakeoffCategory,
    material: string,
    label: string,
    rows: ReadonlyArray<readonly [unit: TakeoffUnit, what: string, quantity: number]>,
    group: string = category,
  ): void {
    for (const [unit, what, quantity] of rows) {
      const key = `${group}.${material}.${unit}`;
      const existing = this.lines.get(key);
      this.lines.set(key, {
        key,
        group,
        category,
        material,
        unit,
        description: existing?.description ?? `${label} — ${what}`,
        quantity: (existing?.quantity ?? 0) + quantity,
      });
    }
  }

  result(): TakeoffLine[] {
    return [...this.lines.values()].map((line) => ({ ...line, quantity: round(line.quantity, 3) }));
  }
}
