/** `doc.systems.drawings` (systems 03 SVC FR-SVC-26, gap 12 S3P-M7, TR-S3P-15): view styles, label rules and drawing records of volumes / queries. mm only. */

import type { PaperSize } from '@core/model/sheet';
import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import { own, ownValues } from '../shared/own';

export const VIEW_KINDS = ['plan', 'section', 'elevation', 'detail'] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
export const DIRECTIONS = ['north', 'south', 'east', 'west'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const COLOURS = ['black', 'red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'grey', 'orange'] as const;
export type Colour = (typeof COLOURS)[number];
export const REPORTS = ['bom', 'nozzle_schedule', 'line_list', 'equipment_list', 'support_bom', 'cable_schedule'] as const;
export type Report = (typeof REPORTS)[number];
export const BORDERS = ['frame', 'none'] as const;
export type Border = (typeof BORDERS)[number];
export const DIMENSION_TARGETS = ['grid', 'equipment_centres'] as const;
export type DimensionTarget = (typeof DIMENSION_TARGETS)[number];

export type Scalar = string | number | boolean;

/** One view of a drawing: plan (top), section (seen from `direction`, objects nearer than `cutAt` removed), elevation (no cut) or detail (plan clipped to `window`, enlarged). */
export interface ViewSpec {
  readonly view: ViewKind;
  readonly direction?: Direction | undefined;
  /** Section only: the cut on the viewing axis (y for north / south, x for east / west), mm; default the middle of the drawing window. */
  readonly cutAt?: number | undefined;
  /** Detail only: plan window `[x, y]` corners, mm. */
  readonly window?: { readonly min: Vec2; readonly max: Vec2 } | undefined;
}

export interface Graphic {
  /** Draw every body as its outline (default when nothing else is set). */
  readonly outline?: boolean | undefined;
  /** Draw the centreline only (single line). */
  readonly single?: boolean | undefined;
  /** Pipes of DN at or above this are drawn as outline (double line), smaller ones single line. */
  readonly doubleLineFromDn?: number | undefined;
  readonly hidden?: boolean | undefined;
  /** Draw the parts of the object that lie behind another drawn object dashed (default: removed). */
  readonly showHidden?: boolean | undefined;
  readonly centreLine?: boolean | undefined;
  readonly colour?: Colour | undefined;
}

export interface DimensionRule {
  readonly to?: DimensionTarget | undefined;
  /** Add the centreline (runs) or top (other objects) elevation text. */
  readonly elevations?: boolean | undefined;
}

export interface StyleRule {
  readonly filter: { readonly kinds: readonly string[]; readonly properties?: Readonly<Record<string, Scalar>> | undefined };
  readonly graphic: Graphic;
  /** Each entry is a label rule id or an inline template. */
  readonly label?: readonly string[] | undefined;
  readonly dimension?: DimensionRule | undefined;
}

export interface ViewStyle {
  readonly id: string;
  readonly rules: readonly StyleRule[];
  /** Views a drawing gets when `create_*` gives none. */
  readonly defaultViews?: readonly ViewSpec[] | undefined;
}

export interface LabelRule {
  readonly id: string;
  readonly template: string;
}

export type DrawingSource =
  | { readonly kind: 'volume'; readonly spaceId: string }
  | {
      readonly kind: 'query';
      readonly objectKind: string;
      readonly properties?: Readonly<Record<string, Scalar>> | undefined;
      readonly objectId: string;
      readonly objectTag: string;
    };

/** What a drawing stored of one drawn object at its last generation: hash of its data and its clipped bounds (for revision clouds of removed objects). */
export interface ObjectStamp {
  readonly hash: string;
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface Cloud {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface DrawingRecord {
  readonly id: string;
  readonly name: string;
  readonly source: DrawingSource;
  readonly viewStyle: string;
  readonly views: readonly ViewSpec[];
  readonly paper: PaperSize;
  readonly scale?: number | undefined;
  readonly border: Border;
  readonly reports: readonly Report[];
  /** Query drawings: margin around the object, mm. */
  readonly margin: number;
  /** Key plan: ids of the drawing volumes drawn in the corner. */
  readonly keyPlan?: readonly string[] | undefined;
  readonly contentHash: string;
  readonly svgHash: string;
  readonly revision: number;
  readonly clouds: readonly Cloud[];
  readonly objects: Readonly<Record<string, ObjectStamp>>;
}

export interface DrawingsSlice {
  readonly version: 1;
  readonly viewStyles: Readonly<Record<string, ViewStyle>>;
  readonly styleOrder: readonly string[];
  readonly labelRules: Readonly<Record<string, LabelRule>>;
  readonly labelRuleOrder: readonly string[];
  readonly drawings: Readonly<Record<string, DrawingRecord>>;
  readonly drawingOrder: readonly string[];
}

export const EMPTY_DRAWINGS: DrawingsSlice = {
  version: 1,
  viewStyles: {},
  styleOrder: [],
  labelRules: {},
  labelRuleOrder: [],
  drawings: {},
  drawingOrder: [],
};

export const getDrawings = (doc: Pick<CadDocument, 'systems'>): DrawingsSlice => doc.systems?.drawings ?? EMPTY_DRAWINGS;

export const withDrawings = (doc: CadDocument, drawings: DrawingsSlice): CadDocument => ({ ...doc, systems: { ...doc.systems, drawings } });

export const drawingsOf = (slice: DrawingsSlice): DrawingRecord[] => ownValues(slice.drawings, slice.drawingOrder);

/** The drawing whose id or (unique) name is `reference`; id wins. */
export function findDrawing(slice: DrawingsSlice, reference: string): DrawingRecord | undefined {
  return own(slice.drawings, reference) ?? drawingsOf(slice).find((drawing) => drawing.name === reference);
}

/** Short name of a view (`plan`, `section south`): the caption on the sheet and the suffix of a drawing name. */
export const viewLabel = (spec: ViewSpec): string =>
  spec.view === 'plan' || spec.view === 'detail' ? spec.view : `${spec.view} ${spec.direction ?? 'south'}`;
