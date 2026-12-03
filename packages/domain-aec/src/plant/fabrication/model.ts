/**
 * Piping fabrication model (plant 05 ISO, TECHNICAL_SPEC §3): the `PipingNetwork` read port every isometric algorithm consumes whatever
 * the source (routed line, legacy pipe, imported PCF), and the stored form of an imported PCF line (`doc.plant.fabrication.pcfLines`).
 * Plugin-side types (plant README D2). Coordinates and bores are world millimetres, whatever units the PCF file used.
 */

import type { PaperSize } from '@core/model/sheet';
import type { Vec3 } from '@core/model/vectors';
import type { StepStamped } from '@lib/replaySurvivors';

export const PCF_COMPONENT_TYPES = [
  'PIPE',
  'ELBOW',
  'BEND',
  'TEE',
  'OLET',
  'REDUCER-CONCENTRIC',
  'REDUCER-ECCENTRIC',
  'FLANGE',
  'FLANGE-BLIND',
  'GASKET',
  'BOLT',
  'VALVE',
  'CAP',
  'WELD',
  'SUPPORT',
  'INSTRUMENT',
] as const;

export type PcfComponentType = (typeof PCF_COMPONENT_TYPES)[number];

export const isPcfComponentType = (word: string): word is PcfComponentType => (PCF_COMPONENT_TYPES as readonly string[]).includes(word);

/** A connection point. `endType` is the PCF end-connection code as written (BW SW FL CP SC PL; other codes are kept verbatim). */
export interface NetworkPoint {
  readonly xyz: Vec3;
  readonly boreMm: number;
  readonly endType?: string;
}

export type ComponentCategory = 'fabrication' | 'erection' | 'offshore';
export type WeldKind = 'shop' | 'site' | 'field_fit';

export interface NetworkComponent {
  /** The llull id (a routed part id, or `pcf:<line>:<n>` for a component read from a PCF without UNIQUE-COMPONENT-IDENTIFIER). */
  readonly id: string;
  readonly type: PcfComponentType;
  /** COMPONENT-IDENTIFIER as the file wrote it (a name to address the component by; the writer renumbers, so it is not written back). */
  readonly identifier?: string;
  /** 0..2 END-POINTs in file order (SUPPORT, OLET, BOLT: none). */
  readonly ends: readonly NetworkPoint[];
  readonly centre?: Vec3;
  /** BRANCH1-POINT. */
  readonly branch?: NetworkPoint;
  /** SUPPORT CO-ORDS. */
  readonly coords?: Vec3;
  /** Isometric symbol key, 4 characters; absent for PIPE and for components whose key is not confirmed (llull never invents one). */
  readonly skey?: string;
  readonly itemCode?: string;
  /** MATERIALS description of `itemCode` (filled by `networkOf`, never stored on the component). */
  readonly description?: string;
  readonly category?: ComponentCategory;
  /** WELD only, from the SKEY WW / WS / WF. */
  readonly weldKind?: WeldKind;
  /** WEIGHT as written, in the file's UNITS-WEIGHT (header `UNITS-WEIGHT`, KGS by default). */
  readonly weight?: number;
  /** Legacy-derived fitting (not placed by a spec). */
  readonly derived?: true;
  /** The catalogue row it came from is not grade A (AF-32). */
  readonly unverified?: true;
  /** Attributes this model does not know, in file order, written back verbatim (a flag has the value ''). */
  readonly extra?: Readonly<Record<string, string>>;
}

export type IssueSeverity = 'error' | 'warning' | 'info';

/** A finding of a read or a derivation (stable `ISO_*` code, ids, paths, one-line fix). */
export interface IsoIssue {
  readonly code: string;
  readonly severity: IssueSeverity;
  readonly message: string;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly remediation: string;
}

/** Pipeline attributes by PCF keyword (PIPING-SPEC, INSULATION-SPEC, PROJECT-IDENTIFIER, REVISION ...), a flag has the value ''. */
export type LineAttributes = Readonly<Record<string, string>>;

