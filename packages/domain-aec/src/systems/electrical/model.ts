/** `doc.systems.electrical` (systems 02 ELC, gap 12 S3P-M3): containment specs, runs, cables and the cable paths route_cables stored. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { Compass } from '../shared/linearRoute';

export const CONTAINMENT_TYPES = ['ladder', 'tray', 'basket', 'trunking', 'conduit', 'duct_bank', 'reservation'] as const;
export type ContainmentType = (typeof CONTAINMENT_TYPES)[number];

export const SEGREGATION_CLASSES = [
  'hv',
  'mv',
  'lv_power',
  'control',
  'instrumentation',
  'intrinsically_safe',
  'data',
  'fibre',
  'fire_safety',
  'emergency',
] as const;
export type SegregationClass = (typeof SEGREGATION_CLASSES)[number];

/** A conduit trade size of a spec: inner diameter (fill area) and an optional own bend radius. */
export interface ConduitSize {
  readonly size: string;
  readonly innerDiameterMm: number;
  readonly outerDiameterMm?: number;
  readonly bendRadiusMm?: number;
}

/** A duct bank configuration of a spec: `rows` x `columns` conduits of one spec conduit size at `pitchMm` centre to centre, in a concrete envelope `coverMm` thick all round. */
export interface DuctBankConfig {
  readonly name: string;
  readonly rows: number;
  readonly columns: number;
  readonly conduitSize: string;
  readonly pitchMm: number;
  readonly coverMm: number;
}

/** A containment spec (ELC §2: types, sizes, fittings, loading depth, bend radii, fill limit). */
export interface ContainmentSpec {
  readonly id: string;
  readonly title?: string;
  readonly types: readonly ContainmentType[];
  readonly widthsMm: readonly number[];
  readonly loadingDepthMm?: number;
  /** Overall section height of a tray / trunking (display); the loading depth is used when absent. */
  readonly heightMm?: number;
  readonly conduitSizes: readonly ConduitSize[];
  /** Duct bank configurations (type `duct_bank`): a run's `size` names one. */
  readonly ductBanks?: readonly DuctBankConfig[];
  readonly horizontalBendRadiusMm?: number;
  readonly verticalBendRadiusMm?: number;
  /** Fitting kinds the spec has: a turn needs `bend`, a width / size change `reducer` (with `reducerLengthMm`), a run ending on another run `tee`, two ending at one point `cross`. */
  readonly fittings: readonly FittingKind[];
  /** Length of a reducer along the run, mm. */
  readonly reducerLengthMm?: number;
  /** Tray / trunking fill limit (fraction of width x loading depth): project data with its source; absent = unverified, never defaulted. */
  readonly fillLimit?: number;
  readonly fillLimitSource?: string;
  readonly status: 'draft' | 'approved';
  readonly approvalReason?: string;
}

export const FITTING_KINDS = ['bend', 'reducer', 'tee', 'cross'] as const;
export type FittingKind = (typeof FITTING_KINDS)[number];

/** One leg of a run; `widthMm` / `size` change the section from this leg on (a reducer sits at its start) and are carried by the legs after it. */
export interface RunLeg {
  readonly direction: Compass | Vec3;
  readonly length: number;
  readonly widthMm?: number;
  readonly size?: string;
}

/** A containment run: one polyline of straight legs with a bend at every turn; a tier is a run of its own with `tierOf`. */
export interface ContainmentRun {
  readonly id: string;
  readonly specId: string;
  readonly type: ContainmentType;
  /** Tray / basket / trunking / reservation width, mm. */
  readonly widthMm?: number;
  /** Reserved section height, mm (type `reservation` only: a reservation is free-size, not a spec width). */
  readonly heightMm?: number;
  /** Number of ways (conduits) of a `duct_bank` run: rows x columns of its configuration; each way is a partition with its own class and fill (barriers are the way boundaries 1..ways-1, ordinals not mm). */
  readonly ways?: number;
  /** Conduit trade size (a key of the spec's conduit sizes), or the duct bank configuration name (`duct_bank`). */
  readonly size?: string;
  readonly start: Vec3;
  readonly legs: readonly RunLeg[];
  /** Barrier positions across the width (mm from one side, increasing): n barriers make n + 1 partitions. */
  readonly barriers: readonly number[];
  /** One segregation class per partition (a single class for an unpartitioned run). */
  readonly classes: readonly SegregationClass[];
  readonly tierOf?: string;
  readonly tier?: number;
  /** Record id (`doc.systems.ports`, rename-stable) of the cableway / conduit service port (add_equipment_port) the run starts on / ends on; an end counts as connected only while it still lies on that port. */
  readonly fromPortId?: string;
  readonly toPortId?: string;
  /** Ids of the derived bodies (segments and bends). */
  readonly entityIds: readonly string[];
  readonly broken?: { readonly code: string; readonly reason: string };
}

