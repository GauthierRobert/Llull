/** `doc.systems.coordinates` (systems 03 SVC, gap 12 S3P-M6, TR-S3P-09): named local coordinate systems, elevation planes and radial grids. All lengths in mm. */

import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';

/** A local plant coordinate system: origin in world mm, rotation about +Z (counter-clockwise, degrees), and the labels of its three axes. */
export interface CoordinateSystem {
  readonly id: string;
  readonly name: string;
  readonly origin: Vec3;
  readonly rotationDegCcw: number;
  readonly axisNames: readonly [string, string, string];
}

/** A horizontal plane at `elevationMm` above the origin height of `system` (world elevation when no system). */
export interface ElevationPlane {
  readonly id: string;
  readonly name: string;
  readonly elevationMm: number;
  readonly system?: string;
}

/** A radial grid: lines at `anglesDeg` (from the +X axis of `system`, counter-clockwise) and circles of `radiiMm` around `centre` (in `system`). */
export interface RadialGrid {
  readonly id: string;
  readonly name: string;
  readonly centre: Vec2;
  readonly anglesDeg: readonly number[];
  readonly radiiMm: readonly number[];
  /** One label per angle (same order), e.g. "A", "B". */
  readonly labels?: readonly string[];
  readonly system?: string;
}

export interface CoordinatesSlice {
  readonly version: 1;
  readonly systems: Readonly<Record<string, CoordinateSystem>>;
  readonly systemOrder: readonly string[];
  readonly planes: Readonly<Record<string, ElevationPlane>>;
  readonly planeOrder: readonly string[];
  readonly grids: Readonly<Record<string, RadialGrid>>;
  readonly gridOrder: readonly string[];
}

export const DEFAULT_AXIS_NAMES: readonly [string, string, string] = ['E', 'N', 'EL'];

export const EMPTY_COORDINATES: CoordinatesSlice = {
  version: 1,
  systems: {},
  systemOrder: [],
  planes: {},
  planeOrder: [],
  grids: {},
  gridOrder: [],
};

export const getCoordinates = (doc: Pick<CadDocument, 'systems'>): CoordinatesSlice => doc.systems?.coordinates ?? EMPTY_COORDINATES;

export const withCoordinates = (doc: CadDocument, coordinates: CoordinatesSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, coordinates },
});

/** The record whose id or (unique) name is `reference`; id wins. */
export function findNamed<T extends { readonly id: string; readonly name: string }>(
  records: Readonly<Record<string, T>>,
  order: readonly string[],
  reference: string,
): T | undefined {
  if (Object.hasOwn(records, reference)) return records[reference];
  for (const id of order) {
    const record = records[id];
    if (record?.name === reference) return record;
  }
  return undefined;
}
