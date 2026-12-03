/**
 * The objects a drawing can show: every `spaceObjects` object (building elements and routed groups of every registered clash source) classified into a drawing kind
 * (`pipe_run`, `duct_run`, `tray_run`, `support`, `equipment`, building categories) with the properties label templates and filters read (FR-S3P-35, FR-S3P-36).
 * @invariant read-only; equipment nozzle rows are read from the element's plant data without depending on its type
 */

// @invariant display-mesh: extents of elements without clash boxes come from the evaluated display triangles (chord error well under a millimetre on these slabs, footings and panels); a drawing is a picture, not an analysis

import type { CadDocument } from '@core/model/types';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { isRecord } from '@lib/isRecord';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../electrical/model';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';
import { spaceObjects, type SpaceObject } from '../spaces/objects';
import { getSupports } from '../supports/model';
import type { Properties } from './fields';
import type { Extent } from '../spaces/volume';
import type { Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';

export interface NozzleRow {
  readonly mark: string;
  readonly dn: number | null;
  readonly rating: string;
  readonly facing: string;
}

export interface DrawingObject extends SpaceObject {
  readonly discipline: string;
  /** Ids of the entities that make up the object (the bodies the outlines are drawn from). */
  readonly entityIds: readonly string[];
  /** Properties that do not depend on the drawing window (`cl`, `top`, `bottom` are added per window). */
  readonly properties: Properties;
  readonly nozzles: readonly NozzleRow[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function nozzlesOf(element: unknown): NozzleRow[] {
  const plant = isRecord(element) ? element['plant'] : undefined;
  const list = isRecord(plant) && Array.isArray(plant['nozzles']) ? (plant['nozzles'] as unknown[]) : [];
  return list
    .filter(isRecord)
    .map((nozzle) => ({
      mark: text(nozzle['mark']),
      dn: typeof nozzle['dn'] === 'number' ? nozzle['dn'] : null,
      rating: text(nozzle['rating']),
      facing: text(nozzle['facing']),
    }));
}

function defined(entries: Record<string, string | number | undefined>): Properties {
  const kept: Record<string, string | number> = {};
  for (const key in entries) {
    const value = entries[key];
    if (value !== undefined) kept[key] = value;
  }
  return kept;
}

/** Kind, discipline and properties of a routed group (`run` in `spaceObjects`) by the slice that owns its id. */
function classifyGroup(doc: CadDocument, object: SpaceObject): { kind: string; discipline: string; properties: Properties } {
  const piping = getPiping(doc);
  const pipe = own(piping.runs, object.id);
  if (pipe !== undefined) {
    const line = own(piping.lines, pipe.lineId);
    const dn = pipe.dn ?? line?.dn;
    return {
      kind: 'pipe_run',
      discipline: 'piping',
      properties: defined({
        lineNumber: line?.lineNumber,
        service: line?.service,
        spec: line?.spec,
        dn,
        description: `${line?.lineNumber ?? object.id}${dn === undefined ? '' : ` DN${dn}`}`,
      }),
    };
  }
  const hvac = getHvac(doc);
  const duct = own(hvac.runs, object.id);
  if (duct !== undefined)
    return {
      kind: 'duct_run',
      discipline: 'hvac',
      properties: defined({
        system: own(hvac.systems, duct.systemId)?.name,
        type: duct.shape,
        description: `${duct.shape} duct ${object.id}`,
      }),
    };
  const tray = own(getElectrical(doc).runs, object.id);
  if (tray !== undefined)
    return {
      kind: 'tray_run',
      discipline: 'electrical',
      properties: defined({
        type: tray.type,
        description: `${tray.type}${tray.widthMm === undefined ? '' : ` ${tray.widthMm}`} ${object.id}`,
      }),
    };
  const supports = getSupports(doc);
  const support = own(supports.supports, object.id);
  if (support !== undefined || own(supports.trapezes, object.id) !== undefined)
    return {
      kind: 'support',
      discipline: 'supports',
      properties: defined({ tag: support?.mark, description: `support ${support?.mark ?? object.id}` }),
    };
  const element = own(getBuilding(doc).elements, object.id);
  if (element !== undefined) {
    const name = isRecord(element) ? text(element['name']) : '';
    return {
      kind: element.category,
      discipline: element.category === 'equipment' ? 'equipment' : 'structures',
      properties: defined({ tag: element.mark, name: name === '' ? undefined : name, description: `${element.category} ${element.mark}` }),
    };
  }
  return { kind: 'run', discipline: 'other', properties: { description: `run ${object.id}` } };
}

/** Entity ids by owner: the part before the first `/` or `:` of an entity id (`run-8.1/pipe-1` -> `run-8.1`, `equipment-1:body` -> `equipment-1`), plus the ids an element lists. */
function entityIndex(doc: CadDocument): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const id of Object.keys(doc.entities)) {
    let cut = id.length;
    for (let at = 0; at < id.length; at += 1) {
      const code = id.charCodeAt(at);
      if (code === 47 || code === 58) {
        cut = at;
        break;
      }
    }
    const owner = id.slice(0, cut);
    const list = index.get(owner);
    if (list === undefined) index.set(owner, [id]);
    else list.push(id);
  }
  for (const element of Object.values(getBuilding(doc).elements)) {
    if (element.entityIds.length === 0) continue;
    const known = index.get(element.id);
    index.set(element.id, known === undefined ? [...new Set(element.entityIds)] : [...new Set([...known, ...element.entityIds])]);
  }
  return index;
}

function describe(doc: CadDocument, object: SpaceObject, entities: Map<string, string[]>): DrawingObject {
  const entityIds = (entities.get(object.id) ?? []).sort();
  if (object.kind === 'run') {
    const group = classifyGroup(doc, object);
    const tag = typeof group.properties['tag'] === 'string' ? group.properties['tag'] : object.tag;
    return {
      ...object,
      tag,
      kind: group.kind,
      discipline: group.discipline,
      entityIds,
      nozzles: [],
      properties: { id: object.id, tag, ...group.properties, kind: group.kind, discipline: group.discipline },
    };
  }
  const element = own(getBuilding(doc).elements, object.id);
  const name = isRecord(element) ? text(element['name']) : '';
  const weight = isRecord(element) && typeof element['weight'] === 'number' ? element['weight'] : undefined;
  const discipline = object.kind === 'equipment' ? 'equipment' : 'building';
  return {
    ...object,
    discipline,
    entityIds,
    nozzles: object.kind === 'equipment' ? nozzlesOf(element) : [],
    properties: defined({
      id: object.id,
      tag: object.tag,
      kind: object.kind,
      discipline,
      name: name === '' ? undefined : name,
      description: name === '' ? `${object.kind} ${object.tag}` : name,
      weight,
    }),
  };
}

const NOT_DRAWN: ReadonlySet<string> = new Set(['grid', 'room']);

/** Objects of the building elements `spaceObjects` has no boxes for (slabs, plates, footings, panels, doors, windows, connections, foundations ...): the extent of their evaluated entities, one part per entity. */
function evaluatedObjects(doc: CadDocument, known: ReadonlySet<string>, entities: Map<string, string[]>): DrawingObject[] {
  const found: DrawingObject[] = [];
  for (const element of Object.values(getBuilding(doc).elements)) {
    if (known.has(element.id) || NOT_DRAWN.has(element.category)) continue;
    const ids = (entities.get(element.id) ?? []).sort();
    const parts: Extent[] = [];
    for (const id of ids) {
      const entity = own(doc.entities, id);
      if (entity === undefined) continue;
      const points = entityToTriangles(entity, doc).flat();
      if (points.length === 0) continue;
      parts.push({
        min: [minOf(points.map((p) => p[0])), minOf(points.map((p) => p[1])), minOf(points.map((p) => p[2]))],
        max: [maxOf(points.map((p) => p[0])), maxOf(points.map((p) => p[1])), maxOf(points.map((p) => p[2]))],
      });
    }
    if (parts.length === 0) continue;
    const min: Vec3 = [minOf(parts.map((p) => p.min[0])), minOf(parts.map((p) => p.min[1])), minOf(parts.map((p) => p.min[2]))];
    const max: Vec3 = [maxOf(parts.map((p) => p.max[0])), maxOf(parts.map((p) => p.max[1])), maxOf(parts.map((p) => p.max[2]))];
    const name = isRecord(element) ? text(element['name']) : '';
    const base: SpaceObject = {
      id: element.id,
      tag: element.mark,
      kind: element.category,
      min,
      max,
      parts,
      centroid: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    };
    found.push({
      ...base,
      discipline: 'building',
      entityIds: ids,
      nozzles: [],
      properties: defined({
        id: element.id,
        tag: element.mark,
        kind: element.category,
        discipline: 'building',
        name: name === '' ? undefined : name,
        description: `${element.category} ${element.mark}`,
      }),
    });
  }
  return found;
}

/** Every drawable object of `doc`, sorted by tag then id: what `spaceObjects` measures plus the elements it has no boxes for. */
export function drawingObjects(doc: CadDocument): DrawingObject[] {
  const entities = entityIndex(doc);
  const measured = spaceObjects(doc).map((object) => describe(doc, object, entities));
  const extra = evaluatedObjects(doc, new Set(measured.map((object) => object.id)), entities);
  return [...measured, ...extra].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
