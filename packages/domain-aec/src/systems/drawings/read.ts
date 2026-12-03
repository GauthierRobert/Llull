/**
 * What a drawing reads from the document (TR-S3P-15, §5.5): the window of its source, the objects of the window that its view style draws (parts clipped to the
 * window), the labelled properties, grids, key plan and report rows. The content hash is the sha256 of the canonical JSON of this data; generation draws the same data.
 * @invariant pure; a part is clipped to the window, so a change outside the window never changes the hash
 */

import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { canonicalJson } from '@lib/canonicalJson';
import { sha256Hex } from '@lib/sha256';
import { getBuilding } from '../../building/model';
import { own } from '../shared/own';
import { getSpaces } from '../spaces/model';
import { packBoxes, type InstanceBvh } from '@core/geometry/instanceBvh';
import { resolveSpatialIndex } from '@core/geometry/spatialIndex';
import { overlaps, volumeOf, type Extent, type Volume } from '../spaces/volume';
import { isInlineTemplate, templateFields, type Properties } from './fields';
import type { Member } from './member';
import { drawingObjects, type DrawingObject } from './objects';
import { reportTables, type ReportTable } from './reports';
import { entitiesInView } from './outlines';
import { projectionOf, rectOf, type Projection, type Rect } from './project';
import { footprintHitsPolygon, viewParts, viewRect } from './views';
import {
  getDrawings,
  type ViewSpec,
  type DimensionTarget,
  type DrawingRecord,
  type DrawingsSlice,
  type StyleRule,
  type ViewStyle,
} from './model';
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
  /** The objects whose extent touches `window`, in catalog order (a BVH over the object extents, built on first use; every object for a small catalog). */
  readonly near: (window: Extent) => readonly DrawingObject[];
}

export interface KeyPlanVolume {
  readonly id: string;
  readonly name: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** One view of the drawing with what it shows. */
export interface ViewRead {
  readonly spec: ViewSpec;
  readonly projection: Projection;
  readonly rect: Rect;
  /** Members with at least one part in the view, with those parts. */
  readonly seen: ReadonlyArray<{ readonly member: Member; readonly parts: readonly Extent[] }>;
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
  /** Key plan volume ids of the record that no longer exist. */
  readonly keyPlanDropped: readonly string[];
  readonly tables: readonly ReportTable[];
  readonly views: readonly ViewRead[];
  /** Title block inputs: project name and the name of the volume / object. */
  readonly project: string;
  readonly sourceName: string;
  readonly contentHash: string;
  /** Per drawn object: hash of its data and its clipped bounds. */
  readonly stamps: Readonly<Record<string, { hash: string; min: [number, number, number]; max: [number, number, number] }>>;
}

export interface Missing {
  readonly missing: string;
  readonly code: 'DRW_SOURCE_MISSING' | 'DRW_STYLE_UNKNOWN';
}

/** The component an instance uses and every component those instances use in turn, by id: what an instance draws depends on all of them. */
function componentClosure(doc: CadDocument, root: string): unknown[] {
  const reached: string[] = [];
  const pending = [root];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const component = own(doc.components, id);
    if (component === undefined || reached.includes(id)) continue;
    reached.push(id);
    for (const child of Object.values(component.entities)) if (child.kind === 'instance') pending.push(child.componentId);
  }
  return reached.sort().map((id) => [id, own(doc.components, id)]);
}

const entityDigests = new WeakMap<object, string>();

/** Digest of what shapes the drawn outlines of an object: the stored records of its entities (shape parameters, position, recipe), cached per entity record (an unchanged entity keeps its identity across commands). */
function shapeDigest(doc: CadDocument, entityIds: readonly string[]): string {
  const parts = entityIds.map((id) => {
    const entity = own(doc.entities, id);
    if (entity === undefined) return id;
    if (entity.kind === 'instance') return sha256Hex(canonicalJson([entity, componentClosure(doc, entity.componentId)]));
    const known = entityDigests.get(entity);
    if (known !== undefined) return known;
    const made = sha256Hex(canonicalJson(entity));
    entityDigests.set(entity, made);
    return made;
  });
  return sha256Hex(parts.join('|'));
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
  const objects = drawingObjects(doc);
  let bvh: InstanceBvh | undefined;
  const near = (window: Extent): readonly DrawingObject[] => {
    if (objects.length < NEAR_THRESHOLD) return objects;
    bvh ??= resolveSpatialIndex(null).build(
      packBoxes(objects.map((object) => ({ min: inflated(object.min, -1), max: inflated(object.max, 1) }))),
    );
    return bvh.boxQuery(window.min, window.max).map((index) => objects[index] as DrawingObject);
  };
  return { objects, grids, near };
}

