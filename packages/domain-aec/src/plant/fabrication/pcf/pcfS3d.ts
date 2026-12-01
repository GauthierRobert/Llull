/**
 * The Smart 3D profile of `export_pcf` (plant 11 S3D, TECHNICAL_SPEC §5.4): the mapped `PIPING-SPEC`, nominal bores, `ITEM-CODE` on all components or none, the
 * confirmed or mapped `SKEY`, the plant offset and rotation of the coordinates, the optional short-code attribute and the sidecar `<line>.s3dmap.csv`. Pure.
 * @invariant a component, spec or size the tables do not know is written as it is and reported by the rules (S3D-PIP-05..07), never guessed; ITEM-CODE is on every
 *   component or on none; PCF is a hand-off, not a native Smart 3D import
 */

import { toCsv } from '@lib/csv';
import { dnToNps, parseDn } from '../../catalog/nominal';
import type { MappingRow, S3dModel, S3dProfile } from '../../interop/s3d/model';
import { lookupRow, rowText } from '../../interop/s3d/view';
import type { NetworkComponent, NetworkPoint, PcfLineData, PcfMaterial, PcfUnits } from '../model';
import { boreFromMm } from './pcfUnits';

/** Types that carry no commodity and no short code (a weld, a support). */
const UNMAPPED_TYPES: ReadonlySet<string> = new Set(['WELD', 'SUPPORT']);

export const isMappedType = (component: NetworkComponent): boolean => !UNMAPPED_TYPES.has(component.type);

/** `PIPE` bore of the written PCF (`4`, `1.5`) and the key a `size` row may use (`1-1/2`). */
export interface Nominal {
  readonly text: string;
  readonly value: number;
  readonly key: string;
}

/** The nominal size of a DN (mm) in the NPD system: the NPS through the llull pairing (`in`) or the DN itself (`mm`); null when it is no nominal size. */
export function nominalOf(boreMm: number, npdSystem: 'in' | 'mm'): Nominal | null {
  const dn = parseDn(boreMm);
  if (dn === null) return null;
  if (npdSystem === 'mm') return { text: String(dn.value), value: dn.value, key: dn.key };
  const nps = dnToNps(dn);
  return nps === null ? null : { text: String(nps.value), value: nps.value, key: nps.key };
}

/** The bores (mm) of a component: its end points, then the branch. */
export const borePoints = (component: NetworkComponent): NetworkPoint[] => [
  ...component.ends,
  ...(component.branch === undefined ? [] : [component.branch]),
];

export const endTypeOf = (component: NetworkComponent): string => component.ends[0]?.endType ?? component.branch?.endType ?? '';

/** The `component` row of a component: an exact catalogue-key row first (the full key or one of its segments), then the wildcard rows. */
export function componentRowOf(s3d: S3dModel | null, component: NetworkComponent, catalogueKey: string | undefined): MappingRow | null {
  const endType = endTypeOf(component);
  const base = { pcfType: component.type, ...(endType === '' ? {} : { endType }) };
  const keys = catalogueKey === undefined ? [] : [catalogueKey, ...catalogueKey.split('/')];
  for (const llullKey of keys) {
    const row = lookupRow(s3d, 'component', { ...base, llullKey });
    if (row !== null && rowText(row, 'llullKey') !== '*') return row;
  }
  return lookupRow(s3d, 'component', base);
}

/** The `size` row of a nominal size under the mapped spec (the NPS as a number or as its fraction key). */
export const sizeRowOf = (s3d: S3dModel | null, s3dSpec: string, npdSystem: 'in' | 'mm', nominal: Nominal): MappingRow | null =>
  lookupRow(s3d, 'size', { s3dSpec, npdSystem, npd: nominal.value }) ?? lookupRow(s3d, 'size', { s3dSpec, npdSystem, npd: nominal.key });

/** The `spec` row's S3D spec name of a llull spec, '' when unmapped. */
export const s3dSpecOf = (s3d: S3dModel | null, llullSpec: string): string => rowText(lookupRow(s3d, 'spec', { llullSpec }), 's3dSpec');

/** The units an S3D PCF is written in: the profile's bore and coordinate units, bolt units following the coordinates. */
export const s3dUnits = (profile: S3dProfile): PcfUnits => ({
  bore: profile.pcf.units.bore,
  coords: profile.pcf.units.coords,
  boltDia: profile.pcf.units.coords,
  boltLength: profile.pcf.units.coords,
});

type V3 = readonly [number, number, number];

