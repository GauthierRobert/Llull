/**
 * Civil / site-engineering model (survey, terrain, earthworks, roads, drainage): the constructive definition the civil plugin evaluates
 * into ordinary entities. Lengths and elevations are in document units; slopes are ratios (horizontal per 1 vertical for side slopes).
 */

import type { Vec2, Vec3 } from '@core/model/vectors';

export const CIVIL_CATEGORIES = ['pointGroup', 'surface', 'platform', 'alignment', 'manhole', 'pipe', 'trench'] as const;

export type CivilCategory = (typeof CIVIL_CATEGORIES)[number];

interface CivilObjectBase {
  readonly id: string;
  readonly category: CivilCategory;
  readonly name: string;
  /** Entities evaluated from this object (`<id>:<part>`); rewritten by every regeneration. */
  readonly entityIds: readonly string[];
}

export interface SurveyPoint {
  /** Point number / name from the survey file, e.g. "1001". */
  readonly number: string;
  /** Easting, northing, elevation. */
  readonly position: Vec3;
  /** Field code, e.g. "TOPO", "EP" (edge of pavement), "TREE". */
  readonly code?: string;
}

export interface PointGroupObject extends CivilObjectBase {
  readonly category: 'pointGroup';
  readonly points: readonly SurveyPoint[];
}

/** Existing-ground TIN built from point groups (+ loose points), clipped to an optional boundary. */
export interface SurfaceObject extends CivilObjectBase {
  readonly category: 'surface';
  readonly pointGroupIds: readonly string[];
  readonly extraPoints: readonly Vec3[];
  /** Outer boundary in plan; triangles whose centroid lies outside are dropped. */
  readonly boundary?: readonly Vec2[];
  /** Triangles with a longer plan edge are dropped (concave hulls). */
  readonly maxEdgeLength?: number;
  /** Minor contour interval (document units). */
  readonly contourInterval: number;
  /** Every n-th contour is a major (labelled) contour. */
  readonly majorEvery: number;
}

/** Flat building pad / platform graded into a surface with cut and fill side slopes. */
export interface PlatformObject extends CivilObjectBase {
  readonly category: 'platform';
  readonly surfaceId: string;
  /** Closed pad outline in plan (counter-clockwise). */
  readonly boundary: readonly Vec2[];
  readonly elevation: number;
  /** Cut batter, horizontal per 1 vertical (e.g. 1.5 for 1.5H:1V). */
  readonly cutSlope: number;
  /** Fill batter, horizontal per 1 vertical. */
  readonly fillSlope: number;
}

/** Vertical point of intersection of the design profile. */
export interface ProfilePvi {
  readonly station: number;
  readonly elevation: number;
  /** Symmetric parabolic vertical curve length centred on the PVI (0 = grade break). */
  readonly curveLength: number;
}

/** Symmetric road template applied along an alignment. */
export interface RoadSection {
  /** Carriageway width each side of the centreline. */
  readonly laneWidth: number;
  /** Paved / unpaved shoulder width each side. */
  readonly shoulderWidth: number;
  /** Crossfall from the centreline, positive = falls away (e.g. 0.025 = 2.5 %). */
  readonly crossfall: number;
  /** Cut batter, horizontal per 1 vertical. */
  readonly cutSlope: number;
  /** Fill batter, horizontal per 1 vertical. */
  readonly fillSlope: number;
}

/** Road / channel centreline: tangents through PIs with circular curves, profile and template. */
export interface AlignmentObject extends CivilObjectBase {
  readonly category: 'alignment';
  /** Points of intersection in plan (start, interior PIs, end). */
  readonly points: readonly Vec2[];
  /** Circular curve radius per interior PI (0 = no curve). Length = points.length - 2. */
  readonly radii: readonly number[];
  /**
   * Clothoid transition length on each side of the circular curve per interior PI (0 = none). Same length as `radii`; absent = no spirals.
   */
  readonly spirals?: readonly number[];
  readonly startStation: number;
  /** Station tick / cross-section interval (document units). */
  readonly stationInterval: number;
  /** Existing-ground surface sampled for the long section and earthworks. */
  readonly surfaceId?: string;
  /** Design profile (sorted by station); empty = none. */
  readonly profile: readonly ProfilePvi[];
  readonly section?: RoadSection;
  /** Superelevation design: full-rate banking on curves, rotated about the centreline. */
  readonly superelevation?: {
    /** Full superelevation rate on circular curves (ratio, e.g. 0.07). */
    readonly maxRate: number;
    /** Runoff length per curve end; default the spiral length or a 0.5 % relative gradient. */
    readonly runoffLength?: number;
  };
}

