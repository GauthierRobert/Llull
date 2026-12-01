/**
 * The Smart 3D option set of `export_ifc` (plant 11 S3D, TECHNICAL_SPEC §5.3): the plant origin offset and rotation in the IfcSite placement, the mapped
 * Plant / Area names of the site and the building, the `Pset_llullS3D.S3D_SystemPath` of a classified product, the IFC4 class mapping of equipment, and the
 * entity facts of the IFC4 schema (`data/ifc4_entity_names.json`, generated from IfcOpenShell's IFC4 schema). Pure; read by `ifcBuild.ts`.
 * @invariant every placement but the site's stays relative, so resolved coordinates are plant coordinates; no georeference entity is written
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import type { PlantIfcObject } from '../../plant/data/view';
import type { S3dModel } from '../../plant/interop/s3d/model';
import { lookupRow, rowText } from '../../plant/interop/s3d/view';
import schema from './data/ifc4_entity_names.json' with { type: 'json' };
import { type Context, ifcReal, ifcString } from './ifcStep';

/** Upper-case names of the entities of the IFC4 schema (STEP writes them upper case). */
export const IFC4_ENTITIES: ReadonlySet<string> = new Set(schema.entities.map((name) => name.toUpperCase()));

/** Upper-case names of the IFC4 entities that carry a GlobalId first (everything under IfcRoot). */
export const IFC4_ROOTED: ReadonlySet<string> = new Set(schema.rooted.map((name) => name.toUpperCase()));

const PREDEFINED: Readonly<Record<string, readonly string[]>> = schema.predefinedTypes;

/** True when the IFC4 schema has `entity` (`IfcTank`) with `predefined` among the values of its PredefinedType enumeration. */
export const ifc4Accepts = (entity: string, predefined: string): boolean =>
  Object.hasOwn(PREDEFINED, entity) && (PREDEFINED[entity] as readonly string[]).includes(predefined);

export interface SpatialRename {
  readonly entity: 'IfcSite' | 'IfcBuilding';
  readonly from: string;
  readonly to: string;
}

/** What `export_ifc` writes for the S3D profile (resolved once per run from the profile and the mapping tables). */
export interface IfcS3dRun {
  /** Plant origin offset in the IFC length unit (mm), (0, 0, 0) without `site_placement`. */
  readonly offsetMm: readonly [number, number, number];
  /** Rotation of the model about +Z in the plant frame, degrees counter-clockwise (0 without `site_placement`). */
  readonly rotationDeg: number;
  readonly siteName: string;
  readonly buildingName: string;
  readonly renames: readonly SpatialRename[];
  /** `Plant\Area\Unit` of a plant object through the `hierarchy` table, null when no row matches (FR-S3D-04: never guessed). */
  readonly systemPath: (plant: PlantIfcObject) => string | null;
}

const SYSTEM_PATH_SEPARATOR = '\\';

/** First hierarchy row (table order) with a non-empty system path: its Plant segment names the site, its Area segment the building. */
function mappedNames(s3d: S3dModel): { readonly site: string | null; readonly building: string | null } {
  const path = (s3d.tables.hierarchy?.rows ?? []).map((row) => rowText(row, 's3dSystemPath')).find((text) => text.trim() !== '');
  const segments = (path ?? '').split(SYSTEM_PATH_SEPARATOR).map((segment) => segment.trim());
  return { site: segments[0] || null, building: segments[1] || null };
}

/** The candidates of a plant object in the `llullNode` column: its path, each ancestor path, then the code of its own node. */
function nodeKeys(path: string): string[] {
  const codes = path.split('/').filter((code) => code !== '');
  const ancestors = codes.map((_, index) => codes.slice(0, codes.length - index).join('/'));
  return [...ancestors, ...(codes.length > 0 ? [codes[codes.length - 1] as string] : [])];
}

export function ifcS3dRun(s3d: S3dModel, projectName: string): IfcS3dRun {
  const { origin } = s3d.profile;
  const placed = origin.mode === 'site_placement';
  const names = mappedNames(s3d);
  const siteName = names.site ?? 'Site';
  const buildingName = names.building ?? projectName;
  const renames: SpatialRename[] = [
    ...(siteName === 'Site' ? [] : [{ entity: 'IfcSite' as const, from: 'Site', to: siteName }]),
    ...(buildingName === projectName ? [] : [{ entity: 'IfcBuilding' as const, from: projectName, to: buildingName }]),
  ];
  return {
    offsetMm: placed ? [origin.offsetM[0] * 1000, origin.offsetM[1] * 1000, origin.offsetM[2] * 1000] : [0, 0, 0],
    rotationDeg: placed ? origin.rotationDeg : 0,
    siteName,
    buildingName,
    renames,
    systemPath: (plant) => {
      for (const key of nodeKeys(plant.path)) {
        const text = rowText(lookupRow(s3d, 'hierarchy', { llullNode: key }), 's3dSystemPath');
        if (text !== '') return text;
      }
      return null;
    },
  };
}

