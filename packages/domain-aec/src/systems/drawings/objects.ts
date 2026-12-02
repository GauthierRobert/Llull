/**
 * The objects a drawing can show: every `spaceObjects` object (building elements and routed groups of every registered clash source) classified into a drawing kind
 * (`pipe_run`, `duct_run`, `tray_run`, `support`, `equipment`, building categories) with the properties label templates and filters read (FR-S3P-35, FR-S3P-36).
 * @invariant read-only; equipment nozzle rows are read from the element's plant data without depending on its type
 */

import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../electrical/model';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';
import { spaceObjects, type SpaceObject } from '../spaces/objects';
import { getSupports } from '../supports/model';
import type { Properties } from './fields';

export interface NozzleRow {
  readonly mark: string;
  readonly dn: number | null;
  readonly rating: string;
  readonly facing: string;
}

export interface DrawingObject extends SpaceObject {
  readonly discipline: string;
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

const defined = (entries: Record<string, string | number | undefined>): Properties =>
  Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, string | number] => entry[1] !== undefined));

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
  return { kind: 'run', discipline: 'other', properties: { description: `run ${object.id}` } };
}

function describe(doc: CadDocument, object: SpaceObject): DrawingObject {
  if (object.kind === 'run') {
    const group = classifyGroup(doc, object);
    return {
      ...object,
      kind: group.kind,
      discipline: group.discipline,
      nozzles: [],
      properties: { id: object.id, tag: object.tag, ...group.properties, kind: group.kind, discipline: group.discipline },
    };
  }
  const element = own(getBuilding(doc).elements, object.id);
  const name = isRecord(element) ? text(element['name']) : '';
  const weight = isRecord(element) && typeof element['weight'] === 'number' ? element['weight'] : undefined;
  const discipline = object.kind === 'equipment' ? 'equipment' : 'building';
  return {
    ...object,
    discipline,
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

/** Every drawable object of `doc`, sorted by tag then id (the order of `spaceObjects`). */
export const drawingObjects = (doc: CadDocument): DrawingObject[] => spaceObjects(doc).map((object) => describe(doc, object));
