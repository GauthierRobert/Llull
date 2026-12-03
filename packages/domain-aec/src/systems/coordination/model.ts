/**
 * Coordination slice (`doc.systems.coordination`, gap 12 S3P-M1, FR-S3P-30 / FR-SVC-23): the approval status of model objects. Plain JSON.
 * An object id is the canonical id `resolveObject` returns: an entity id, a building element id, a routed line / tie-in / inline component id, a containment
 * or duct run id, or the id of a plant object that stands for no model object.
 */

import type { CadDocument } from '@core/model/types';

export const OBJECT_STATES = ['working', 'in_review', 'rejected', 'approved'] as const;
export type ObjectState = (typeof OBJECT_STATES)[number];

export const STATUS_ROLES = ['designer', 'reviewer'] as const;
export type StatusRole = (typeof STATUS_ROLES)[number];

export interface ObjectStatus {
  readonly state: ObjectState;
  /** Why the state was set (non-empty). */
  readonly reason: string;
  /** The role the caller acted as. */
  readonly byRole: StatusRole;
  /** Step counter of the document when the state was set (`doc.nextStepNumber`). */
  readonly step: number;
  /** Set when this record replaced a `working` record: the object was editable while the step ran (the lock guard's evidence for a build_project that reopens, edits and resubmits). */
  readonly reopened?: true;
}

export const DISCIPLINES = ['piping', 'hvac', 'electrical', 'structure', 'equipment'] as const;
export type Discipline = (typeof DISCIPLINES)[number];

/** Discipline ownership (FR-S3P-31): which discipline owns which objects, the discipline the session works as, and the recorded override. */
export interface OwnershipRecord {
  /** The discipline commands run as; absent = no discipline is enforced. */
  readonly active?: Discipline;
  /** Set (non-empty, with `active`) while edits of objects owned by another discipline are allowed on purpose; the reason is the record of why. */
  readonly forceReason?: string;
  /** Canonical object id -> owning discipline; absent = owned by nobody. */
  readonly owners: Readonly<Record<string, Discipline>>;
}

export interface CoordinationSlice {
  readonly version: 1;
  /** Canonical object id -> status; absent = working. */
  readonly status: Readonly<Record<string, ObjectStatus>>;
  /** Discipline ownership (plugin command set_discipline_owner); absent until the first owner or active discipline is set. */
  readonly ownership?: OwnershipRecord;
}

export const EMPTY_COORDINATION: CoordinationSlice = { version: 1, status: {} };

export const getCoordination = (doc: Pick<CadDocument, 'systems'>): CoordinationSlice => doc.systems?.coordination ?? EMPTY_COORDINATION;

export const withCoordination = (doc: CadDocument, coordination: CoordinationSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, coordination },
});

/** The status of `id` (an own entry only). */
export const statusOf = (slice: CoordinationSlice, id: string): ObjectStatus | undefined =>
  Object.hasOwn(slice.status, id) ? slice.status[id] : undefined;

/** Ids whose state is not `working` (the locked objects). */
export function lockedIds(slice: CoordinationSlice): string[] {
  return Object.keys(slice.status).filter((id) => statusOf(slice, id)?.state !== 'working');
}

export const EMPTY_OWNERSHIP: OwnershipRecord = { owners: {} };

export const ownershipOf = (slice: CoordinationSlice): OwnershipRecord => slice.ownership ?? EMPTY_OWNERSHIP;

/** The discipline that owns `id` (an own entry only). */
export const ownerOf = (record: OwnershipRecord, id: string): Discipline | undefined =>
  Object.hasOwn(record.owners, id) ? record.owners[id] : undefined;
