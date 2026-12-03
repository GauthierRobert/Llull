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
/** Dust groups of IEC 60079-0: IIIA combustible flyings, IIIB non-conductive dust, IIIC conductive dust (IIIC covers IIIB covers IIIA). */
export const DUST_GROUPS = ['IIIA', 'IIIB', 'IIIC'] as const;
export type DustGroup = (typeof DUST_GROUPS)[number];
export const GAS_ZONES = [0, 1, 2] as const;
/** Dust zones of IEC 60079-10-2: 20 (cloud present continuously / long periods), 21 (likely in normal operation), 22 (unlikely, short periods). */
export const DUST_ZONES = [20, 21, 22] as const;
/** Types of protection of IEC 60079-0 series (d flameproof, e increased safety, i intrinsic safety a / b / c, m encapsulation, o oil, p pressurisation x / y / z, q powder, ec non-sparking, t dust by enclosure a / b / c). */
export const PROTECTION_TYPES = ['d', 'e', 'ia', 'ib', 'ic', 'ma', 'mb', 'mc', 'o', 'px', 'py', 'pz', 'q', 'ec', 'ta', 'tb', 'tc'] as const;
export type ProtectionType = (typeof PROTECTION_TYPES)[number];

export type SpaceShape =
  | { readonly box: { readonly min: Vec3; readonly max: Vec3 } }
  | { readonly prism: { readonly polygon: readonly Vec2[]; readonly zMin: number; readonly zMax: number } }
  | { readonly path: { readonly polyline: readonly Vec2[]; readonly width: number; readonly zMin: number; readonly zMax: number } };

/** Bounds shared by the commands and the load validator. */
export const MAX_SURFACE_TEMP_C = 1000;
export const MAX_PATH_POINTS = 10000;

/** An attached space follows its host: base centre at the host placement point + offset (rotated by the host plan angle), `size` along the host axes. */
export interface SpaceAttachment {
  readonly objectId: string;
  readonly offset: Vec3;
  readonly size: Vec3;
}

/** Gas atmosphere classification (IEC 60079-10-1). */
export interface GasHazard {
  readonly zone: 0 | 1 | 2;
  readonly gasGroup: GasGroup;
  readonly tClass: TClass;
}

/** Dust atmosphere classification (IEC 60079-10-2): `maxSurfaceTempC` is the highest equipment surface temperature the project allows (from the dust ignition temperatures, IEC 60079-14). */
export interface DustHazard {
  readonly zone: 20 | 21 | 22;
  readonly dustGroup: DustGroup;
  readonly maxSurfaceTempC: number;
}

export type Hazard = GasHazard | DustHazard;

export const isDustHazard = (hazard: Hazard): hazard is DustHazard => hazard.zone >= 20;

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

/**
 * Ex rating of an object: equipment category 1 / 2 / 3 (EPL Ga / Gb / Gc for gas, Da / Db / Dc for dust), the gas group + temperature class and / or the dust group + maximum surface
 * temperature it is certified for, and the types of protection (IEC 60079-0 series) it uses. A gas pair rates it for gas zones, a dust pair for dust zones.
 */
export interface ExRating {
  /** Category for gas zones, and for dust zones when `dustCategory` is absent. */
  readonly category: 1 | 2 | 3;
  /** Category for dust zones when it differs from `category` (certificates such as II 2G 3D). */
  readonly dustCategory?: 1 | 2 | 3;
  readonly gasGroup?: GasGroup;
  readonly tClass?: TClass;
  readonly dustGroup?: DustGroup;
  readonly maxSurfaceTempC?: number;
  readonly protection?: readonly ProtectionType[];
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