/** Drainage structure (manhole / inspection chamber / outfall). */
export interface ManholeObject extends CivilObjectBase {
  readonly category: 'manhole';
  readonly position: Vec2;
  readonly rimElevation: number;
  readonly invertElevation: number;
  /** Chamber internal diameter. */
  readonly diameter: number;
  /** Contributing catchment (rational method), when any. */
  readonly catchment?: {
    /** Catchment area in hectares. */
    readonly areaHa: number;
    /** Runoff coefficient C (0–1). */
    readonly runoffCoefficient: number;
  };
  /** Additional point inflow (litres per second), e.g. foul flow. */
  readonly inflow?: number;
  /** Inlet (entry) time in minutes for the time of concentration; default 5. */
  readonly entryTimeMin?: number;
}

/** Gravity pipe between two structures (flow from `fromId` to `toId`). */
export interface PipeObject extends CivilObjectBase {
  readonly category: 'pipe';
  readonly fromId: string;
  readonly toId: string;
  /** Internal diameter. */
  readonly diameter: number;
  readonly material: string;
  /** Manning roughness n. */
  readonly manningN: number;
  readonly invertFrom: number;
  readonly invertTo: number;
}

/** Cross-section of a trench: a rectangle, or a trapezoid whose sides lean out by `sideSlope` (horizontal per 1 vertical) from the bottom width. */
export interface TrenchSection {
  readonly type: 'rectangular' | 'trapezoidal';
  /** Width of the trench bottom. */
  readonly bottomWidth: number;
  /** Side slope, horizontal per 1 vertical; 0 for a rectangular section, > 0 for a trapezoidal one. */
  readonly sideSlope: number;
}

/**
 * Trench (S3P-M11, FR-S3P-49): an excavation along a plan path (tangents with circular curves, as an alignment) with a cross-section, the elevation of the trench
 * bottom at its start and end (linear between) under a level ground, the pipe / conduit / duct bank it carries, and its bedding and concrete.
 */
export interface TrenchObject extends CivilObjectBase {
  readonly category: 'trench';
  /** Points of intersection in plan (start, interior PIs, end). */
  readonly points: readonly Vec2[];
  /** Circular curve radius per interior PI (0 = no curve). Length = points.length - 2. */
  readonly radii: readonly number[];
  readonly section: TrenchSection;
  /** Elevation of the trench bottom (the excavation invert) at the start / end of the path. */
  readonly startInvert: number;
  readonly endInvert: number;
  /** Elevation of the level ground the trench is cut from; absent when `surfaceId` gives the ground. */
  readonly groundElevation?: number;
  /** Civil surface (TIN) the trench is cut from: the ground is its elevation at each station along the path. */
  readonly surfaceId?: string;
  /** Outside size of the pipe, conduit or duct bank carried (centred on the trench, resting on the bedding). */
  readonly carrier?: { readonly width: number; readonly height: number };
  /** Bedding thickness under the carrier. */
  readonly bedding?: number;
  /** The bedding layer is concrete (default sand / granular). */
  readonly concreteBed?: boolean;
  /** Concrete surround thickness on every side of the carrier (needs `carrier`). */
  readonly surround?: number;
  /** Required cover (ground to the top of the carrier or its surround); a lesser cover is a finding. */
  readonly minCover?: number;
  /** Ids of the runs / elements placed in the trench (pipe, duct, containment run ids, building elements): they never clash with it. */
  readonly contains?: readonly string[];
}

export type CivilObject = PointGroupObject | SurfaceObject | PlatformObject | AlignmentObject | ManholeObject | PipeObject | TrenchObject;

/** 2D similarity (Helmert) between local site coordinates and the projected grid. */
export interface SiteCalibration {
  /** Local (document-unit) point that maps onto `gridOrigin`. */
  readonly localOrigin: Vec2;
  /** Grid easting / northing of `localOrigin` (document units). */
  readonly gridOrigin: Vec2;
  /** Counter-clockwise rotation of local axes into grid axes, degrees. */
  readonly rotationDeg: number;
  /** Uniform scale factor k (grid distance / local distance), > 0. */
  readonly scaleFactor: number;
}

/** Coordinate reference system of the civil model, with an optional local-to-grid calibration. */
export interface CivilCrs {
  /** EPSG code of the projected CRS, e.g. 2154. */
  readonly epsg?: number;
  readonly name: string;
  /** Vertical datum name, e.g. "NGF-IGN69". */
  readonly verticalDatum?: string;
  readonly calibration?: SiteCalibration;
}

/** Hypsometric tint of TIN surfaces: `dem2` = GMT dem2 palette by height above the site ground; absent / `none` = plain layer colour. */
export type TerrainTint = 'none' | 'dem2';

export interface CivilModel {
  readonly terrainTint?: TerrainTint;
  readonly crs?: CivilCrs;
  readonly objects: Readonly<Record<string, CivilObject>>;
  /** Creation / evaluation order. */
  readonly order: readonly string[];
  /** Highest number issued per id prefix, so deleted ids are never reused. */
  readonly counters: Readonly<Record<string, number>>;
}

export function createEmptyCivil(): CivilModel {
  return { objects: {}, order: [], counters: {} };
}

declare module '@core/model/documentExtensions' {
  interface DocumentExtensions {
    /** Absent until the first civil (site / terrain / road / drainage) command. */
    civil?: CivilModel;
  }
}