/** Catalogs from this many objects answer `near` through the BVH (below it a scan is as fast). */
const NEAR_THRESHOLD = 64;
/** Extents are grown by this, mm, so a touching object is never missed by rounding. */
const NEAR_MARGIN_MM = 1e-6;
const inflated = (value: readonly [number, number, number], sign: 1 | -1): [number, number, number] => [
  value[0] + sign * NEAR_MARGIN_MM,
  value[1] + sign * NEAR_MARGIN_MM,
  value[2] + sign * NEAR_MARGIN_MM,
];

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
  if (member.rules[0]?.graphic.doubleLineFromDn !== undefined) fields.add('dn');
  for (const rule of member.rules) {
    for (const reference of rule.label ?? []) for (const field of templateFields(templates[reference] ?? '')) fields.add(field);
    if (rule.dimension?.elevations === true) fields.add(rule.filter.kinds.some((kind) => kind.endsWith('_run')) ? 'cl' : 'top');
  }
  return fields;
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
  for (const object of catalog.near(window)) {
    const rules = style.rules.filter((rule) => matches(rule, object));
    if (rules.length === 0) continue;
    const polygon = window.polygon;
    const parts = object.parts
      .filter((part) => overlaps(window, part) && (polygon === undefined || footprintHitsPolygon(part, polygon)))
      .map((part) => clipPart(part, window));
    if (parts.length > 0) members.push({ object, parts, properties: windowProperties(object, parts), rules });
  }
  const grids = wantsTarget(style, 'grid')
    ? catalog.grids.filter((grid) => grid.at >= window.min[grid.axis === 'x' ? 0 : 1] && grid.at <= window.max[grid.axis === 'x' ? 0 : 1])
    : [];
  const keyPlan = keyPlanOf(doc, record);
  const tables = reportTables(doc, members, record.reports);
  const views: ViewRead[] = record.views.map((spec) => {
    const projection = projectionOf(spec);
    const seen = members.flatMap((member) => {
      const parts = viewParts(window, spec, member.parts);
      return parts.length === 0 ? [] : [{ member, parts }];
    });
    return { spec, projection, rect: viewRect(window, spec, projection), seen };
  });
  const projected = (projection: Projection, extent: Extent): number[] => {
    const r = rectOf(projection, extent);
    return [r.u0, r.v0, r.u1, r.v1].map(round3);
  };
  const perObject = new Map<string, { data: unknown[]; parts: Extent[] }>();
  const viewData = views.map((view) => ({
    spec: view.spec,
    rect: [view.rect.u0, view.rect.v0, view.rect.u1, view.rect.v1].map(round3),
    centres: wantsTarget(style, 'equipment_centres')
      ? members
          .filter((member) => member.object.kind === 'equipment')
          .map((member) => ({ id: member.object.id, parts: member.parts.map((part) => projected(view.projection, part)) }))
      : [],
    members: view.seen.map(({ member, parts }) => {
      const used = usedFields(member, templates);
      const data = {
        id: member.object.id,
        kind: member.object.kind,
        shape: shapeDigest(doc, entitiesInView(doc, member.object.entityIds, view.spec, window)),
        parts: parts.map((part) => projected(view.projection, part)),
        properties: Object.fromEntries(Object.entries(member.properties).filter(([key]) => used.has(key))),
      };
      const entry = perObject.get(member.object.id) ?? { data: [], parts: [] };
      entry.data.push(data);
      appendAll(entry.parts, parts);
      perObject.set(member.object.id, entry);
      return data;
    }),
  }));
  const stamps: Record<string, { hash: string; min: [number, number, number]; max: [number, number, number] }> = {};
  for (const [id, entry] of perObject) {
    const at = (pick: 'min' | 'max', axis: 0 | 1 | 2): number =>
      round3((pick === 'min' ? minOf : maxOf)(entry.parts.map((part) => part[pick][axis])));
    stamps[id] = {
      hash: sha256Hex(canonicalJson(entry.data)),
      min: [at('min', 0), at('min', 1), at('min', 2)],
      max: [at('max', 0), at('max', 1), at('max', 2)],
    };
  }
  const project = doc.building?.project.name.trim() || 'llull';
  const sourceName = sourceNameOf(doc, record);
  const context = {
    v: 2,
    source: record.source.kind,
    sourceName,
    project,
    style: { id: style.id, rules: style.rules, templates },
    paper: record.paper,
    scale: record.scale ?? null,
    border: record.border,
    window: { min: window.min, max: window.max, polygon: window.polygon ?? null },
    views: viewData,
    grids,
    keyPlan,
    tables,
  };
  return {
    record,
    style,
    window,
    members,
    templates,
    grids,
    keyPlan,
    keyPlanDropped: (record.keyPlan ?? []).filter((id) => !keyPlan.some((volume) => volume.id === id)),
    tables,
    views,
    project,
    sourceName,
    stamps,
    contentHash: sha256Hex(canonicalJson(context)),
  };
}

/** Name of the source of a drawing: the volume name, or the object tag. */
export function sourceNameOf(doc: CadDocument, record: DrawingRecord): string {
  return record.source.kind === 'volume'
    ? (own(getSpaces(doc).spaces, record.source.spaceId)?.name ?? record.source.spaceId)
    : record.source.objectTag;
}

export const isMissing = (value: object): value is Missing => 'missing' in value;
