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

/** One row of a ship frame table: frames from `fromFrame` on are `spacingMm` apart (until the next row). */
export interface ShipSpacing {
  readonly fromFrame: number;
  readonly spacingMm: number;
}

export interface ShipAxes {
  /** Ship x increases toward the bow (world +X, `forward`) or the stern (`aft`). */
  readonly x: 'forward' | 'aft';
  /** Ship y increases to port (world +Y when x is forward, `port`) or starboard. */
  readonly y: 'port' | 'starboard';
  readonly z: 'up' | 'down';
}

/** Ship frame table (TR-SVC-13): frame n sits at ship x = position(n) from the aft perpendicular at `origin` (world mm); ship axes map to world through `axes` and `rotationDegCcw` about +Z. */
export interface ShipFrames {
  readonly id: string;
  readonly name: string;
  readonly origin: Vec3;
  readonly rotationDegCcw: number;
  readonly axes: ShipAxes;
  readonly spacing: readonly ShipSpacing[];
  /** Frame label prefix: frame 50 is `${prefix}50`. */
  readonly prefix: string;
}

export type AlignmentSegment =
  | { readonly kind: 'line'; readonly length: number }
  | { readonly kind: 'arc'; readonly length: number; readonly radius: number; readonly turn: 'left' | 'right' };

/** Station / offset frame (TR-SVC-13): own geometry (start, azimuth clockwise from +Y, segments, then a tangent straight) or a civil alignment by id. Station and offset in mm, offset positive to the right of travel. */
export interface AlignmentFrame {
  readonly id: string;
  readonly name: string;
  readonly start: Vec2;
  readonly startStation: number;
  readonly azimuthDeg: number;
  readonly segments: readonly AlignmentSegment[];
  /** Id of a civil alignment object: its geometry replaces start / azimuth / segments, and follows its edits. */
  readonly civilAlignment?: string;
}

/** IfcMapConversion (TR-SVC-13): local mm -> map metres; E, N, H of the local origin in the map CRS, the local X axis as a unit vector in the map, `scale` the extra factor over the mm -> m unit change (grid / ground factor). */
export interface MapConversion {
  readonly eastings: number;
  readonly northings: number;
  readonly height: number;
  readonly xAxisAbscissa: number;
  readonly xAxisOrdinate: number;
  readonly scale: number;
  readonly epsg?: number;
  readonly crsName?: string;
}

/** Most lines / circles of one radial grid (commands, import and load validation). */
export const MAX_RADIAL_LINES = 720;

export interface CoordinatesSlice {
  readonly version: 1;
  readonly systems: Readonly<Record<string, CoordinateSystem>>;
  readonly systemOrder: readonly string[];
  readonly planes: Readonly<Record<string, ElevationPlane>>;
  readonly planeOrder: readonly string[];
  readonly grids: Readonly<Record<string, RadialGrid>>;
  readonly gridOrder: readonly string[];
  /** Ship frame tables (absent in older documents). */
  readonly ships?: Readonly<Record<string, ShipFrames>>;
  readonly shipOrder?: readonly string[];
  /** Alignment frames (absent in older documents). */
  readonly alignments?: Readonly<Record<string, AlignmentFrame>>;
  readonly alignmentOrder?: readonly string[];
  /** The explicit map conversion; the frame named "map". Without it the site CRS of the document (`set_site_crs`) is the map conversion. */
  readonly map?: MapConversion;
  /** Id of the active frame (a system, ship, alignment id, or "map"): the frame placement commands read coordinates in. Absent = world. */
  readonly active?: string;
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

/** Reserved frame name / id of the map conversion. */
export const MAP_FRAME = 'map';

/** `frame: "world"` on a command bypasses the active frame; a frame cannot take this name. */
export const WORLD_FRAME = 'world';
