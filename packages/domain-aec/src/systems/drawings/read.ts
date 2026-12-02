/**
 * What a drawing reads from the document (TR-S3P-15, §5.5): the window of its source, the objects of the window that its view style draws (parts clipped to the
 * window), the labelled properties, grids, key plan and report rows. The content hash is the sha256 of the canonical JSON of this data; generation draws the same data.
 * @invariant pure; a part is clipped to the window, so a change outside the window never changes the hash
 */

import type { CadDocument } from '@core/model/types';
import { canonicalJson } from '@lib/canonicalJson';
import { sha256Hex } from '@lib/sha256';
import { getBuilding } from '../../building/model';
import { own } from '../shared/own';
import { getSpaces } from '../spaces/model';
import { objectIsMember } from '../spaces/objects';
import { overlaps, volumeOf, type Extent, type Volume } from '../spaces/volume';
import { isInlineTemplate, templateFields, type Properties } from './fields';
import { drawingObjects, type DrawingObject, type NozzleRow } from './objects';
import { getDrawings, type DimensionTarget, type DrawingRecord, type DrawingsSlice, type StyleRule, type ViewStyle } from './model';
import { resolveStyle } from './styles';

export interface GridLine {
  readonly mark: string;
  readonly axis: 'x' | 'y';
  readonly at: number;
}

/** Everything the drawings of one document read, computed once per command. */
export interface DrawingCatalog {
  readonly objects: readonly DrawingObject[];
  readonly grids: readonly GridLine[];
}

export interface Member {
  readonly object: DrawingObject;
  /** Parts clipped to the window. */
  readonly parts: readonly Extent[];
  /** Object properties plus the window-local `cl` (centreline levels of the straight horizontal parts), `top`, `bottom`. */
  readonly properties: Properties;
  /** Matching rules, in style order. */
  readonly rules: readonly StyleRule[];
}

