/**
 * Associative dimension references on read (EN5): resolves each `DimensionRef` of a dimension against the CURRENT referenced entities,
 * falls back to the stored `anchors` when a reference is broken, and reports the dimension's health. Nothing is written back: moving,
 * scaling, trimming or vertex-editing a referenced entity needs no dimension update (architecture L8, evaluated like derived geometry).
 */

import type { DimensionEntity, Entity, Vec2, Vec3 } from '../model/types';
import type { DimensionAnchor, DimensionRef } from '../model/dimensionRef';
import { DEFAULT_DIMENSION_OFFSET, dimensionDrawing } from './dimensionAnnotation';
import { planeToWorld } from './workPlane';
import { applyEulerXYZ } from '../lib/eulerRotation';
import { ORIGIN, add3 } from '../lib/vec3';

type Source = Entity | null | undefined;
type Resolvable = Pick<DimensionEntity, 'refs' | 'anchors' | 'position' | 'rotation' | 'entityIds'>;

const world = (entity: Entity, local: Vec2): Vec3 => planeToWorld(entity.position, entity.rotation, local);

const isRadial = (e: Entity): e is Extract<Entity, { kind: 'circle' | 'arc' | 'ellipse' }> =>
  e.kind === 'circle' || e.kind === 'arc' || e.kind === 'ellipse';

function pointAt(from: Entity, tag: string, at: readonly [number, number, number]): Entity {
  return {
    id: `${from.id}#${tag}`,
    kind: 'point',
    position: [at[0], at[1], at[2]],
    rotation: [0, 0, 0],
    layerId: from.layerId,
    color: from.color,
  };
}

function segmentBetween(from: Entity, tag: string, a: Vec3, b: Vec3): Entity {
  return {
    id: `${from.id}#${tag}`,
    kind: 'line',
    position: [0, 0, a[2]],
    rotation: [0, 0, 0],
    layerId: from.layerId,
    color: from.color,
    start: [a[0], a[1]],
    end: [b[0], b[1]],
  };
}

/** Local-plane vertices of a polyline / rectangle (rectangle: lower-left corner first, counter-clockwise) and whether its last edge closes. */
function outline(e: Entity): { points: readonly Vec2[]; closed: boolean } | null {
  if (e.kind === 'polyline') return { points: e.points, closed: e.closed };
  if (e.kind === 'rectangle')
    return {
      points: [
        [0, 0],
        [e.width, 0],
        [e.width, e.height],
        [0, e.height],
      ],
      closed: true,
    };
  return null;
}

function endpoint(source: Entity, end: 'start' | 'end'): Entity | null {
  const at = (local: Vec2 | undefined): Entity | null => (local === undefined ? null : pointAt(source, end, world(source, local)));
  if (source.kind === 'line') return at(source[end]);
  if (source.kind === 'arc') {
    const angle = end === 'start' ? source.startAngle : source.endAngle;
    return at([source.center[0] + Math.cos(angle) * source.radius, source.center[1] + Math.sin(angle) * source.radius]);
  }
  const shape = outline(source);
  return shape === null ? null : at(end === 'start' ? shape.points[0] : shape.points[shape.points.length - 1]);
}

function edgeOf(source: Entity, index: number | undefined): Entity | null {
  if (source.kind === 'line' || isRadial(source)) return source;
  const shape = outline(source);
  if (shape === null || index === undefined || !Number.isInteger(index) || index < 0) return null;
  const count = shape.closed ? shape.points.length : shape.points.length - 1;
  const [from, to] = [shape.points[index], shape.points[(index + 1) % shape.points.length]];
  return index >= count || from === undefined || to === undefined
    ? null
    : segmentBetween(source, `e${index}`, world(source, from), world(source, to));
}

function featureOf(source: Entity, ref: DimensionRef): Entity | null {
  switch (ref.feature) {
    case 'self':
      return source;
    case 'start':
    case 'end':
      return endpoint(source, ref.feature);
    case 'center':
      return isRadial(source) ? pointAt(source, 'center', world(source, source.center)) : null;
    case 'vertex': {
      const point = ref.index === undefined || !Number.isInteger(ref.index) ? undefined : outline(source)?.points[ref.index];
      return point === undefined ? null : pointAt(source, `v${ref.index}`, world(source, point));
    }
    case 'edge':
      return edgeOf(source, ref.index);
  }
}

export const describeRef = (ref: DimensionRef): string =>
  `${ref.feature}${ref.index === undefined ? '' : ` ${ref.index}`} of '${ref.entityId}'`;

/** The geometry `ref` measures on `source` (a stand-in point / line for a vertex, endpoint, centre or edge), or the reason it cannot. */
export function resolveDimensionRef(source: Source, ref: DimensionRef): Entity | string {
  if (source === null || source === undefined) return `entity '${ref.entityId}' does not exist`;
  return featureOf(source, ref) ?? `a ${source.kind} has no ${describeRef(ref)} (check feature and index)`;
}

