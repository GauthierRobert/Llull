/**
 * `doc.systems.supports` (systems 03 SVC, gap 12 S3P-M5, TR-S3P-05 / TR-SVC-05): support component catalogues, assembly templates with selection rules,
 * and supports placed on spec-driven pipe runs. Everything geometric (rod length, steel, loads) is re-derived from the run and the steel when read.
 */

import type { CadDocument } from '@core/model/types';

/** One catalogue row: a component type, the pipe sizes it fits (absent = any), its dimensions and its rated load with the source. */
export interface SupportComponent {
  readonly type: string;
  /** Pipe nominal sizes (DN) the row fits; absent = size-independent (rods, beam clamps). */
  readonly dn?: readonly number[];
  /** Rod / bolt designation (M10, M12 ...). */
  readonly diameter?: string;
  /** Build height along the load path, mm (clamp above the pipe top, beam clamp below the steel). */
  readonly heightMm?: number;
  /** Lever arm of a trunnion / cantilever component, mm. */
  readonly leverMm?: number;
  readonly ratedLoadN: number;
  /** Where the rating comes from; absent = unverified (check_supports HSP_UNVERIFIED_RATING). */
  readonly source?: string;
  readonly massKg?: number;
}

export interface SupportCatalog {
  readonly id: string;
  readonly title?: string;
  readonly components: readonly SupportComponent[];
}

export const SLOT_ROLES = ['pipe', 'connector', 'structure'] as const;
export type SlotRole = (typeof SLOT_ROLES)[number];

export const RESTRAINTS = ['hanger', 'rest', 'guide', 'anchor', 'trunnion'] as const;
export type Restraint = (typeof RESTRAINTS)[number];

export interface AssemblySlot {
  readonly role: SlotRole;
  readonly componentType: string;
}

/** Selection predicate of a template (TR-S3P-05, §5.3): every given bound must hold for the run at the support point. */
export interface SelectionRule {
  readonly dnMin?: number;
  readonly dnMax?: number;
  readonly insulationMaxMm?: number;
  readonly temperatureMaxC?: number;
  readonly maxDistanceToSteelMm?: number;
}

export interface AssemblyTemplate {
  readonly id: string;
  readonly slots: readonly AssemblySlot[];
  readonly restraint: Restraint;
  readonly rule?: SelectionRule;
}

/** A support on a pipe run: where it is, the steel it hangs from / rests on, and either a fixed template or `byRule` (re-selected on every read). */
export interface PlacedSupport {
  readonly id: string;
  readonly mark: string;
  readonly runId: string;
  /** Distance from the run start along its centreline (corner to corner), mm. */
  readonly alongMm: number;
  readonly memberId?: string;
  readonly assemblyId?: string;
  readonly byRule: boolean;
}

export interface SupportsSlice {
  readonly version: 1;
  readonly catalogs: Readonly<Record<string, SupportCatalog>>;
  readonly catalogOrder: readonly string[];
  readonly assemblies: Readonly<Record<string, AssemblyTemplate>>;
  readonly assemblyOrder: readonly string[];
  readonly supports: Readonly<Record<string, PlacedSupport>>;
  readonly supportOrder: readonly string[];
}

export const EMPTY_SUPPORTS: SupportsSlice = {
  version: 1,
  catalogs: {},
  catalogOrder: [],
  assemblies: {},
  assemblyOrder: [],
  supports: {},
  supportOrder: [],
};

export const getSupports = (doc: Pick<CadDocument, 'systems'>): SupportsSlice => doc.systems?.supports ?? EMPTY_SUPPORTS;

export const withSupports = (doc: CadDocument, supports: SupportsSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, supports } });