export interface KeyPlanVolume {
  readonly id: string;
  readonly name: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface TableRow {
  readonly cells: readonly string[];
}

export interface DrawingRead {
  readonly record: DrawingRecord;
  readonly style: ViewStyle;
  readonly window: Volume;
  readonly members: readonly Member[];
  /** Label reference -> template (undefined when a rule id no longer exists). */
  readonly templates: Readonly<Record<string, string | undefined>>;
  readonly grids: readonly GridLine[];
  readonly keyPlan: readonly KeyPlanVolume[];
  readonly bom: readonly TableRow[];
  readonly nozzles: readonly TableRow[];
  readonly contentHash: string;
  /** Per drawn object: hash of its data and its clipped bounds. */
  readonly stamps: Readonly<Record<string, { hash: string; min: [number, number, number]; max: [number, number, number] }>>;
}

export interface Missing {
  readonly missing: string;
  readonly code: 'DRW_SOURCE_MISSING' | 'DRW_STYLE_UNKNOWN';
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000 + 0;

/** `+2500`, `-300`, `0`: a signed elevation, mm, at most two decimals. */
export const signedLevel = (value: number): string => {
  const rounded = Math.round(value * 100) / 100 + 0;
  return rounded === 0 ? '0' : `${rounded > 0 ? '+' : '-'}${Math.abs(rounded)}`;
};

export function buildCatalog(doc: CadDocument): DrawingCatalog {
  const grids: GridLine[] = [];
  for (const element of Object.values(getBuilding(doc).elements)) {
    if (element.category !== 'grid') continue;
    const [dx, dy] = [element.end[0] - element.start[0], element.end[1] - element.start[1]];
    if (Math.abs(dx) < 1e-6) grids.push({ mark: element.mark, axis: 'x', at: element.start[0] });
    else if (Math.abs(dy) < 1e-6) grids.push({ mark: element.mark, axis: 'y', at: element.start[1] });
  }
  grids.sort((a, b) => (a.axis < b.axis ? -1 : a.axis > b.axis ? 1 : a.at - b.at));
  return { objects: drawingObjects(doc), grids };
}

const clipPart = (part: Extent, window: Extent): Extent => ({
  min: [Math.max(part.min[0], window.min[0]), Math.max(part.min[1], window.min[1]), Math.max(part.min[2], window.min[2])],
  max: [Math.min(part.max[0], window.max[0]), Math.min(part.max[1], window.max[1]), Math.min(part.max[2], window.max[2])],
});

const matches = (rule: StyleRule, object: DrawingObject): boolean =>
  rule.filter.kinds.includes(object.kind) &&
  Object.entries(rule.filter.properties ?? {}).every(
    ([key, value]) => Object.hasOwn(object.properties, key) && object.properties[key] === value,
  );

/** `cl` / `top` / `bottom` from the clipped parts: straight horizontal parts (longest side horizontal and at least twice either other side) give the centreline levels. */
function windowProperties(object: DrawingObject, parts: readonly Extent[]): Properties {
  const levels = new Set<number>();
  let top = -Infinity;
  let bottom = Infinity;
  for (const part of parts) {
    const [dx, dy, dz] = [part.max[0] - part.min[0], part.max[1] - part.min[1], part.max[2] - part.min[2]];
    top = Math.max(top, part.max[2]);
    bottom = Math.min(bottom, part.min[2]);
    if (Math.max(dx, dy) >= 2 * Math.max(Math.min(dx, dy), dz)) levels.add(Math.round(((part.min[2] + part.max[2]) / 2) * 10) / 10);
  }
  return {
    ...object.properties,
    ...(levels.size === 0
      ? {}
      : {
          cl: [...levels]
            .sort((a, b) => a - b)
            .map(signedLevel)
            .join(', '),
        }),
    top: signedLevel(top),
    bottom: signedLevel(bottom),
  };
}

/** The window of a drawing source, or why it is gone. */
function windowOf(doc: CadDocument, record: DrawingRecord, catalog: DrawingCatalog): Volume | Missing {
  if (record.source.kind === 'volume') {
    const space = own(getSpaces(doc).spaces, record.source.spaceId);
    if (space === undefined) return { missing: `volume ${record.source.spaceId} does not exist`, code: 'DRW_SOURCE_MISSING' };
    const volume = volumeOf(doc, space);
    return volume ?? { missing: `volume ${space.name} is attached to an object that no longer exists`, code: 'DRW_SOURCE_MISSING' };
  }
  const { objectId, objectTag } = record.source;
  const object = catalog.objects.find((candidate) => candidate.id === objectId);
  if (object === undefined) return { missing: `object ${objectTag} (${objectId}) does not exist`, code: 'DRW_SOURCE_MISSING' };
  const margin = record.margin;
  return {
    min: [object.min[0] - margin, object.min[1] - margin, object.min[2] - margin],
    max: [object.max[0] + margin, object.max[1] + margin, object.max[2] + margin],
  };
}

function resolveTemplates(slice: DrawingsSlice, style: ViewStyle): Record<string, string | undefined> {
  const templates: Record<string, string | undefined> = {};
  for (const rule of style.rules)
    for (const reference of rule.label ?? [])
      templates[reference] = isInlineTemplate(reference) ? reference : own(slice.labelRules, reference)?.template;
  return templates;
}

const wantsTarget = (style: ViewStyle, target: DimensionTarget): boolean => style.rules.some((rule) => rule.dimension?.to === target);

function usedFields(member: Pick<Member, 'rules'>, templates: Readonly<Record<string, string | undefined>>): Set<string> {
  const fields = new Set<string>(['kind']);
  for (const rule of member.rules) {
    for (const reference of rule.label ?? []) for (const field of templateFields(templates[reference] ?? '')) fields.add(field);
    if (rule.dimension?.elevations === true) fields.add(rule.filter.kinds.some((kind) => kind.endsWith('_run')) ? 'cl' : 'top');
  }
  return fields;
}

const nozzleRow = (tag: string, row: NozzleRow): TableRow => ({
  cells: [tag, row.mark, row.dn === null ? '-' : String(row.dn), row.rating, row.facing],
});

/** Rows of the BOM (object kind + description, quantity, tags) and the nozzle schedule of the drawn members. */
function reportRows(members: readonly Member[]): { bom: TableRow[]; nozzles: TableRow[] } {
  const groups = new Map<string, { kind: string; description: string; tags: string[] }>();
  for (const member of members) {
    const description = String(member.properties['description'] ?? member.object.tag);
    const key = `${member.object.kind}\u0000${description}`;
    const group = groups.get(key) ?? { kind: member.object.kind, description, tags: [] };
    group.tags.push(member.object.tag);
    groups.set(key, group);
  }
  const bom = [...groups.values()]
    .sort((a, b) => (a.kind + a.description < b.kind + b.description ? -1 : 1))
    .map((group) => ({ cells: [group.kind, group.description, String(group.tags.length), group.tags.join(' ')] }));
  const nozzles = members.flatMap((member) => member.object.nozzles.map((row) => nozzleRow(member.object.tag, row)));
  return { bom, nozzles };
}

function keyPlanOf(doc: CadDocument, record: DrawingRecord): KeyPlanVolume[] {
  const spaces = getSpaces(doc);
  return (record.keyPlan ?? []).flatMap((id) => {
    const space = own(spaces.spaces, id);
    const volume = space === undefined ? null : volumeOf(doc, space);
    return space === undefined || volume === null ? [] : [{ id, name: space.name, min: volume.min, max: volume.max }];
  });
}

/** Reads `record` from `doc`: the data every output of the drawing derives from, and its hash. */
export function collectDrawing(doc: CadDocument, record: DrawingRecord, catalog: DrawingCatalog): DrawingRead | Missing {
  const slice = getDrawings(doc);
  const style = resolveStyle(slice, record.viewStyle);
  if (style === undefined) return { missing: `view style ${record.viewStyle} does not exist`, code: 'DRW_STYLE_UNKNOWN' };
  const window = windowOf(doc, record, catalog);
  if ('missing' in window) return window;
  const templates = resolveTemplates(slice, style);
  const members: Member[] = [];
  for (const object of catalog.objects) {
    const rules = style.rules.filter((rule) => matches(rule, object));
    if (rules.length === 0 || !objectIsMember(window, object, 'overlap')) continue;
    const parts = object.parts.filter((part) => overlaps(window, part)).map((part) => clipPart(part, window));
    if (parts.length > 0) members.push({ object, parts, properties: windowProperties(object, parts), rules });
  }
  const grids = wantsTarget(style, 'grid')
    ? catalog.grids.filter((grid) => grid.at >= window.min[grid.axis === 'x' ? 0 : 1] && grid.at <= window.max[grid.axis === 'x' ? 0 : 1])
    : [];
  const keyPlan = keyPlanOf(doc, record);
  const { bom, nozzles } = reportRows(members);
  const stamps: Record<string, { hash: string; min: [number, number, number]; max: [number, number, number] }> = {};
  const memberData = members.map((member) => {
    const used = usedFields(member, templates);
    const data = {
      id: member.object.id,
      kind: member.object.kind,
      parts: member.parts.map((part) => [part.min.map(round3), part.max.map(round3)]),
      properties: Object.fromEntries(Object.entries(member.properties).filter(([key]) => used.has(key))),
    };
    const all = member.parts;
    const bound = (pick: (part: Extent) => readonly number[], op: (...values: number[]) => number, axis: number): number =>
      round3(op(...all.map((part) => pick(part)[axis] as number)));
    stamps[member.object.id] = {
      hash: sha256Hex(canonicalJson(data)),
      min: [bound((p) => p.min, Math.min, 0), bound((p) => p.min, Math.min, 1), bound((p) => p.min, Math.min, 2)],
      max: [bound((p) => p.max, Math.max, 0), bound((p) => p.max, Math.max, 1), bound((p) => p.max, Math.max, 2)],
    };
    return data;
  });
  const context = {
    v: 1,
    source: record.source.kind,
    style: { id: style.id, rules: style.rules, templates },
    views: record.views,
    paper: record.paper,
    scale: record.scale ?? null,
    border: record.border,
    reports: record.reports,
    window: { min: window.min, max: window.max, polygon: window.polygon ?? null },
    members: memberData,
    grids,
    keyPlan,
    bom: record.reports.includes('bom') ? bom : [],
    nozzles: record.reports.includes('nozzle_schedule') ? nozzles : [],
  };
  return {
    record,
    style,
    window,
    members,
    templates,
    grids,
    keyPlan,
    bom,
    nozzles,
    stamps,
    contentHash: sha256Hex(canonicalJson(context)),
  };
}

export const isMissing = (value: object): value is Missing => 'missing' in value;