/** Read port over one pipe line: components in flow order from the line start. */
export interface PipingNetwork {
  readonly lineId: string;
  readonly attributes: LineAttributes;
  readonly components: readonly NetworkComponent[];
  readonly source: 'route' | 'legacy' | 'pcf';
  readonly warnings: readonly IsoIssue[];
  /** A routed line with insulation exclusion rules: the insulation code and thickness and the per-class rules ("H 50 mm; valve bare"); printed in the isometric title block. */
  readonly insulationNote?: string;
}

/** One MATERIALS entry: `ITEM-CODE <code>` then its indented fields (DESCRIPTION ...). */
export interface PcfMaterial {
  readonly itemCode: string;
  readonly fields: Readonly<Record<string, string>>;
}

/** A record of a type this model does not know, kept verbatim and re-inserted after `after` known components. */
export interface PcfUnknownRecord {
  readonly type: string;
  /** 1-based line of the record keyword in the source file. */
  readonly line: number;
  readonly after: number;
  /** The record came after the MATERIALS block and is written after it. */
  readonly afterMaterials?: true;
  readonly text: readonly string[];
}

export type PcfUnit = 'MM' | 'INCH';

/** The four length units a file declares (bore in INCH is the nominal NPS, see `pcf/pcfUnits.ts`). Bolt units are absent when the file does not declare them. */
export interface PcfUnits {
  readonly bore: PcfUnit;
  readonly coords: PcfUnit;
  readonly boltDia?: PcfUnit;
  readonly boltLength?: PcfUnit;
}

/** A PCF line in storable form (plain JSON): the lossless image of one file on the MVP subset (§6.1). */
export interface PcfLineData {
  readonly lineId: string;
  /** Header values by keyword, without the four length units (they are in `units`). */
  readonly header: Readonly<Record<string, string>>;
  /** Units the file declared; stored coordinates and bores are mm whatever they are. */
  readonly units: PcfUnits;
  readonly attributes: LineAttributes;
  readonly components: readonly NetworkComponent[];
  readonly materials: readonly PcfMaterial[];
  readonly unknownRecords: readonly PcfUnknownRecord[];
}

/** A user-given number with the place it comes from (AF-31: no silent defaults). */
export interface Quantity {
  readonly value: number;
  readonly source: string;
}

/** Shipping limits of a spool; `lengthMm` / `widthMm` / `heightMm` form the envelope compared after sorting both triples. */
export interface SpoolLimits {
  readonly lengthMm?: number;
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly weightKg?: number;
  readonly pieces?: number;
  readonly source: string;
}

/** Document-wide fabrication rules (`set_fabrication_rules`). */
export interface FabricationRules {
  readonly weldGapMm?: Quantity;
  readonly fieldFitAllowanceMm?: Quantity;
  readonly minCutPieceMm?: Quantity;
  readonly maxSpool?: SpoolLimits;
  readonly weldPrefix?: { readonly fabrication?: string; readonly erection?: string };
  readonly spoolPrefix?: string;
}

export type FieldWeldType = 'site' | 'field_fit';

/** A weld the user added on a pipe (`add_field_weld`): the network of its line is split there (position in world mm). */
export interface FieldWeldRecord {
  readonly id: string;
  readonly lineId: string;
  readonly xyz: readonly [number, number, number];
  readonly type: FieldWeldType;
}

/** A numbered weld joint. `status: orphaned` = its joint vanished after an edit; the number is kept and never reused. */
export interface WeldRecord {
  readonly id: string;
  readonly lineId: string;
  readonly n: number;
  readonly number: string;
  readonly kind: WeldKind;
  /** The kind was set by `set_weld_type` and wins over the detected one. */
  readonly kindSet: boolean;
  readonly joint: {
    readonly xyz: readonly [number, number, number];
    readonly componentIds: readonly string[];
    readonly boreMm: number;
    readonly endType: string;
  };
  readonly status: 'active' | 'orphaned';
}

export type SpoolBreak = 'field_welds' | 'flanged_joints' | 'line_ends';

export type IsoStyle = 'check' | 'final' | 'spool';

