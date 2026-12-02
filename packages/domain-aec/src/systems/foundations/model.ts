/**
 * `doc.systems.foundations` (gap 12 FR-S3P-15, TR-S3P-06): one record per equipment, keyed on the equipment element id, with the foundation inputs. The body, the
 * anchor bolts, the volumes and the mass ratio are derived from the current equipment (size, angle, location, weight, foundation port) whenever read, so the
 * foundation follows the equipment when it moves or is revised.
 */

import type { CadDocument } from '@core/model/types';

export const FOUNDATION_TYPES = ['block', 'pedestal', 'octagon'] as const;
export type FoundationType = (typeof FOUNDATION_TYPES)[number];

/** Project default minimum foundation / machine mass ratio of rotating equipment. */
export const DEFAULT_MASS_RATIO = 3;
/** Reinforced-concrete density, kg/m3 (named default). */
export const CONCRETE_DENSITY_KG_M3 = 2400;
/** Edge distance of the anchor bolts from the equipment footprint, mm (named default). */
export const DEFAULT_BOLT_INSET_MM = 75;

export interface FoundationRecord {
  /** Element id of the equipment: the record is keyed on it. */
  readonly id: string;
  readonly type: FoundationType;
  readonly edgeMm: number;
  readonly heightMm: number;
  readonly boltInsetMm: number;
  readonly groutMm: number;
  readonly rotating: boolean;
  readonly minMassRatio: number;
  readonly densityKgM3: number;
  readonly soilBearingKpa?: number;
}

export interface FoundationsSlice {
  readonly version: 1;
  readonly foundations: Readonly<Record<string, FoundationRecord>>;
  readonly foundationOrder: readonly string[];
}

export const EMPTY_FOUNDATIONS: FoundationsSlice = { version: 1, foundations: {}, foundationOrder: [] };

export const getFoundations = (doc: Pick<CadDocument, 'systems'>): FoundationsSlice => doc.systems?.foundations ?? EMPTY_FOUNDATIONS;

export const withFoundations = (doc: CadDocument, foundations: FoundationsSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, foundations },
});
