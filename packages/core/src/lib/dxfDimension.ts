/**
 * R2000 DIMENSION entity and DIMSTYLE record groups (the writer side of `export_dxf` dimensions): the dimension types, their subclass
 * markers and definition points, and a style record from the handful of fields llull dimension styles carry.
 * @layer lib
 */

import type { Vec2 } from '../model/vectors';
import { toDegrees } from './angle';
import { LLULL_APP } from './dxfReadShapes';

type Group = readonly [code: number, value: string | number];

/** DXF dimension type (group 70, without the +32 / +128 flags): 0 rotated / horizontal / vertical, 1 aligned, 2 angular (2 lines), 3 diameter, 4 radius, 5 angular (3 points). */
export type DxfDimensionType = 0 | 1 | 2 | 3 | 4 | 5;

/** Group 70 flags: the anonymous block belongs to this dimension only (32), and the text sits at the given point (128). */
const BLOCK_OWNED = 32;
const TEXT_AT_USER_POINT = 128;
/** Group 71: text attachment point 5 = middle centre. */
const ATTACH_MIDDLE_CENTER = 5;

export interface DxfDimensionSpec {
  readonly type: DxfDimensionType;
  /** DIMSTYLE name (declared with `declareDimStyle`). */
  readonly styleName: string;
  /** Group 42: the measured value (a length, or radians for an angular dimension, as AutoCAD and ezdxf store it). */
  readonly measurement: number;
  /** Group 11: the middle of the text. */
  readonly textAt: Vec2;
  /** Group 1: explicit text, `<>` standing for the measurement; null = the measurement as the style formats it. */
  readonly text: string | null;
  /** Group 10 definition point and the 13 / 14 / 15 / 16 points the type uses. */
  readonly points: { readonly p10: Vec2; readonly p13?: Vec2; readonly p14?: Vec2; readonly p15?: Vec2; readonly p16?: Vec2 };
  /** Group 50 for type 0: direction of the dimension line, radians. */
  readonly angle?: number;
}

type Xy = (base: number, point: Vec2, z: number) => Group[];

const SUBCLASS: Readonly<Record<DxfDimensionType, readonly string[]>> = {
  0: ['AcDbAlignedDimension', 'AcDbRotatedDimension'],
  1: ['AcDbAlignedDimension'],
  2: ['AcDb2LineAngularDimension'],
  3: ['AcDbDiametricDimension'],
  4: ['AcDbRadialDimension'],
  5: ['AcDb3PointAngularDimension'],
};

/**
 * The groups of a DIMENSION entity after the common AcDbEntity ones: AcDbDimension (block name, definition point, text point, type, style,
 * text override, measurement) then the type's subclass.
 * @invariant group 70 = type + 32 (own block) + 128 (text position given); group 2 names the anonymous block `*D<n>`
 */
export function dimensionGroups(spec: DxfDimensionSpec, blockName: string, z: number, xy: Xy): Group[] {
  const { p10, p13, p14, p15, p16 } = spec.points;
  const subclass: Group[] = [
    [100, SUBCLASS[spec.type][0] as string],
    ...(p13 === undefined ? [] : xy(13, p13, z)),
    ...(p14 === undefined ? [] : xy(14, p14, z)),
    ...(p15 === undefined ? [] : xy(15, p15, z)),
    ...(p16 === undefined ? [] : xy(16, p16, z)),
    ...(spec.type === 3 || spec.type === 4 ? ([[40, 0]] as Group[]) : []),
    ...(spec.type === 0 && spec.angle !== undefined ? ([[50, toDegrees(spec.angle)]] as Group[]) : []),
    ...(spec.type === 0 ? ([[100, 'AcDbRotatedDimension']] as Group[]) : []),
  ];
  return [
    [100, 'AcDbDimension'],
    [2, blockName],
    ...xy(10, p10, z),
    ...xy(11, spec.textAt, z),
    [70, spec.type + BLOCK_OWNED + TEXT_AT_USER_POINT],
    [71, ATTACH_MIDDLE_CENTER],
    ...(spec.text === null ? [] : ([[1, spec.text]] as Group[])),
    [3, spec.styleName],
    [42, spec.measurement],
    ...subclass,
  ];
}

/** The fields of a DIMSTYLE record (the llull dimension style fields with their defaults filled in). */
export interface DxfDimStyleDef {
  /** DIMTXT. */
  readonly textHeight: number;
  /** DIMASZ (and DIMTSZ for a tick). */
  readonly arrowSize: number;
  /** llull arrow shape: tick -> DIMTSZ, none -> DIMASZ 0, the rest -> AutoCAD's default closed arrow; kept exactly in the record's `LLULL` data. */
  readonly arrowStyle: 'open' | 'closed' | 'tick' | 'dot' | 'none';
  /** DIMEXO. */
  readonly extensionGap: number;
  /** DIMEXE. */
  readonly extensionBeyond: number;
  /** DIMDEC. */
  readonly decimals: number;
  /** DIMADEC. */
  readonly angularDecimals: number;
  /** DIMDSEP. */
  readonly separator: '.' | ',';
  /** DIMPOST: `prefix<>suffix`. */
  readonly post: string;
}

/** AutoCAD's STANDARD style numbers (millimetre drawings): what a file without llull dimensions gets. */
export const DEFAULT_DIM_STYLE: DxfDimStyleDef = {
  textHeight: 2.5,
  arrowSize: 2.5,
  arrowStyle: 'closed',
  extensionGap: 0.625,
  extensionBeyond: 1.25,
  decimals: 2,
  angularDecimals: 0,
  separator: '.',
  post: '',
};

/** Prefix of the `LLULL` extended-data string that keeps the exact llull arrow shape of a DIMSTYLE. */
export const DIMSTYLE_ARROW_TAG = 'arrow:';

// prettier-ignore
/** The groups of one DIMSTYLE record after its subclass markers (name, flags, text, then every variable AutoCAD requires), and its extended data. */
export function dimStyleGroups(name: string, def: DxfDimStyleDef): Group[] {
  const tick = def.arrowStyle === 'tick';
  return [
    [2, name], [70, 0], [3, def.post], [4, ''],
    [40, 1], [41, def.arrowStyle === 'none' ? 0 : def.arrowSize], [42, def.extensionGap], [43, 3.75], [44, def.extensionBeyond],
    [45, 0], [46, 0], [47, 0], [48, 0],
    [140, def.textHeight], [141, def.arrowSize], [142, tick ? def.arrowSize : 0], [143, 0.03937007874], [144, 1], [145, 0], [146, 1],
    [147, def.textHeight / 4], [148, 0],
    [71, 0], [72, 0], [73, 1], [74, 1], [75, 0], [76, 0], [77, 0], [78, 0], [79, 3],
    [170, 0], [171, 3], [172, 1], [173, 0], [174, 0], [175, 0], [176, 0], [177, 0], [178, 0], [179, def.angularDecimals],
    [271, def.decimals], [272, def.decimals], [273, 2], [274, 3], [275, 0], [276, 0], [277, 2], [278, def.separator.charCodeAt(0)],
    [279, 0], [280, 0], [281, 0], [282, 0], [283, 0], [284, 8], [285, 0], [286, 0], [288, 0], [289, 3], [371, -2], [372, -2],
    [1001, LLULL_APP], [1000, 'dimstyle'], [1000, `${DIMSTYLE_ARROW_TAG}${def.arrowStyle}`],
  ];
}
