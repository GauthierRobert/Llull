/**
 * Construction slice (`doc.systems.construction`, gap 12 S3P-M11, FR-S3P-42 / FR-SVC-28): the work breakdown of the model for construction, as document data.
 * A package names its members by space, by system (a pipe line or an HVAC system) and by object; everything resolved from them is derived at report time,
 * never stored, so a moved object, a re-routed run or a renamed tag follows its package. Plain JSON, ids only (never tags).
 */

import type { CadDocument } from '@core/model/types';
import { own, ownValues } from '../shared/own';

/** CWA construction work area > CWP construction work package > IWP installation work package; EWP engineering work package (a child of a CWP). */
export const PACKAGE_KINDS = ['cwa', 'cwp', 'ewp', 'iwp'] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** The kind a package of each kind must hang under (none: a root). */
export const PARENT_KIND: Readonly<Record<PackageKind, PackageKind | null>> = { cwa: null, cwp: 'cwa', ewp: 'cwp', iwp: 'cwp' };

export interface PackageMembers {
  /** Space ids: the installable objects whose centroid is inside the space. */
  readonly spaceIds?: readonly string[] | undefined;
  /** Pipe line ids and HVAC system ids: the runs of those systems. */
  readonly systems?: readonly string[] | undefined;
  /** Installable object ids: building elements, pipe / duct / containment runs, cables. */
  readonly objectIds?: readonly string[] | undefined;
}

export interface WorkPackage {
  readonly id: string;
  readonly kind: PackageKind;
  readonly name?: string;
  readonly parentId?: string;
  readonly members: PackageMembers;
  /** Planned dates (ISO yyyy-mm-dd, start <= end), both or neither: the schedule the report judges against `asOf`. */
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
}

export interface ConstructionSlice {
  readonly version: 1;
  readonly packages: Readonly<Record<string, WorkPackage>>;
  readonly order: readonly string[];
  /** Ids of the installable objects reported installed on site (construction progress, set_installation_progress); absent = none. Sorted, unique. */
  readonly installed?: readonly string[];
}

export const EMPTY_CONSTRUCTION: ConstructionSlice = { version: 1, packages: {}, order: [] };

export const getConstruction = (doc: Pick<CadDocument, 'systems'>): ConstructionSlice => doc.systems?.construction ?? EMPTY_CONSTRUCTION;

export const withConstruction = (doc: CadDocument, construction: ConstructionSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, construction },
});

export const packageOf = (slice: ConstructionSlice, id: string): WorkPackage | undefined => own(slice.packages, id);

/** The packages in definition order. */
export const packagesOf = (slice: ConstructionSlice): WorkPackage[] => ownValues(slice.packages, slice.order);

/** The direct children of `id`, in definition order. */
export const childrenOf = (slice: ConstructionSlice, id: string): WorkPackage[] => packagesOf(slice).filter((pkg) => pkg.parentId === id);

/** Members with every list present (possibly empty). */
export interface ResolvedMembers {
  readonly spaceIds: readonly string[];
  readonly systems: readonly string[];
  readonly objectIds: readonly string[];
}

/** The members of the three kinds, each list present (possibly empty). */
export const membersOf = (members: PackageMembers): ResolvedMembers => ({
  spaceIds: members.spaceIds ?? [],
  systems: members.systems ?? [],
  objectIds: members.objectIds ?? [],
});

/** Ids reserved by JavaScript: refused as a package id (a record keyed by them would reach the prototype). */
export const RESERVED_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** The longest id a package, member or object may have. */
export const MAX_ID_LENGTH = 512;
/** The most members of one kind a package may hold. */
export const MAX_MEMBERS = 100000;

/** ISO calendar date `yyyy-mm-dd` that exists (2026-02-30 does not). */
export function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/** Why the planned dates are not a schedule (one without the other, a bad date, end before start), or null. */
export function scheduleProblem(start: string | undefined, end: string | undefined): string | null {
  if (start === undefined && end === undefined) return null;
  if (start === undefined || end === undefined) return 'give plannedStart and plannedEnd together';
  if (!isIsoDate(start) || !isIsoDate(end)) return 'plannedStart and plannedEnd are calendar dates yyyy-mm-dd';
  return end >= start ? null : 'plannedEnd is before plannedStart';
}