/** Where a cable ends: equipment tag and / or an explicit point (world mm); the tag alone means the top centre of the equipment. */
export interface CableEnd {
  readonly equipment?: string;
  readonly point?: Vec3;
}

export interface Cable {
  readonly id: string;
  readonly tag: string;
  readonly odMm: number;
  /** Minimum bend radius = bendFactor x odMm. */
  readonly bendFactor: number;
  readonly segregation: SegregationClass;
  readonly kgPerM?: number;
  readonly type?: string;
  readonly from: CableEnd;
  readonly to: CableEnd;
}

/** The stored result of route_cables for one cable. */
export interface CablePath {
  readonly runIds: readonly string[];
  /** Containment edge ids (`<runId>/s<leg>/p<partition>`) in route order. */
  readonly edgeIds: readonly string[];
  /** Polyline from the first cable end to the second, including both drops. */
  readonly points: readonly Vec3[];
  readonly startDropMm: number;
  readonly endDropMm: number;
  readonly routedLengthMm: number;
}

export const MARKER_KINDS = ['end', 'interval', 'tray_entry'] as const;
export type MarkerKind = (typeof MARKER_KINDS)[number];

/** How the markers of one cable are generated (the markers themselves are derived from the stored path and re-derived on every change). */
export interface MarkerSpec {
  readonly atEnds: boolean;
  /** One marker every `intervalMm` of routed length from the first end (absent: none). */
  readonly intervalMm?: number;
  /** One marker where the route enters each containment run. */
  readonly atTrayEntries: boolean;
}

/** A cable marker (derived, read-only): position on the stored route, its kind and ordinal; the tag is built from the CURRENT cable tag (`<cable tag>-<suffix>`), so a rename keeps working. */
export interface CableMarker {
  readonly id: string;
  readonly cableId: string;
  readonly kind: MarkerKind;
  /** `from` / `to` for an end marker. */
  readonly side?: 'from' | 'to';
  /** 1-based number within its kind. */
  readonly ordinal: number;
  readonly point: Vec3;
  /** Routed distance from the first cable end, mm. */
  readonly distanceMm: number;
  /** Containment run the marker sits in (tray entry). */
  readonly runId?: string;
}

/** An instrument of the instrument index: located on equipment (by id) and / or a piping line (by id), optionally the device a cable end terminates on (by cable id). */
export interface Instrument {
  readonly id: string;
  readonly tag: string;
  readonly loop?: string;
  readonly type?: string;
  readonly signal?: string;
  readonly equipmentId?: string;
  readonly lineId?: string;
  readonly cableId?: string;
  readonly side?: 'from' | 'to';
}

/** Reference data imported from an external Smart Electrical / Instrumentation export (CSV): rows keep the external attribute names. */
export interface ReferenceRow {
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
}

export interface ElectricalReference {
  readonly source: string;
  readonly cables: readonly ReferenceRow[];
  readonly instruments: readonly ReferenceRow[];
}

export interface ElectricalSlice {
  readonly version: 1;
  readonly specs: Readonly<Record<string, ContainmentSpec>>;
  readonly specOrder: readonly string[];
  readonly runs: Readonly<Record<string, ContainmentRun>>;
  readonly runOrder: readonly string[];
  readonly cables: Readonly<Record<string, Cable>>;
  readonly cableOrder: readonly string[];
  readonly paths: Readonly<Record<string, CablePath>>;
  /** Legacy cable tray element id -> the runs convert_cable_tray made of it. */
  readonly converted: Readonly<Record<string, readonly string[]>>;
  /** Marker generation per cable id (optional, absent in older documents). */
  readonly markerSpecs?: Readonly<Record<string, MarkerSpec>>;
  /** Derived markers in order (re-derived from paths + specs by reconcile / restore). */
  readonly markers?: Readonly<Record<string, CableMarker>>;
  readonly markerOrder?: readonly string[];
  readonly instruments?: Readonly<Record<string, Instrument>>;
  readonly instrumentOrder?: readonly string[];
  readonly reference?: ElectricalReference;
}

/** Most reference rows per kind / instruments / markers a command or a loaded document may hold. */
export const MAX_ELECTRICAL_RECORDS = 200000;

/** Smallest marker interval a command accepts or a loaded document may hold, mm (a marker is a physical tag on a cable). */
export const MIN_MARKER_INTERVAL_MM = 100;

export const EMPTY_ELECTRICAL: ElectricalSlice = {
  version: 1,
  specs: {},
  specOrder: [],
  runs: {},
  runOrder: [],
  cables: {},
  cableOrder: [],
  paths: {},
  converted: {},
};

export const getElectrical = (doc: Pick<CadDocument, 'systems'>): ElectricalSlice => doc.systems?.electrical ?? EMPTY_ELECTRICAL;

export const withElectrical = (doc: CadDocument, electrical: ElectricalSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, electrical },
});

/** Most ways one duct bank may have and most conduits per row / column a spec may declare (input guard, one bounds module for command and load). */
export const MAX_DUCT_BANK_WAYS = 144;
