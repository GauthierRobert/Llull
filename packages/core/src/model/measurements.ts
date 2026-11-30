/**
 * Stored measurements (EN7, `CadDocument.measurements`): a kind plus the references it measures. The value is NOT stored: it is re-read from
 * the referenced geometry (`geometry/measurementReading.ts`), so a measurement follows its entities. Plain JSON data.
 */

import type { Vec3 } from './vectors';

export const MEASUREMENT_KINDS = ['distance', 'angle', 'area', 'perimeter', 'radius', 'point'] as const;

export type MeasurementKind = (typeof MEASUREMENT_KINDS)[number];

/** An entity (its bounding-box centre as a location, or its own geometry) or a fixed world-space point. */
export type MeasurementRef = { readonly entityId: string } | { readonly point: Vec3 };

export interface Measurement {
  readonly id: string;
  readonly kind: MeasurementKind;
  readonly refs: readonly MeasurementRef[];
  readonly label?: string;
}

export const MAX_MEASUREMENTS = 1000;
export const MAX_LABEL_LENGTH = 200;

/** Accepted number of references per kind (angle: 2 lines or 3 locations vertex, arm1, arm2). */
export const MEASUREMENT_ARITY: Readonly<Record<MeasurementKind, { readonly min: number; readonly max: number }>> = {
  distance: { min: 2, max: 2 },
  angle: { min: 2, max: 3 },
  area: { min: 1, max: 1 },
  perimeter: { min: 1, max: 1 },
  radius: { min: 1, max: 1 },
  point: { min: 1, max: 1 },
};

/** The `CadDocument` slice EN7 adds (inherited through `DocumentSettingsFields`). */
export interface MeasurementFields {
  /** Absent until the first `add_measurement` (EN7): stored measurements by id, values re-read from the referenced geometry. */
  measurements?: Record<string, Measurement>;
}
