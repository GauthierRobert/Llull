/**
 * Associative dimension references (EN5): which part of a referenced entity a dimension measures, and the last resolved geometry kept
 * for when the reference breaks. Resolution happens on read (`geometry/dimensionRefs`); nothing here is rewritten when geometry changes.
 */

export const DIMENSION_FEATURES = ['self', 'start', 'end', 'vertex', 'center', 'edge'] as const;
type DimensionFeature = (typeof DIMENSION_FEATURES)[number];

/** Largest `index` a stored ref may carry (a polyline vertex / edge number). */
export const MAX_DIMENSION_REF_INDEX = 1_000_000;

/**
 * One measured part of entity `entityId`: `self` the entity itself (a line measures from its midpoint); `start` / `end` an endpoint of a
 * line, arc or polyline; `vertex` + `index` a polyline vertex or rectangle corner (0 lower-left, counter-clockwise); `center` the centre of
 * a circle / arc / ellipse; `edge` a circle / arc / ellipse / line itself, or polyline / rectangle edge `index` (edge i joins vertex i to i + 1).
 */
export interface DimensionRef {
  entityId: string;
  feature: DimensionFeature;
  index?: number | undefined;
}

/** World-space geometry a ref resolved to when the dimension was last associated (z kept in every point). */
export type DimensionAnchor =
  | { shape: 'point'; at: readonly [number, number, number] }
  | { shape: 'segment'; from: readonly [number, number, number]; to: readonly [number, number, number] }
  | { shape: 'circle'; center: readonly [number, number, number]; radius: number };

/** The associative fields of `DimensionEntity` (EN5). */
export interface DimensionAssociationFields {
  /** Measured parts of `entityIds` (same length and order; `refs[i].entityId === entityIds[i]`); absent = each whole entity. */
  refs?: readonly DimensionRef[];
  /** Last resolved geometry per reference: drawn while a ref is broken, and the only geometry of a dissociated dimension (`entityIds: []`). */
  anchors?: readonly DimensionAnchor[];
}

/** How many references each dimension kind measures (`entityIds` / `refs` length). */
export const DIMENSION_REFERENCE_COUNTS = {
  linear: [2],
  aligned: [2],
  radial: [1],
  diameter: [1],
  angular: [2, 3],
} as const satisfies Record<string, readonly number[]>;

export const DIMENSION_ANCHOR_SHAPES = ['point', 'segment', 'circle'] as const;
