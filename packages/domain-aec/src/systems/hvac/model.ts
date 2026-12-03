/** `doc.systems.hvac` (systems 01 HVC, gap 12 S3P-M4): HVAC specs, systems, duct runs, inline components and air terminals. */

import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { Compass } from '../shared/linearRoute';

export const DUCT_SHAPES = ['round', 'rect', 'flat_oval'] as const;
export type DuctShape = (typeof DUCT_SHAPES)[number];

/** A duct cross-section (TR-HVC-02): round diameter, rectangle width (horizontal across the duct) x depth, flat oval major x minor. */
export type DuctSection =
  | { readonly shape: 'round'; readonly diameterMm: number }
  | { readonly shape: 'rect'; readonly widthMm: number; readonly depthMm: number }
  | { readonly shape: 'flat_oval'; readonly majorMm: number; readonly minorMm: number };

export const FITTING_TYPES = ['elbow', 'elbow90', 'elbow45', 'tee', 'takeoff', 'transition', 'end_cap'] as const;
export type HvacFittingType = (typeof FITTING_TYPES)[number];

/** A fitting row of a spec: what exists for a shape and its loss coefficient (C x velocity pressure) with the source; C is never defaulted. */
export interface HvacFitting {
  readonly type: HvacFittingType;
  readonly shape: DuctShape | 'any';
  /** Centreline radius / duct dimension in the turn plane; absent = mitred (no radius). */
  readonly radiusFactor?: number;
  readonly vanes?: boolean;
  readonly lossCoefficient?: number;
  readonly source?: string;
  /** Velocity pressure the coefficient refers to: `upstream` duct (default) or the `branch` duct (ASHRAE DFDB branch coefficients Cb). */
  readonly velocityReference?: 'upstream' | 'branch';
}

/** Sheet gauge by size: the first row whose maxSizeMm covers the largest section dimension. */
export interface HvacGauge {
  readonly maxSizeMm: number;
  readonly thicknessMm: number;
  readonly label?: string;
}

export const COVERING_KINDS = ['insulation', 'lining'] as const;
export type CoveringKind = (typeof COVERING_KINDS)[number];

/**
 * A covering row of a spec: `insulation` wraps the OUTSIDE of the sheet (enlarges the outer envelope), `lining` coats the INSIDE (shrinks the free section by
 * the thickness on every side). A lining may carry its own wall roughness (friction); thickness, material and source are project / maker data, never defaulted.
 */
export interface HvacCovering {
  readonly id: string;
  readonly kind: CoveringKind;
  readonly material: string;
  readonly thicknessMm: number;
  /** Lining only: absolute roughness of the lined wall, mm; absent = the wall keeps the spec roughness. */
  readonly roughnessMm?: number;
  readonly source?: string;
}

export interface HvacSpec {
  readonly id: string;
  readonly title?: string;
  readonly shapes: readonly DuctShape[];
  readonly roundSizesMm: readonly number[];
  readonly rectWidthsMm: readonly number[];
  readonly rectDepthsMm: readonly number[];
  readonly flatOvalSizes: readonly { readonly majorMm: number; readonly minorMm: number }[];
  readonly gauges: readonly HvacGauge[];
  /** Absolute roughness of the duct wall, mm (friction). */
  readonly roughnessMm: number;
  /** Largest rectangular width / depth (or depth / width) ratio sizing may pick and check_hvac accepts; project / standard data. */
  readonly aspectRatioMax?: number;
  /** Velocity limit of the spec's ducts, m/s, with its source (check_hvac HVC_VELOCITY_HIGH). */
  readonly maxVelocityMs?: number;
  readonly maxVelocitySource?: string;
  readonly materials: readonly string[];
  /** Insulation and lining rows runs refer to by id (`DuctRun.insulationId` / `liningId`). */
  readonly coverings?: readonly HvacCovering[];
  readonly fittings: readonly HvacFitting[];
  readonly status: 'draft' | 'approved';
  readonly approvalReason?: string;
}

/** Largest elbow radius factor a command accepts or a loaded document may hold. */
export const ELBOW_RADIUS_FACTOR_MAX = 10;

export const SYSTEM_TYPES = ['supply', 'return', 'exhaust', 'outdoor'] as const;
export type HvacSystemType = (typeof SYSTEM_TYPES)[number];

/** Air state of a system (TR-HVC-03): absent fields = standard air (20 degC, 101.325 kPa). */
export interface AirState {
  readonly temperatureC?: number;
  readonly altitudeM?: number;
}

export interface HvacSystem {
  readonly id: string;
  readonly name: string;
  readonly type: HvacSystemType;
  readonly air: AirState;
}

/** Where a run starts: an equipment service port, a free point, or a point along another run (`atMm` = its length: an in-line continuation). */
export type DuctStart =
  | { readonly kind: 'port'; readonly portId: string }
  | { readonly kind: 'point' }
  | { readonly kind: 'run'; readonly runId: string; readonly atMm: number };

export interface DuctLeg {
  readonly direction: Compass | Vec3;
  readonly length: number;
}

export interface DuctRun {
  readonly id: string;
  readonly systemId: string;
  readonly specId: string;
  readonly shape: DuctShape;
  /** `auto` until size_ducts selects a spec size. */
  readonly section: DuctSection | 'auto';
  readonly start: Vec3;
  readonly from: DuctStart;
  /** Equipment service port the run ends on. */
  readonly toPortId?: string;
  /** Id of an `insulation` row of the spec: the outer envelope grows by its thickness. */
  readonly insulationId?: string;
  /** Id of a `lining` row of the spec: the free section shrinks by its thickness on every side. */
  readonly liningId?: string;
  /** Elbow centreline radius / duct dimension for every turn of this run; overrides the spec row `radiusFactor` (the loss coefficient stays the spec row's). */
  readonly elbowRadiusFactor?: number;
  readonly legs: readonly DuctLeg[];
  readonly entityIds: readonly string[];
  readonly broken?: { readonly code: string; readonly reason: string };
}

