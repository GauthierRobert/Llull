/**
 * The loads of the analysis model (S3P-M11, FR-S3P-19): what check_steel_members already derives for every floor beam (self weight, floor slabs, equipment, pipes, cable trays, steel-stair
 * landings: line pieces and point loads), the self weight of the other members, and a wind load that is a project input (pressure x width on every column). Cases G permanent, Q imposed,
 * W wind; EN 1990 combinations. Units: N, mm; downward = negative GZ.
 */

import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { analyseSteelStructure } from '../../../industrial/steelDesign/steelStructureAnalysis';
import { selfWeightPerMetre, type SteelBar } from '../../../industrial/steelDesign/steelMemberBars';
import { emptyWeightKg } from '../../equipment/commands/emptyWeight';
import type { BeamLoads } from '../../../industrial/steelDesign/steelBeamLoads';

export interface LoadOptions {
  /** kN/m2 permanent / imposed on floors, kg/m3 of pipe contents, kg/m of cable tray: the inputs (and defaults) of check_steel_members. */
  readonly floorDeadLoad: number;
  readonly slabSelfWeight: boolean;
  readonly imposedLoad: number;
  readonly pipeContentDensity: number;
  readonly cableTrayWeight: number;
  /** ψ0 of the imposed load in the wind combinations (default 0.7; storage, category E, is 1.0). */
  readonly imposedPsi0?: number | undefined;
  /** Wind as a project input: pressure kPa over `widthMm` of tributary width on every column, in a global horizontal direction. */
  readonly wind?: { readonly pressureKPa: number; readonly widthMm: number; readonly direction: '+X' | '-X' | '+Y' | '-Y' } | undefined;
}

/** G permanent, E the same with equipment and pipes empty (only what may be credited against wind), Q imposed, W wind. */
type SamCase = 'G' | 'E' | 'Q' | 'W';

export interface SamLoad {
  readonly caseId: SamCase;
  /** The exported member (a split member `<id>/<k>`). */
  readonly member: string;
  readonly kind: 'udl' | 'point';
  readonly direction: 'GX' | 'GY' | 'GZ';
  /** N/mm (udl) or N (point). */
  readonly value: number;
  /** udl over part of the member: mm from its first node (absent = the whole member); point: mm from its first node. */
  readonly fromMm?: number;
  readonly toMm?: number;
  readonly atMm?: number;
}

export interface SamCombination {
  readonly id: string;
  readonly terms: ReadonlyArray<{ readonly caseId: SamCase; readonly factor: number }>;
}

/** A piece of the exported member: its parent bar and the span of the parent it covers, mm. */
export interface Segment {
  readonly id: string;
  readonly parent: string;
  readonly startMm: number;
  readonly endMm: number;
}

/** ψ0 of the imposed load when the project gives none (EN 1990 table A1.1: categories A-D 0.7; storage, category E, is 1.0). */
export const DEFAULT_IMPOSED_PSI0 = 0.7;
/** ψ0 of wind on buildings (EN 1990 table A1.1). */
const WIND_PSI0 = 0.6;
const round = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * EN 1990 (6.10) sets, ψ0 of the imposed load `imposedPsi0` (default 0.7): ULS1 1.35 G + 1.5 Q; with wind ULS2 1.35 G + 1.5 W + 1.5 ψ0,Q Q (wind leading), ULS3 1.35 G + 1.5 Q + 1.5 ψ0,w W
 * (ψ0,w = 0.6, imposed leading), ULS4 1.0 G + 1.5 W (γG,inf: uplift and overturning; 1.0 E when `withEmpty`: the contents of equipment and pipes are never credited); SLS1 G + Q, and with wind SLS2 G + W + ψ0,Q Q, SLS3 G + Q + 0.6 W (characteristic).
 */
export function combinations(withWind: boolean, imposedPsi0: number = DEFAULT_IMPOSED_PSI0, withEmpty = false): SamCombination[] {
  const term = (caseId: SamCase, factor: number): { caseId: SamCase; factor: number } => ({ caseId, factor: round(factor) });
  const base: SamCombination[] = [
    { id: 'ULS1', terms: [term('G', 1.35), term('Q', 1.5)] },
    { id: 'SLS1', terms: [term('G', 1), term('Q', 1)] },
  ];
  if (!withWind) return base;
  return [
    base[0] as SamCombination,
    { id: 'ULS2', terms: [term('G', 1.35), term('W', 1.5), term('Q', 1.5 * imposedPsi0)] },
    { id: 'ULS3', terms: [term('G', 1.35), term('Q', 1.5), term('W', 1.5 * WIND_PSI0)] },
    { id: 'ULS4', terms: [term(withEmpty ? 'E' : 'G', 1), term('W', 1.5)] },
    base[1] as SamCombination,
    { id: 'SLS2', terms: [term('G', 1), term('W', 1), term('Q', imposedPsi0)] },
    { id: 'SLS3', terms: [term('G', 1), term('Q', 1), term('W', WIND_PSI0)] },
  ];
}

const clip = (from: number, to: number, start: number, end: number): [number, number] | null => {
  const [lo, hi] = [Math.max(from, start), Math.min(to, end)];
  return hi - lo > 1e-6 ? [lo, hi] : null;
};

/** The line pieces with neighbouring pieces of equal load joined (the area loads are collected in 100 mm bins). */
function mergedPieces(pieces: BeamLoads['pieces']): BeamLoads['pieces'] {
  const sorted = [...pieces].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: BeamLoads['pieces'][number][] = [];
  for (const piece of sorted) {
    const last = merged[merged.length - 1];
    if (
      last !== undefined &&
      Math.abs(last.to - piece.from) < 1e-9 &&
      Math.abs(last.permanent - piece.permanent) < 1e-9 &&
      Math.abs(last.imposed - piece.imposed) < 1e-9
    )
      merged[merged.length - 1] = { ...last, to: piece.to };
    else merged.push(piece);
  }
  return merged;
}