/** The isometric of a line as defined by `define_isometric`: paper, split budget and the stored component-to-sheet assignment that keeps a re-issue stable. */
export interface IsoDefinition {
  readonly lineId: string;
  readonly style: IsoStyle;
  readonly paper: PaperSize;
  /** PIPE pieces per sheet (styles check and final); absent = one sheet. */
  readonly maxPipePiecesPerSheet?: number;
  /** Where a sheet may be cut: at a weld joint or at a flanged (bolted) joint. */
  readonly splitAt: 'weld' | 'flange';
  readonly northArrow: 'up_right' | 'up_left';
  /** Component id -> sheet number (1-based), as of the last define_isometric. */
  readonly sheetAssignment: Readonly<Record<string, number>>;
}

/** A human-signed issue of the isometric of one line (`issue_isometric`); `basisSha256` ties it to the line content it was issued for. */
export interface IssuedIsometric {
  readonly id: string;
  readonly lineId: string;
  readonly revision: string;
  readonly purpose: 'for_construction' | 'for_fabrication';
  readonly signer: string;
  readonly signatureId: string;
  readonly basisSha256: string;
  /** When the human signed: ISO-8601 UTC, host-filled and part of the signed payload. */
  readonly at: string;
  /** SHA-256 the human signed (act, line, { revision, purpose, basisSha256, at }, nonce). Self-asserted on load: nothing re-verifies it. */
  readonly payloadSha256: string;
}

/** Compact image of what an issue was signed for (`compareToIssue`): fingerprint and position per component, numbered welds, dimension strings, BOM rows. */
export interface IssueSnapshot {
  readonly components: Readonly<
    Record<string, { readonly type: string; readonly fp: string; readonly at: readonly [number, number, number] }>
  >;
  readonly welds: Readonly<Record<string, { readonly kind: WeldKind; readonly at: readonly [number, number, number] }>>;
  readonly dimensions: Readonly<Record<string, { readonly overallMm: number; readonly to: string }>>;
  readonly bom: Readonly<Record<string, { readonly quantity: number; readonly unit: 'm' | 'ea' }>>;
}

/** What a verified human issue leaves for replay: the issue minus its step-scoped id. A recorded `issue_isometric` step re-applies only an entry of the exact line, revision, purpose and content hash. */
export type IssueApproval = Omit<IssuedIsometric, 'id'> & StepStamped;

/** `doc.plant.fabrication`: absent until the first fabrication command (`import_pcf`). Spools and cut lists are derived, never stored. */
export interface FabricationModel {
  readonly version: 1;
  /** Imported lines kept as read-only data (as: pcf_line), by line id. */
  readonly pcfLines: Readonly<Record<string, PcfLineData>>;
  readonly rules?: FabricationRules;
  /** Field welds by id (ISO-M2). */
  readonly fieldWelds?: Readonly<Record<string, FieldWeldRecord>>;
  /** Numbered welds by id (`<lineId>#<n>`), orphaned ones included. */
  readonly welds?: Readonly<Record<string, WeldRecord>>;
  /** Highest weld number ever given per line (PCF HIGHEST-WELD-NUMBER). */
  readonly highestWeldNumber?: Readonly<Record<string, number>>;
  /** Spool break choice of `split_spools` per line. */
  readonly spoolBreaks?: Readonly<Record<string, readonly SpoolBreak[]>>;
  /** Isometric definition per line id (ISO-M4). */
  readonly isometrics?: Readonly<Record<string, IsoDefinition>>;
  /** Issue stamps by id (ISO-M4); the latest per line is the current one. */
  readonly issues?: Readonly<Record<string, IssuedIsometric>>;
  /** Snapshot of the content of each issue by issue id (derived from the line at issue time; removed with the issue). */
  readonly issueSnapshots?: Readonly<Record<string, IssueSnapshot>>;
  /** Ledger of verified issue acts, kept across replay (`replaySeed`) so a recorded issue_isometric step re-applies its real approval; inert for undo. */
  readonly issueLedger?: readonly IssueApproval[];
}
