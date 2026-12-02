/**
 * `doc.systems.penetrations` (systems 03 SVC-M4, gap 12 S3P-M9, FR-SVC-14..16 / FR-S3P-18, TR-SVC-07): provisions (a void or sleeve requested for a crossing of a service with a host),
 * their status, firestop and realization. Crossings themselves are never stored: they are re-derived from the geometry on every read (L8); a provision keeps the last derived
 * snapshot of its crossing (`point`, `axis`, size) so it can follow a moved service and report an orphan. mm only.
 */

import { ownValues } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';

export const PROVISION_TYPES = ['opening', 'sleeve'] as const;
export type ProvisionType = (typeof PROVISION_TYPES)[number];
export const PROVISION_STATUSES = ['requested', 'approved', 'rejected', 'built'] as const;
export type ProvisionStatus = (typeof PROVISION_STATUSES)[number];
export const SERVICE_KINDS = ['pipe', 'duct', 'tray', 'conduit'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
export const HOST_KINDS = ['slab', 'wall', 'grating', 'member'] as const;
export type HostKind = (typeof HOST_KINDS)[number];

export interface Firestop {
  readonly product: string;
  /** Fire resistance of the seal, minutes. */
  readonly ratingMin: number;
}

/**
 * What a provision was cut as: a real slab or grating opening (`outline` = the plan polygon cut, the stable key to find it again), a real wall opening (the window-type element
 * `elementId` that cuts the wall), a web hole of a member (`hole`, in the member frame: re-derived with the member), or a record for hosts that cannot be cut (hollow sections). A realized provision is frozen: its snapshot is never re-derived.
 */
export interface Realization {
  readonly kind: 'slab_opening' | 'wall_opening' | 'grating_opening' | 'member_opening' | 'record';
  readonly hostId: string;
  /** Slab: the plan polygon cut (world). Grating: the polygon in the panel frame (origin = first boundary vertex, x along the first edge: it moves with the panel). */
  readonly outline?: readonly Vec2[];
  /** Wall: the window-type element that cuts it. */
  readonly elementId?: string;
  /** Member web hole in the member frame (distance along the axis from its start, offset across the web from the axis, size along / across, round or rectangular), mm: it moves with the member. */
  readonly hole?: {
    readonly alongMm: number;
    readonly acrossMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly round: boolean;
  };
}

export interface Provision {
  readonly id: string;
  readonly type: ProvisionType;
  readonly status: ProvisionStatus;
  /** The service run (pipe run, duct run, containment run or legacy pipe / tray element) and the host element it crosses. */
  readonly sourceId: string;
  readonly hostId: string;
  readonly serviceKind: ServiceKind;
  /** Crossing key at request time: `<sourceId>|<hostId>|<ordinal>`; matching falls back to the nearest crossing of the same source and host. */
  readonly crossingKey: string;
  readonly clearanceMm: number;
  /** Last derived crossing snapshot (re-derived by `reconcile` when the service or host moves). */
  readonly point: Vec3;
  readonly axis: Vec3;
  /** Unit section axis of a rect void (width direction); the height direction is axis x uAxis. */
  readonly uAxis: Vec3;
  readonly shape: 'round' | 'rect';
  /** Void size: round = inner diameter in `sizeMm[0]` (and [1]), rect = width x height. OD + 2 x insulation + 2 x clearance. */
  readonly sizeMm: readonly [number, number];
  readonly sleeveLengthMm: number;
  /** Fire resistance (minutes) the host demands of the penetration seal; absent = not rated. */
  readonly requiredRatingMin?: number;
  readonly firestop?: Firestop;
  readonly realized?: Realization;
  readonly note?: string;
}

export interface PenetrationsSlice {
  readonly version: 1;
  readonly provisions: Readonly<Record<string, Provision>>;
  readonly order: readonly string[];
}

export const EMPTY_PENETRATIONS: PenetrationsSlice = { version: 1, provisions: {}, order: [] };

export const getPenetrations = (doc: Pick<CadDocument, 'systems'>): PenetrationsSlice => doc.systems?.penetrations ?? EMPTY_PENETRATIONS;

export const withPenetrations = (doc: CadDocument, penetrations: PenetrationsSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, penetrations },
});

export const provisionsOf = (slice: PenetrationsSlice): Provision[] => ownValues(slice.provisions, slice.order);

/** A frozen provision keeps the snapshot of the crossing it was built / cut for (never re-derived): it holds only while that snapshot still contains the crossing. */
export const isFrozen = (provision: Provision): boolean => provision.realized !== undefined || provision.status === 'built';
