/**
 * `doc.systems.materialHandling` (gap 12 S3P-CIV-03): belt conveyors and transfer chutes. A conveyor record keeps its inputs (path sections, belt, idlers, pulleys, drive, material);
 * the path, the loaded cross-section, the capacity, the head trajectory and the bodies are derived whenever read, so a revised conveyor re-derives its chutes.
 */

import type { CadDocument } from '@core/model/types';

/** Belt widths of ISO 251 and of the CEMA series (inches converted to mm), mm. */
export const ISO_BELT_WIDTHS_MM = [300, 400, 500, 650, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400] as const;
export const CEMA_BELT_WIDTHS_MM = [457, 610, 762, 914, 1067, 1219, 1372, 1524, 1829, 2134, 2438] as const;
export const BELT_WIDTHS_MM: readonly number[] = [...ISO_BELT_WIDTHS_MM, ...CEMA_BELT_WIDTHS_MM].sort((a, b) => a - b);

/** Troughing angles of the 3-roll idler set, degrees (0 = flat belt). */
export const TROUGH_ANGLES_DEG = [0, 20, 25, 30, 35, 45] as const;

export interface MaterialRow {
  readonly key: string;
  readonly description: string;
  readonly densityKgM3: number;
  /** Surcharge angle of the load on the moving belt (ISO 5048), degrees. */
  readonly surchargeDeg: number;
  /** Maximum conveying inclination, degrees. */
  readonly maxInclineDeg: number;
}

/** Named project defaults of common bulk materials (replace with the project's material data: `densityKgM3` and `surchargeDeg` of the conveyor override a row). */
export const MATERIALS: readonly MaterialRow[] = [
  { key: 'coal', description: 'run-of-mine coal', densityKgM3: 800, surchargeDeg: 25, maxInclineDeg: 16 },
  { key: 'iron_ore', description: 'iron ore, crushed', densityKgM3: 2100, surchargeDeg: 20, maxInclineDeg: 18 },
  { key: 'limestone', description: 'crushed limestone', densityKgM3: 1500, surchargeDeg: 20, maxInclineDeg: 18 },
  { key: 'gravel', description: 'gravel, screened', densityKgM3: 1700, surchargeDeg: 20, maxInclineDeg: 18 },
  { key: 'sand', description: 'dry sand', densityKgM3: 1600, surchargeDeg: 15, maxInclineDeg: 16 },
  { key: 'grain', description: 'wheat and other grain', densityKgM3: 770, surchargeDeg: 10, maxInclineDeg: 15 },
];
export const MATERIAL_KEYS = MATERIALS.map((row) => row.key) as [string, ...string[]];
export const materialRow = (key: string): MaterialRow | undefined => MATERIALS.find((row) => row.key === key);

/** Bounds of the inputs (commands and load): they keep the derived geometry (idler stations, path samples) finite and small. */
export const LIMITS = {
  carryPitchMm: [300, 6000],
  returnPitchMm: [1000, 10000],
  speedMs: [0.1, 12],
  pulleyMm: [100, 5000],
  maxPathMm: 5_000_000,
  maxRadiusMm: 1e8,
  maxCurveDeg: 180,
  maxSlopeDeg: 89,
  maxCoordinateMm: 1e9,
  maxDriveKw: 1e5,
  maxTph: 1e6,
  maxTensionN: 1e9,
} as const;

export type CurveKind = 'convex' | 'concave';

export type ConveyorSection =
  | { readonly kind: 'straight'; readonly lengthMm: number }
  | { readonly kind: 'curve'; readonly curve: CurveKind; readonly radiusMm: number; readonly angleDeg: number };

export interface ConveyorRecord {
  readonly id: string;
  readonly mark: string;
  /** Tail pulley carry point: the top of the belt where the first section starts, mm. */
  readonly origin: readonly [number, number, number];
  /** Plan direction of travel, degrees counter-clockwise from +X. */
  readonly headingDeg: number;
  /** Slope of the first section, degrees above horizontal (negative = downhill). */
  readonly startSlopeDeg: number;
  readonly sections: readonly ConveyorSection[];
  readonly beltWidthMm: number;
  readonly troughDeg: number;
  readonly idlerSpacingMm: number;
  readonly returnIdlerSpacingMm: number;
  readonly headPulleyDiameterMm: number;
  readonly tailPulleyDiameterMm: number;
  readonly beltSpeedMs: number;
  readonly material: string;
  readonly densityKgM3: number;
  readonly surchargeDeg: number;
  readonly driveKw: number;
  /** Design throughput the capacity must reach, t/h. */
  readonly requiredTph?: number;
  /** Belt tension at the curves, N (the concave radius check); absent = not checked. */
  readonly tensionN?: number;
}

export interface ChuteRecord {
  readonly id: string;
  readonly mark: string;
  /** Conveyor whose head discharges into the chute. */
  readonly fromConveyor: string;
  /** Receiving conveyor and the distance along its path where the stream lands, mm; or a point (bin, hopper), mm. */
  readonly to: { readonly conveyor: string; readonly alongMm: number } | { readonly point: readonly [number, number, number] };
  /** Width of the chute section, mm (default: the discharging belt width + 100). */
  readonly widthMm: number;
  readonly depthMm: number;
  readonly maxDropMm: number;
  readonly maxImpactDeg: number;
}

export interface MaterialHandlingSlice {
  readonly version: 1;
  readonly conveyors: Readonly<Record<string, ConveyorRecord>>;
  readonly conveyorOrder: readonly string[];
  readonly chutes: Readonly<Record<string, ChuteRecord>>;
  readonly chuteOrder: readonly string[];
}

export const EMPTY_MATERIAL_HANDLING: MaterialHandlingSlice = { version: 1, conveyors: {}, conveyorOrder: [], chutes: {}, chuteOrder: [] };

export const getMaterialHandling = (doc: Pick<CadDocument, 'systems'>): MaterialHandlingSlice =>
  doc.systems?.materialHandling ?? EMPTY_MATERIAL_HANDLING;

export const withMaterialHandling = (doc: CadDocument, materialHandling: MaterialHandlingSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, materialHandling },
});

/** Length of the path of `sections`, mm (straights plus arcs), without building it. */
export const sectionsLengthMm = (sections: readonly ConveyorSection[]): number =>
  sections.reduce(
    (sum, section) => sum + (section.kind === 'straight' ? section.lengthMm : (section.radiusMm * section.angleDeg * Math.PI) / 180),
    0,
  );

export const conveyorsOf = (slice: MaterialHandlingSlice): ConveyorRecord[] =>
  slice.conveyorOrder.flatMap((id) => (Object.hasOwn(slice.conveyors, id) ? [slice.conveyors[id] as ConveyorRecord] : []));
export const chutesOf = (slice: MaterialHandlingSlice): ChuteRecord[] =>
  slice.chuteOrder.flatMap((id) => (Object.hasOwn(slice.chutes, id) ? [slice.chutes[id] as ChuteRecord] : []));
