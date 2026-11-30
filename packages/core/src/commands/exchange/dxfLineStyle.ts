/** DXF names and units of the EN11 line style: linetypes (LTYPE table, group 6), lineweights (group 370), linetype scale (group 48). */

import {
  LINETYPE_NAMES,
  LINETYPE_PATTERNS,
  LINEWEIGHTS_MM,
  type LinetypeName,
  type Lineweight,
  isLinetypeScale,
} from '../../model/layerStyle';
import type { Layer } from '../../model/types';
import type { Dxf2000Writer, DxfStyle } from '../../lib/dxf2000';

const DXF_NAMES: Readonly<Record<LinetypeName, string>> = {
  continuous: 'Continuous',
  dashed: 'DASHED',
  hidden: 'HIDDEN',
  center: 'CENTER',
  phantom: 'PHANTOM',
  dot: 'DOT',
  dashdot: 'DASHDOT',
};

const DESCRIPTIONS: Readonly<Record<LinetypeName, string>> = {
  continuous: 'Solid line',
  dashed: 'Dashed __ __ __ __',
  hidden: 'Hidden __ __ __ __',
  center: 'Center ____ _ ____ _',
  phantom: 'Phantom ____ _ _ ____ _ _',
  dot: 'Dot . . . . . .',
  dashdot: 'Dash dot __ . __ . __',
};

/** Declares the LTYPE entry of `linetype` (Continuous is always in the table) and returns its DXF name. */
export function dxfLinetype(writer: Dxf2000Writer, linetype: LinetypeName, mmPerUnit: number): string {
  if (linetype === 'continuous') return DXF_NAMES.continuous;
  const elements = LINETYPE_PATTERNS[linetype].map((length, index) => (index % 2 === 0 ? length : -length) / mmPerUnit);
  return writer.declareLinetype(DXF_NAMES[linetype], { description: DESCRIPTIONS[linetype], elements });
}

/** Group 370 value: hundredths of a millimetre. */
export const dxfLineweight = (mm: Lineweight): number => Math.round(mm * 100);

/** Own-style part of `DxfStyle` for an entity: its linetype / lineweight overrides, and the layer's scale when the pattern is dashed. */
export function entityDxfStyle(
  writer: Dxf2000Writer,
  entity: { readonly linetype: LinetypeName | null; readonly lineweight: Lineweight | null },
  layer: { readonly linetype: LinetypeName | null; readonly linetypeScale: number },
  mmPerUnit: number,
): Pick<DxfStyle, 'linetype' | 'lineweight' | 'linetypeScale'> {
  const effective = entity.linetype ?? layer.linetype ?? 'continuous';
  return {
    ...(entity.linetype === null ? {} : { linetype: dxfLinetype(writer, entity.linetype, mmPerUnit) }),
    ...(entity.lineweight === null ? {} : { lineweight: dxfLineweight(entity.lineweight) }),
    ...(effective !== 'continuous' && layer.linetypeScale !== 1 ? { linetypeScale: layer.linetypeScale } : {}),
  };
}

/** Prefix families other CAD programs use for the same pattern (`DASHED2`, `HIDDENX2`, `CENTER2`, `ACAD_ISO02W100`, …). */
const FAMILIES: ReadonlyArray<readonly [string, LinetypeName]> = [
  ['DASHDOT', 'dashdot'],
  ['DASHED', 'dashed'],
  ['HIDDEN', 'hidden'],
  ['CENTER', 'center'],
  ['PHANTOM', 'phantom'],
  ['DOT', 'dot'],
  ['CONTINUOUS', 'continuous'],
  // ISO linetypes (acadiso.lin): 02 dashed, 03 dash space, 04 long dash dot, 05 long dash double dot, 07 dotted, 08 long dash short dash,
  // 09 long dash double short dash, 10 dash dot. 06 and 11-15 have no llull pattern (ByLayer).
  ['ACAD_ISO02', 'dashed'],
  ['ACAD_ISO03', 'dashed'],
  ['ACAD_ISO04', 'center'],
  ['ACAD_ISO05', 'phantom'],
  ['ACAD_ISO07', 'dot'],
  ['ACAD_ISO08', 'center'],
  ['ACAD_ISO09', 'phantom'],
  ['ACAD_ISO10', 'dashdot'],
];

/** The linetype of a DXF name; undefined for ByLayer / ByBlock and names llull has no pattern for. */
export function linetypeFromDxf(name: string | null): LinetypeName | undefined {
  if (name === null) return undefined;
  const upper = name.trim().toUpperCase();
  const exact = LINETYPE_NAMES.find((candidate) => candidate === upper.toLowerCase());
  return exact ?? FAMILIES.find(([prefix]) => upper.startsWith(prefix))?.[1];
}

/** The ISO lineweight nearest to a group-370 value (hundredths of a mm); undefined for the ByLayer / ByBlock / default codes (< 0). */
export function lineweightFromDxf(raw: number): Lineweight | undefined {
  if (!(raw >= 0)) return undefined;
  const mm = raw / 100;
  return LINEWEIGHTS_MM.reduce((best, candidate) => (Math.abs(candidate - mm) < Math.abs(best - mm) ? candidate : best));
}

/** Layer scale from a group-48 value; undefined when it is 1 or out of range. */
export const scaleFromDxf = (value: number): number | undefined => (value !== 1 && isLinetypeScale(value) ? value : undefined);

interface DxfLineStyleSource {
  readonly linetype: string | null;
  readonly lineweight: number;
}

/** Layer fields of a DXF layer record: its linetype (when not continuous), lineweight and plotting flag. */
export function layerStyleFromDxf(style: (DxfLineStyleSource & { readonly plot: boolean }) | undefined): Partial<Layer> {
  if (style === undefined) return {};
  const [linetype, lineweight] = [linetypeFromDxf(style.linetype), lineweightFromDxf(style.lineweight)];
  return {
    ...(linetype === undefined || linetype === 'continuous' ? {} : { linetype }),
    ...(lineweight === undefined ? {} : { lineweight }),
    ...(style.plot ? {} : { plot: false }),
  };
}

/** Own style of an imported entity: what differs from its layer (an entity that repeats its layer's linetype / weight is ByLayer). */
export function entityStyleFromDxf(
  own: DxfLineStyleSource,
  layer: Layer | undefined,
): { linetype?: LinetypeName; lineweight?: Lineweight } {
  const [linetype, lineweight] = [linetypeFromDxf(own.linetype), lineweightFromDxf(own.lineweight)];
  return {
    ...(linetype === undefined || linetype === (layer?.linetype ?? 'continuous') ? {} : { linetype }),
    ...(lineweight === undefined || lineweight === layer?.lineweight ? {} : { lineweight }),
  };
}
