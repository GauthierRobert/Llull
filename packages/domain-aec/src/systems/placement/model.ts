/**
 * `doc.systems.placement` (gap 12 S3P-EQP-10): one placement constraint per equipment, keyed on the equipment element id. The constraint stores its reference (a radial grid
 * intersection, a steel member point, another equipment centre or one of its ports) and the offsets; the equipment location is re-evaluated whenever the reference moves.
 */

import type { CadDocument } from '@core/model/types';

export type PlacementReference =
  | { readonly kind: 'grid'; readonly grid: string; readonly angleDeg?: number; readonly angleLabel?: string; readonly radiusMm: number }
  | { readonly kind: 'member'; readonly memberId: string; readonly at: 'start' | 'end' | 'middle' }
  | { readonly kind: 'equipment'; readonly equipmentId: string }
  | { readonly kind: 'port'; readonly equipmentId: string; readonly mark: string };

export interface PlacementConstraint {
  /** Element id of the constrained equipment: the record is keyed on it. */
  readonly id: string;
  readonly reference: PlacementReference;
  /** World plan offset [dx, dy] from the reference point, mm. */
  readonly offsetMm: readonly [number, number];
  /** Distance along the plan direction of a port reference (away from its equipment), mm; 0 for the other references. */
  readonly alongPortMm: number;
}

export interface PlacementSlice {
  readonly version: 1;
  readonly constraints: Readonly<Record<string, PlacementConstraint>>;
  readonly constraintOrder: readonly string[];
}

export const EMPTY_PLACEMENT: PlacementSlice = { version: 1, constraints: {}, constraintOrder: [] };

export const getPlacement = (doc: Pick<CadDocument, 'systems'>): PlacementSlice => doc.systems?.placement ?? EMPTY_PLACEMENT;

export const withPlacement = (doc: CadDocument, placement: PlacementSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, placement },
});
