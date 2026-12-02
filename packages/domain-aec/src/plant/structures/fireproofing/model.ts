/** `doc.plant.fireproofing` (gap 12 S3P-M9, FR-S3P-17, TR-S3P-07): passive fire protection records attached to a host (steel member, vessel skirt / legs). Quantities are derived from the host on read, never stored. mm only. */

import type { CadDocument } from '@core/model/types';
import { ownValues } from '../../../systems/shared/own';

export const FIREPROOFING_TYPES = ['box', 'contour'] as const;
export type FireproofingType = (typeof FIREPROOFING_TYPES)[number];
export const FIREPROOFING_CONDITIONS = ['add', 'retain'] as const;
export type FireproofingCondition = (typeof FIREPROOFING_CONDITIONS)[number];

/** Default density of cementitious fireproofing, kg/m3 (VC-S3P-17). */
export const DEFAULT_FIREPROOFING_DENSITY_KG_M3 = 2400;

export interface FireproofingRecord {
  readonly id: string;
  /** Steel member element id, or the equipment element id of a vessel with a skirt / legs. */
  readonly hostId: string;
  readonly type: FireproofingType;
  readonly thicknessMm: number;
  /** Fire resistance rating label, e.g. "R120". */
  readonly rating?: string;
  /** Highest elevation (world z, mm, grade = 0) that is fireproofed; absent = the whole host. */
  readonly zoneTopMm?: number;
  /** `add`: new protection; `retain`: existing protection that stays (counted separately, still weighs). */
  readonly condition: FireproofingCondition;
  readonly densityKgM3: number;
  /** Vessel skirts only: also protect the inside face of the skirt (API 2218 inside protection when the skirt openings exceed 610 mm). */
  readonly insideSkirt?: boolean;
}

export interface FireproofingSlice {
  readonly version: 1;
  readonly records: Readonly<Record<string, FireproofingRecord>>;
  readonly order: readonly string[];
}

export const EMPTY_FIREPROOFING: FireproofingSlice = { version: 1, records: {}, order: [] };

export const getFireproofing = (doc: Pick<CadDocument, 'plant'>): FireproofingSlice => doc.plant?.fireproofing ?? EMPTY_FIREPROOFING;

export const withFireproofing = (doc: CadDocument, fireproofing: FireproofingSlice): CadDocument => ({
  ...doc,
  plant: { ...doc.plant, fireproofing },
});

export const fireproofingRecords = (slice: FireproofingSlice): FireproofingRecord[] => ownValues(slice.records, slice.order);

/** The record on `hostId`, if any (a host has at most one). */
export const recordOfHost = (slice: FireproofingSlice, hostId: string): FireproofingRecord | undefined =>
  fireproofingRecords(slice).find((record) => record.hostId === hostId);
