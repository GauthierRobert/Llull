/** `doc.systems.spaces` (systems 03 SVC, gap 12 S3P-M6, TR-S3P-08): named volumes (areas, keep-outs, maintenance / escape spaces, hazardous areas) and equipment Ex ratings. mm only. */

import { ownValues } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';

export const SPACE_KINDS = [
  'area',
  'zone',
  'drawing_volume',
  'keep_out',
  'maintenance',
  'escape',
  'operation',
  'lifting',
  'hazardous',
] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** Kinds that must stay free of other objects (an overlap is SPC_KEEP_OUT_VIOLATED). */
export const KEEP_FREE_KINDS: ReadonlySet<SpaceKind> = new Set<SpaceKind>(['keep_out', 'maintenance', 'operation', 'lifting']);

export const GAS_GROUPS = ['IIA', 'IIB', 'IIC'] as const;
export type GasGroup = (typeof GAS_GROUPS)[number];
export const T_CLASSES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'] as const;
export type TClass = (typeof T_CLASSES)[number];

export type SpaceShape =
  | { readonly box: { readonly min: Vec3; readonly max: Vec3 } }
  | { readonly prism: { readonly polygon: readonly Vec2[]; readonly zMin: number; readonly zMax: number } }
  | { readonly path: { readonly polyline: readonly Vec2[]; readonly width: number; readonly zMin: number; readonly zMax: number } };

/** Bounds shared by the commands and the load validator. */
export const MAX_PATH_POINTS = 10000;

/** An attached space follows its host: base centre at the host placement point + offset (rotated by the host plan angle), `size` along the host axes. */
export interface SpaceAttachment {
  readonly objectId: string;
  readonly offset: Vec3;
  readonly size: Vec3;
}

export interface Hazard {
  readonly zone: 0 | 1 | 2;
  readonly gasGroup: GasGroup;
  readonly tClass: TClass;
}

export interface Space {
  readonly id: string;
  readonly name: string;
  readonly kind: SpaceKind;
  /** Fixed volume (world mm); absent exactly when `attachedTo` is set (the volume is then computed from the host). */
  readonly shape?: SpaceShape;
  readonly parentId?: string;
  readonly attachedTo?: SpaceAttachment;
  readonly hazard?: Hazard;
}

/** Ex rating of an object: equipment category 1 / 2 / 3 (Ga / Gb / Gc), gas group and temperature class. */
export interface ExRating {
  readonly category: 1 | 2 | 3;
  readonly gasGroup: GasGroup;
  readonly tClass: TClass;
}

export interface SpacesSlice {
  readonly version: 1;
  readonly spaces: Readonly<Record<string, Space>>;
  readonly spaceOrder: readonly string[];
  /** Element id -> rating. */
  readonly ratings: Readonly<Record<string, ExRating>>;
}

export const EMPTY_SPACES: SpacesSlice = { version: 1, spaces: {}, spaceOrder: [], ratings: {} };

export const getSpaces = (doc: Pick<CadDocument, 'systems'>): SpacesSlice => doc.systems?.spaces ?? EMPTY_SPACES;

export const withSpaces = (doc: CadDocument, spaces: SpacesSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, spaces } });

/** The spaces in definition order. */
export const spacesOf = (slice: SpacesSlice): Space[] => ownValues(slice.spaces, slice.spaceOrder);

/** The space whose id or (unique) name is `reference`; id wins. */
export function findSpace(slice: SpacesSlice, reference: string): Space | undefined {
  if (Object.hasOwn(slice.spaces, reference)) return slice.spaces[reference];
  return spacesOf(slice).find((space) => space.name === reference);
}