/** Model -> plant coordinates: rotation about +Z (degrees counter-clockwise) then the offset (mm); the identity without `site_placement`. */
function transformer(profile: S3dProfile): (point: V3) => V3 {
  const { origin } = profile;
  if (origin.mode !== 'site_placement') return (point) => point;
  const radians = (origin.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const [dx, dy, dz] = origin.offsetM.map((value) => value * 1000) as [number, number, number];
  return ([x, y, z]) => [x * cos - y * sin + dx, x * sin + y * cos + dy, z + dz];
}

export interface S3dPcfLine {
  readonly data: PcfLineData;
  readonly units: PcfUnits;
  /** The S3D spec written as PIPING-SPEC (the llull one when unmapped). */
  readonly spec: string;
  /** Distinct bores as written, ascending. */
  readonly boreValues: readonly string[];
  readonly itemCodeCoverage: 'all' | 'none' | 'partial';
  readonly sidecar: { readonly name: string; readonly content: string };
}

export interface S3dPcfInput {
  readonly data: PcfLineData;
  /** File stem (`100-P-1001-CS150`): the sidecar is `<stem>.s3dmap.csv`. */
  readonly stem: string;
  /** Component id -> llull catalogue row key (`CS150/elbowLR/DN100`) of the routed parts. */
  readonly catalogueKeys: ReadonlyMap<string, string>;
  readonly s3d: S3dModel;
}

const SIDECAR_COLUMNS = ['componentId', 'pcfType', 'endType', 'npd', 's3dSpec', 's3dShortCode', 'commodityCode'] as const;

/** The line as the S3D profile writes it. */
export function mapPcfLine(input: S3dPcfInput): S3dPcfLine {
  const { data, s3d } = input;
  const { profile } = s3d;
  const place = transformer(profile);
  const movePoint = (point: NetworkPoint): NetworkPoint => ({ ...point, xyz: place(point.xyz) });
  const llullSpec = data.attributes['PIPING-SPEC'] ?? '';
  const mapped = s3dSpecOf(s3d, llullSpec);
  const spec = mapped === '' ? llullSpec : mapped;
  const rows = data.components.map((component) =>
    isMappedType(component) ? componentRowOf(s3d, component, input.catalogueKeys.get(component.id)) : null,
  );
  const commodity = profile.pcf.itemCode === 'commodity';
  const wanted = data.components.filter(isMappedType);
  const codes = data.components.map((component, index) =>
    !isMappedType(component) ? undefined : commodity ? rowText(rows[index] ?? null, 'commodityCode') || undefined : component.itemCode,
  );
  const keep = profile.pcf.itemCode !== 'none' && wanted.every((component) => codes[data.components.indexOf(component)] !== undefined);
  const slot = profile.pcf.shortCodeAttribute;
  const components = data.components.map((component, index): NetworkComponent => {
    const row = rows[index] ?? null;
    const { itemCode: _kept, skey: own, ...rest } = component;
    const skey = own ?? (rowText(row, 'skey') || undefined);
    const shortCode = rowText(row, 's3dShortCode');
    const code = codes[index];
    return {
      ...rest,
      ends: component.ends.map(movePoint),
      ...(component.centre === undefined ? {} : { centre: place(component.centre) }),
      ...(component.branch === undefined ? {} : { branch: movePoint(component.branch) }),
      ...(component.coords === undefined ? {} : { coords: place(component.coords) }),
      ...(skey === undefined ? {} : { skey }),
      ...(keep && code !== undefined ? { itemCode: code } : {}),
      ...(slot === undefined || shortCode === '' ? {} : { extra: { ...component.extra, [slot]: shortCode } }),
    };
  });
  const described = new Map(data.materials.map((material) => [material.itemCode, material]));
  const materials: PcfMaterial[] = [];
  if (keep)
    for (const [index, component] of data.components.entries()) {
      const code = components[index]?.itemCode;
      if (code === undefined || materials.some((material) => material.itemCode === code)) continue;
      materials.push({ itemCode: code, fields: described.get(component.itemCode ?? '')?.fields ?? {} });
    }
  const units = s3dUnits(profile);
  const boreText = (point: NetworkPoint): string => String(boreFromMm(point.boreMm, units.bore));
  const bores = new Set(components.flatMap((component) => borePoints(component).map(boreText)));
  const coverage = components.filter(isMappedType);
  const withCode = coverage.filter((component) => component.itemCode !== undefined).length;
  const sidecarRows = components.flatMap((component, index) =>
    isMappedType(component)
      ? [
          [
            component.id,
            component.type,
            endTypeOf(component),
            borePoints(component)[0] === undefined ? '' : boreText(borePoints(component)[0] as NetworkPoint),
            spec,
            rowText(rows[index] ?? null, 's3dShortCode'),
            rowText(rows[index] ?? null, 'commodityCode'),
          ],
        ]
      : [],
  );
  return {
    data: { ...data, attributes: { ...data.attributes, 'PIPING-SPEC': spec }, components, materials: keep ? materials : [] },
    units,
    spec,
    boreValues: [...bores].sort((a, b) => Number(a) - Number(b)),
    itemCodeCoverage: withCode === 0 ? 'none' : withCode === coverage.length ? 'all' : 'partial',
    sidecar: { name: `${input.stem}.s3dmap.csv`, content: toCsv(SIDECAR_COLUMNS, sidecarRows) },
  };
}