function beamLoadsOf(beam: BeamLoads, segment: Segment, last: boolean): SamLoad[] {
  const found: SamLoad[] = [];
  for (const piece of mergedPieces(beam.pieces)) {
    const span = clip(piece.from * 1000, piece.to * 1000, segment.startMm, segment.endMm);
    if (span === null) continue;
    const partial = span[0] > segment.startMm + 1e-6 || span[1] < segment.endMm - 1e-6;
    const range = partial ? { fromMm: span[0] - segment.startMm, toMm: span[1] - segment.startMm } : {};
    if (piece.permanent !== 0)
      found.push({ caseId: 'G', member: segment.id, kind: 'udl', direction: 'GZ', value: -piece.permanent, ...range });
    if (piece.imposed !== 0) found.push({ caseId: 'Q', member: segment.id, kind: 'udl', direction: 'GZ', value: -piece.imposed, ...range });
  }
  for (const point of beam.points) {
    if (point.transferred === true) continue;
    const at = point.at * 1000;
    if (at < segment.startMm - 1e-6 || at > segment.endMm + 1e-6 || (!last && at >= segment.endMm - 1e-6)) continue;
    if (point.permanent !== 0)
      found.push({
        caseId: 'G',
        member: segment.id,
        kind: 'point',
        direction: 'GZ',
        value: -point.permanent * 1000,
        atMm: at - segment.startMm,
      });
    if (point.imposed !== 0)
      found.push({
        caseId: 'Q',
        member: segment.id,
        kind: 'point',
        direction: 'GZ',
        value: -point.imposed * 1000,
        atMm: at - segment.startMm,
      });
  }
  return found;
}

/** `doc` with every equipment at its empty weight (0 when it only has an operating weight: those marks are `unknown`). */
function emptied(doc: CadDocument): { readonly doc: CadDocument; readonly unknown: readonly string[] } {
  const building = doc.building;
  if (building === undefined) return { doc, unknown: [] };
  const unknown: string[] = [];
  const elements = Object.fromEntries(
    Object.entries(building.elements).map(([id, element]) => {
      if (element.category !== 'equipment' || !(element.weight > 0)) return [id, element];
      const empty = emptyWeightKg(doc, element);
      if (empty === null) unknown.push(element.mark);
      return [id, { ...element, weight: Math.min(empty ?? 0, element.weight) }];
    }),
  );
  return { doc: { ...doc, building: { ...building, elements } }, unknown };
}

/**
 * The load records of `segments` (the exported members in order). Floor beams take everything check_steel_members derived for them (their self weight is its first piece), every other
 * member its self weight, columns the wind when given.
 */
export function loadsOf(
  doc: CadDocument,
  bars: readonly SteelBar[],
  segments: readonly Segment[],
  options: LoadOptions,
): { readonly loads: SamLoad[]; readonly warnings: readonly string[]; readonly withEmpty: boolean } {
  const analysis = analyseSteelStructure(doc, {
    floorDeadLoad: options.floorDeadLoad,
    slabSelfWeight: options.slabSelfWeight,
    imposedLoad: options.imposedLoad,
    pipeContentDensity: options.pipeContentDensity,
    cableTrayWeight: options.cableTrayWeight,
    notionalFactor: 0.005,
    deflectionRatio: 250,
    swayRatio: 300,
  });
  const beams = new Map(analysis.beamLoads.map((beam) => [beam.bar.id, beam]));
  const barById = new Map(bars.map((bar) => [bar.id, bar]));
  const found: SamLoad[] = [];
  segments.forEach((segment, index) => {
    const bar = barById.get(segment.parent);
    if (bar === undefined) return;
    const beam = beams.get(bar.id);
    const last = segments[index + 1]?.parent !== segment.parent;
    if (beam !== undefined) appendAll(found, beamLoadsOf(beam, segment, last));
    else if (bar.profile !== null)
      found.push({
        caseId: 'G',
        member: segment.id,
        kind: 'udl',
        direction: 'GZ',
        value: -selfWeightPerMetre(bar.profile, bar.fireproofingKgPerM ?? 0),
      });
    const wind = options.wind;
    if (wind !== undefined && bar.role === 'column') {
      const sign = wind.direction.startsWith('-') ? -1 : 1;
      found.push({
        caseId: 'W',
        member: segment.id,
        kind: 'udl',
        direction: wind.direction.endsWith('X') ? 'GX' : 'GY',
        value: (sign * wind.pressureKPa * wind.widthMm) / 1000,
      });
    }
  });
  if (options.wind === undefined) return { loads: found, warnings: analysis.areaWarnings, withEmpty: false };
  const { doc: dry, unknown } = emptied(doc);
  const permanent = found.filter((load) => load.caseId === 'G');
  const empty = loadsOf(dry, bars, segments, { ...options, wind: undefined, pipeContentDensity: 0 }).loads.filter(
    (load) => load.caseId === 'G',
  );
  if (JSON.stringify(empty) === JSON.stringify(permanent)) return { loads: found, warnings: analysis.areaWarnings, withEmpty: false };
  appendAll(
    found,
    empty.map((load) => ({ ...load, caseId: 'E' as const })),
  );
  const warnings = [
    ...analysis.areaWarnings,
    ...(unknown.length === 0 ? [] : [`no empty weight is known for ${unknown.join(', ')}: case E (ULS4, uplift) credits none of it`]),
  ];
  return { loads: found, warnings, withEmpty: true };
}