/** IfcSite placement: the plant offset as location, `RefDirection (cos θ, sin θ, 0)` (the model's +X in plant axes). */
export function s3dSitePlacement(context: Context, run: IfcS3dRun): string {
  const { writer } = context;
  const [x, y, z] = run.offsetMm;
  const location = writer.add(`IFCCARTESIANPOINT((${ifcReal(x)},${ifcReal(y)},${ifcReal(z)}))`);
  const radians = (run.rotationDeg * Math.PI) / 180;
  const reference =
    run.rotationDeg === 0 ? context.xAxis : writer.add(`IFCDIRECTION((${ifcReal(Math.cos(radians))},${ifcReal(Math.sin(radians))},0.))`);
  return writer.add(`IFCLOCALPLACEMENT($,${writer.add(`IFCAXIS2PLACEMENT3D(${location},${context.zAxis},${reference})`)})`);
}

export type Box3 = { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };

/** Axis-aligned box, in metres, of the model box `model` (metres) after the rotation about +Z and the offset of `run`. */
export function plantBox(model: Box3, run: IfcS3dRun): Box3 {
  const radians = (run.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const xs = [model.min[0], model.max[0]];
  const ys = [model.min[1], model.max[1]];
  const corners = xs.flatMap((x) => ys.map((y): [number, number] => [x * cos - y * sin, x * sin + y * cos]));
  const offset = run.offsetMm.map((value) => value / 1000);
  const cornerX = corners.map((corner) => corner[0] + (offset[0] as number));
  const cornerY = corners.map((corner) => corner[1] + (offset[1] as number));
  return {
    min: [minOf(cornerX), minOf(cornerY), model.min[2] + (offset[2] as number)],
    max: [maxOf(cornerX), maxOf(cornerY), model.max[2] + (offset[2] as number)],
  };
}

const GUID_FIRST = /^[A-Z0-9]+\('[0-9A-Za-z_$]{22}',/;
const TAG_INDEX = 7;
const NAME_INDEX = 2;

/** Offsets `[start, end)` of the first `limit` top-level arguments of a STEP record (strings and nested lists respected). */
function argumentSpans(entity: string, limit: number): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  let depth = 0;
  let inString = false;
  let start = entity.indexOf('(') + 1;
  for (let at = start; at < entity.length && spans.length < limit; at++) {
    const code = entity.charCodeAt(at);
    if (inString) {
      if (code === 39) {
        if (entity.charCodeAt(at + 1) === 39) at++;
        else inString = false;
      }
    } else if (code === 39) inString = true;
    else if (code === 40) depth++;
    else if (code === 41 && depth > 0) depth--;
    else if ((code === 44 && depth === 0) || (code === 41 && depth === 0)) {
      spans.push([start, at]);
      start = at + 1;
    }
  }
  return spans;
}

/**
 * Name rule of a product record (§5.3): trimmed, and when empty the `Tag` (plant tag, else the llull id; for a spatial element the long name). A record
 * that is not a rooted element with a Tag, or whose name is already set, is returned as is.
 */
export function fillEmptyName(entity: string): string {
  if (!GUID_FIRST.test(entity)) return entity;
  const spans = argumentSpans(entity, TAG_INDEX + 1);
  const name = spans[NAME_INDEX];
  const tag = spans[TAG_INDEX];
  if (name === undefined || tag === undefined) return entity;
  const written = entity.slice(name[0], name[1]);
  const tagText = entity.slice(tag[0], tag[1]);
  const blank = written === '$' || written.trim() === "''" || /^'\s*'$/.test(written);
  if (!blank && !written.startsWith("'")) return entity;
  const trimmed = blank ? '' : `'${written.slice(1, -1).trim()}'`;
  const replacement = blank ? (tagText.startsWith("'") && tagText.trim() !== "''" ? tagText : written) : trimmed;
  return replacement === written ? entity : `${entity.slice(0, name[0])}${replacement}${entity.slice(name[1])}`;
}

/** `Pset_llullS3D.S3D_SystemPath` of the products of a classified element (one property set per product). */
export function addSystemPath(context: Context, seed: string, products: readonly { readonly ref: string }[], path: string): void {
  const { writer } = context;
  products.forEach((product, index) => {
    const owner = `${seed}:s3d:${index}`;
    const property = writer.add(
      `IFCPROPERTYSINGLEVALUE('S3D_SystemPath','Smart 3D system path Plant\\\\Area\\\\Unit from the hierarchy table',IFCLABEL(${ifcString(path)}),$)`,
    );
    const set = writer.add(`IFCPROPERTYSET('${context.guid(`${owner}:pset`)}',$,'Pset_llullS3D',$,(${property}))`);
    writer.add(`IFCRELDEFINESBYPROPERTIES('${context.guid(`${owner}:rel-pset`)}',$,$,$,(${product.ref}),${set})`);
  });
}