/**
 * Stored anchors are world-space. Only a free dimension (`entityIds: []`, nothing else to follow) draws them through its own position /
 * rotation, so moving or rotating it moves the drawing; a live or broken dimension ignores its frame and keeps the old geometry.
 */
function anchorEntity(anchor: DimensionAnchor | undefined, index: number, frame: Resolvable): Entity | null {
  if (anchor === undefined) return null;
  const free = frame.entityIds.length === 0;
  const place = (p: readonly [number, number, number]): Vec3 =>
    free ? add3(applyEulerXYZ([p[0], p[1], p[2]], ORIGIN, frame.rotation), frame.position) : [p[0], p[1], p[2]];
  const base = { id: `anchor#${index}`, rotation: [0, 0, 0] as Vec3, layerId: '0', color: '#333333' };
  switch (anchor.shape) {
    case 'point':
      return { ...base, kind: 'point', position: place(anchor.at) };
    case 'segment': {
      const [from, to] = [place(anchor.from), place(anchor.to)];
      return { ...base, kind: 'line', position: [0, 0, from[2]], start: [from[0], from[1]], end: [to[0], to[1]] };
    }
    case 'circle': {
      const center = place(anchor.center);
      return { ...base, kind: 'circle', position: [0, 0, center[2]], center: [center[0], center[1]], radius: anchor.radius };
    }
  }
}

/** Live targets only (null where a ref is broken); a dimension without `refs` measures its whole entities. */
function liveTargets(sources: readonly Source[], dimension: Resolvable): Array<Entity | null> {
  return sources.map((source, index) => {
    const ref = dimension.refs?.[index];
    if (ref === undefined) return source ?? null;
    const resolved = resolveDimensionRef(source, ref);
    return typeof resolved === 'string' ? null : resolved;
  });
}

/**
 * What `dimensionDrawing` measures: for every reference its live geometry, else the stored anchor, else null. `sources[i]` is the entity
 * `entityIds[i]` names (missing = null / undefined).
 */
export function resolveDimensionTargets(sources: readonly Source[], dimension: Resolvable): Array<Entity | null> {
  const live = liveTargets(sources, dimension);
  const count = Math.max(live.length, dimension.anchors?.length ?? 0);
  return Array.from({ length: count }, (_, index) => live[index] ?? anchorEntity(dimension.anchors?.[index], index, dimension));
}

/** world geometry of a target as a storable anchor (point, line, circle / arc / ellipse); null for any other kind. */
function anchorOf(target: Entity): DimensionAnchor | null {
  if (target.kind === 'point') return { shape: 'point', at: world(target, [0, 0]) };
  if (target.kind === 'line') return { shape: 'segment', from: world(target, target.start), to: world(target, target.end) };
  return isRadial(target)
    ? { shape: 'circle', center: world(target, target.center), radius: target.kind === 'ellipse' ? target.radiusX : target.radius }
    : null;
}

/** Anchors for `targets` (the resolved geometry to freeze), or null when one of them has no storable shape. */
export function snapshotAnchors(targets: readonly Entity[]): DimensionAnchor[] | null {
  const anchors = targets.map(anchorOf);
  return anchors.every((anchor): anchor is DimensionAnchor => anchor !== null) ? anchors : null;
}

type DimensionAssociation = 'live' | 'broken' | 'free';

export interface DimensionHealth {
  /** `live` every reference resolves; `broken` one does not (the dimension keeps drawing its anchors); `free` dissociated (anchors only). */
  associative: DimensionAssociation;
  problems: string[];
}

/**
 * Health of a dimension against the entities `sources[i]` = `entityIds[i]` names.
 * @invariant never throws; a dimension with `entityIds: []` and anchors is `free`, not broken
 */
export function dimensionHealth(dimension: DimensionEntity, sources: readonly Source[]): DimensionHealth {
  if (dimension.entityIds.length === 0)
    return (dimension.anchors?.length ?? 0) > 0
      ? { associative: 'free', problems: [] }
      : { associative: 'broken', problems: ['it references nothing and keeps no anchors'] };
  const problems = dimension.entityIds.flatMap((entityId, index): string[] => {
    const resolved = resolveDimensionRef(sources[index], dimension.refs?.[index] ?? { entityId, feature: 'self' });
    return typeof resolved === 'string' ? [resolved] : [];
  });
  if (
    problems.length === 0 &&
    dimensionDrawing(dimension.dimensionKind, liveTargets(sources, dimension), dimension.offset ?? DEFAULT_DIMENSION_OFFSET) === null
  )
    problems.push(`its references no longer fit a ${dimension.dimensionKind} dimension (wrong kind, or two parallel lines)`);
  return { associative: problems.length === 0 ? 'live' : 'broken', problems };
}
