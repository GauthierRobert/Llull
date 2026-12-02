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
  /** Strut section (TR-SVC-05): section modulus S, mm3 (strut rows; bending stress = M / S). */
  readonly sectionModulusMm3?: number;
  /** Strut second moment of area I, mm4 (deflection). */
  readonly inertiaMm4?: number;
  /** Strut elastic modulus E, MPa (deflection). */
  readonly elasticModulusMpa?: number;
  /** Allowable bending stress, MPa (utilisation = sigma / allowable). */
  readonly allowableStressMpa?: number;
  /** Permissible bending moment, N m (utilisation = M / permissible); used with or instead of the allowable stress. */
  readonly allowableMomentNm?: number;
  /** Strut weight per metre, kg/m (half of its span weight adds to each rod). */
  readonly weightKgPerM?: number;
  /** Largest pipe DN a rod / post row may carry (a size limit of the catalogue, e.g. 3/8 in rods up to NPS 4). */
  readonly maxPipeDn?: number;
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

/** What a support bears on when there is no steel member (S3P-HSP-01, "by reference"): a plane its rod / leg length is measured to. */
export type SupportReference =
  | { readonly kind: 'elevation'; readonly elevationMm: number }
  | { readonly kind: 'plane'; readonly plane: string }
  | { readonly kind: 'level'; readonly levelId: string }
  | { readonly kind: 'slab'; readonly slabId: string };

/** A support on a pipe run: where it is, the steel it hangs from / rests on (or the reference it is measured to), and either a fixed template or `byRule` (re-selected on every read). */
export interface PlacedSupport {
  readonly id: string;
  readonly mark: string;
  readonly runId: string;
  /** Distance from the run start along its centreline (corner to corner), mm. */
  readonly alongMm: number;
  readonly memberId?: string;
  /** Replaces the steel: an elevation, a named elevation plane, a building level or a slab. Never together with `memberId`. */
  readonly reference?: SupportReference;
  readonly assemblyId?: string;
  readonly byRule: boolean;
}

/** One service carried by a trapeze: the run point it sits at (a pipe run, an HVAC duct run or an electrical containment run by `kind`, default pipe), and an optional recorded load replacing the derived weight, N. */
export interface TrapezeService {
  readonly kind?: 'pipe' | 'duct' | 'tray';
  readonly runId: string;
  readonly alongMm: number;
  readonly loadN?: number;
  /** Tray only: its own mass per metre, kg/m (the electrical model has none); cables on the leg add their `kgPerM`. */
  readonly kgPerM?: number;
}

/** A load on the strut that is not a modelled pipe (a duct, a tray, equipment), at `positionMm` from the left rod, N. */
export interface TrapezePointLoad {
  readonly positionMm: number;
  readonly loadN: number;
  readonly label?: string;
}

/** Most services + point loads one trapeze holds (the slice validator and `place_trapeze` agree on it). */
export const MAX_TRAPEZE_LOADS = 200;

export const MOUNTINGS = ['hung', 'posted'] as const;
export type Mounting = (typeof MOUNTINGS)[number];

/**
 * A support carrying several pipes (S3P-HSP-05, FR-SVC-09): a strut of catalogue type `strut` across the services on two rods (hung from steel or a reference)
 * or two posts (standing on one). The strut axis, its position and the service stations are re-derived from the runs; only the intent is stored.
 */
export interface PlacedTrapeze {
  readonly id: string;
  readonly mark: string;
  readonly strut: string;
  /** Distance between the two rods / posts, mm. */
  readonly spanMm: number;
  readonly mounting: Mounting;
  readonly services: readonly TrapezeService[];
  readonly pointLoads: readonly TrapezePointLoad[];
  /** Distance from the left rod to the first service along the strut, mm; absent = the services centred on the span. */
  readonly firstOffsetMm?: number;
  /** Strut length beyond each rod / post, mm (absent = 0: the cut length is the span). It carries no load: services and point loads stay within the span. */
  readonly overhangMm?: number;
  /** Catalogue type of the rods / posts (default rod / post) and the diameter; absent diameter = the smallest row that carries the load. */
  readonly connectorType?: string;
  readonly connectorDiameter?: string;
  /** Catalogue type of the part joining a rod / post to the structure (beam clamp, base plate); its height shortens the rod. */
  readonly structureType?: string;
  readonly memberId?: string;
  readonly reference?: SupportReference;
}

export interface SupportsSlice {
  readonly version: 1;
  readonly catalogs: Readonly<Record<string, SupportCatalog>>;
  readonly catalogOrder: readonly string[];
  readonly assemblies: Readonly<Record<string, AssemblyTemplate>>;
  readonly assemblyOrder: readonly string[];
  readonly supports: Readonly<Record<string, PlacedSupport>>;
  readonly supportOrder: readonly string[];
  /** Absent in files saved before trapezes (read as empty by `getSupports`). */
  readonly trapezes: Readonly<Record<string, PlacedTrapeze>>;
  readonly trapezeOrder: readonly string[];
}

export const EMPTY_SUPPORTS: SupportsSlice = {
  version: 1,
  catalogs: {},
  catalogOrder: [],
  assemblies: {},
  assemblyOrder: [],
  supports: {},
  supportOrder: [],
  trapezes: {},
  trapezeOrder: [],
};

/** The slice of `doc`; a file saved before trapezes reads them as empty. */
export function getSupports(doc: Pick<CadDocument, 'systems'>): SupportsSlice {
  const saved = doc.systems?.supports;
  if (saved === undefined) return EMPTY_SUPPORTS;
  return saved.trapezes === undefined ? { ...saved, trapezes: {}, trapezeOrder: [] } : saved;
}

export const withSupports = (doc: CadDocument, supports: SupportsSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, supports } });