/** Loss model of a component or terminal (TR-HVC-05). */
export type LossModel =
  | { readonly kind: 'coefficient'; readonly c: number; readonly source?: string }
  | { readonly kind: 'rated'; readonly dpPa: number; readonly atM3s: number; readonly source?: string };

export const COMPONENT_TYPES = [
  'volume_damper',
  'fire_damper',
  'smoke_damper',
  'fire_smoke_damper',
  'silencer',
  'vav',
  'filter',
  'coil',
  'fan',
] as const;
export type ComponentType = (typeof COMPONENT_TYPES)[number];

/** A fan: curve as (flow m3/s, pressure rise Pa) points, optional shaft power curve (flow m3/s, W) and total efficiency (0, 1]. */
export interface FanData {
  readonly curve: readonly (readonly [number, number])[];
  readonly powerCurve?: readonly (readonly [number, number])[];
  readonly efficiency?: number;
  readonly source?: string;
}

export interface HvacComponent {
  readonly id: string;
  readonly runId: string;
  /** Distance from the run start along its centreline, mm (corner to corner). */
  readonly atMm: number;
  readonly type: ComponentType;
  readonly lengthMm: number;
  readonly loss?: LossModel;
  readonly fireRatingMin?: number;
  /** Fan data: present exactly for `fan` components (their rise is the fan point, not a path loss). */
  readonly fan?: FanData;
}

export const TERMINAL_TYPES = ['diffuser', 'grille', 'louvre', 'nozzle'] as const;
export type TerminalType = (typeof TERMINAL_TYPES)[number];

export interface AirTerminal {
  readonly id: string;
  readonly systemId: string;
  readonly runId: string;
  /** Distance from the run start, mm: 0 = on the start, the run length = on the end, else a take-off on the side of the run. */
  readonly atMm: number;
  readonly type: TerminalType;
  readonly designFlowM3s: number;
  readonly loss?: LossModel;
  readonly spaceId?: string;
}

/** The last size_ducts of a system (method and targets), for the record. */
export interface SizingRecord {
  readonly method: SizingMethod;
  readonly targetPaPerM?: number;
  readonly maxVelocityMs?: number;
  readonly minVelocityMs?: number;
}

export const SIZING_METHODS = ['equal_friction', 'velocity', 'transport_velocity'] as const;
export type SizingMethod = (typeof SIZING_METHODS)[number];

/** Largest and smallest share weight a requirement accepts (a bounded ratio keeps every flow finite and positive). */
export const SHARE_WEIGHT_MAX = 1e6;
export const SHARE_WEIGHT_MIN = 1e-6;

export const AIRFLOW_BASES = ['air_changes', 'ashrae_62_1', 'en_16798_1', 'sensible_load', 'it_load'] as const;
export type AirflowBasis = (typeof AIRFLOW_BASES)[number];

/**
 * The air a space needs from a system (FR-HVC-05): the basis, the explicit rates it used, the geometry it measured and the resulting flow. The terminals of the
 * space in the system share the flow (equally, or by `shares` weights) and are re-derived when the space geometry changes.
 */
export interface AirflowRequirement {
  readonly id: string;
  readonly systemId: string;
  /** Space id (plugin spaces) or room element id (building). */
  readonly spaceId: string;
  readonly basis: AirflowBasis;
  /** The inputs of the basis (rates, counts, loads) as given. */
  readonly values: Readonly<Record<string, number>>;
  readonly areaM2: number;
  readonly volumeM3: number;
  readonly flowM3s: number;
  /** Terminal id -> weight of its share of the flow (absent = equal shares). */
  readonly shares?: Readonly<Record<string, number>>;
}

export interface HvacSlice {
  readonly version: 1;
  readonly specs: Readonly<Record<string, HvacSpec>>;
  readonly specOrder: readonly string[];
  readonly systems: Readonly<Record<string, HvacSystem>>;
  readonly systemOrder: readonly string[];
  readonly runs: Readonly<Record<string, DuctRun>>;
  readonly runOrder: readonly string[];
  readonly components: Readonly<Record<string, HvacComponent>>;
  readonly componentOrder: readonly string[];
  readonly terminals: Readonly<Record<string, AirTerminal>>;
  readonly terminalOrder: readonly string[];
  readonly sizing: Readonly<Record<string, SizingRecord>>;
  /** Airflow requirements by id `<systemId>/<spaceId>` (absent in older files). */
  readonly requirements?: Readonly<Record<string, AirflowRequirement>>;
}

export const EMPTY_HVAC: HvacSlice = {
  version: 1,
  specs: {},
  specOrder: [],
  systems: {},
  systemOrder: [],
  runs: {},
  runOrder: [],
  components: {},
  componentOrder: [],
  terminals: {},
  terminalOrder: [],
  sizing: {},
};

export const getHvac = (doc: Pick<CadDocument, 'systems'>): HvacSlice => doc.systems?.hvac ?? EMPTY_HVAC;

export const withHvac = (doc: CadDocument, hvac: HvacSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, hvac } });

/** Runs of `systemId` in document order. */
export const systemRuns = (hvac: HvacSlice, systemId: string): DuctRun[] =>
  hvac.runOrder.flatMap((id) => {
    const run = own(hvac.runs, id);
    return run !== undefined && run.systemId === systemId ? [run] : [];
  });
