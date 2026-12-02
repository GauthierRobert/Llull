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
  readonly fittings: readonly HvacFitting[];
  readonly status: 'draft' | 'approved';
  readonly approvalReason?: string;
}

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
] as const;
export type ComponentType = (typeof COMPONENT_TYPES)[number];

export interface HvacComponent {
  readonly id: string;
  readonly runId: string;
  /** Distance from the run start along its centreline, mm (corner to corner). */
  readonly atMm: number;
  readonly type: ComponentType;
  readonly lengthMm: number;
  readonly loss?: LossModel;
  readonly fireRatingMin?: number;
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
