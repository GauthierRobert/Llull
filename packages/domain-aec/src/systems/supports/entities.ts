/**
 * Derived display bodies of placed supports (L8): one read-only mesh per support (`<supportId>/body`) — pipe part, connector (rod / leg) and structure part,
 * stacked along the vertical between the pipe and the steel. Rebuilt whenever the supports, the pipes or the steel change (`reconcile`), omitted from saved
 * files. Display proportions only.
 */

import { own } from '../shared/own';
import type { CadDocument, Entity, MeshData, MeshSolidEntity, Vec2 } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { ensureLayerIds } from '../../shared/derived';
import { sweepMesh } from '../../shared/mesh';
import { designedBody } from './designed/bodies';
import { resolveDesigned } from './designed/resolve';
import { getSupports, type DesignedSupport, type PlacedSupport, type PlacedTrapeze } from './model';
import { resolveSupport, type ResolvedSupport } from './resolve';
import { resolveTrapeze } from './resolveTrapeze';
import { SUPPORT_LAYER_ID, mergeMeshes, trapezeBody } from './trapezeBodies';

const LAYER_COLORS: ReadonlyMap<string, string> = new Map([[SUPPORT_LAYER_ID, '#b5651d']]);
/** Display: rod / leg section, part wall and minimum part height, mm. */
const CONNECTOR_MM = 20;
const PART_MM = 10;
const MIN_PART_MM = 20;

const square = (half: number): Vec2[] => [
  [-half, -half],
  [half, -half],
  [half, half],
  [-half, half],
];

function stack(z0: number, z1: number, point: Vec3, half: number): MeshData | null {
  return z1 > z0 ? sweepMesh(square(half), [], [point[0], point[1], z0], [point[0], point[1], z1], 0, 1) : null;
}

/** Vertical extents [bottom, top] of the pipe part, connector and structure part of a resolved support, absolute mm. */
export function supportStack(resolved: ResolvedSupport): {
  pipe: [number, number];
  connector: [number, number];
  structure: [number, number];
} {
  const height = (role: 'pipe' | 'structure'): number =>
    Math.max(
      MIN_PART_MM,
      resolved.parts.filter((part) => part.slot.role === role).reduce((sum, part) => sum + (part.row.heightMm ?? 0), 0),
    );
  const radius = resolved.pipe.odMm / 2 + resolved.pipe.insulationMm;
  const cl = resolved.pipe.point[2];
  const steel = resolved.bearing.steelLevelMm;
  if (resolved.assembly.restraint === 'hanger') {
    const pipeTop = cl + radius + height('pipe');
    return {
      pipe: [cl - radius, pipeTop],
      connector: [pipeTop, pipeTop + resolved.connectorLengthMm],
      structure: [steel - height('structure'), steel],
    };
  }
  const pipeBottom = cl - radius - height('pipe');
  return {
    pipe: [pipeBottom, cl - radius],
    connector: [pipeBottom - resolved.connectorLengthMm, pipeBottom],
    structure: [steel, steel + height('structure')],
  };
}

function bodyOf(resolved: ResolvedSupport): MeshSolidEntity {
  const parts = supportStack(resolved);
  const point = resolved.pipe.point;
  const half = resolved.pipe.odMm / 2 + resolved.pipe.insulationMm + PART_MM;
  const mesh = mergeMeshes([
    stack(...parts.pipe, point, half),
    stack(...parts.connector, point, CONNECTOR_MM / 2),
    stack(...parts.structure, point, half),
  ]);
  return {
    id: `${resolved.support.id}/body`,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: SUPPORT_LAYER_ID,
    color: '#b5651d',
    name: `support ${resolved.support.mark} (${resolved.assembly.id})`,
    tags: ['pipe-support-assembly', `support:${resolved.support.id}`, `pipe-run:${resolved.support.runId}`],
    mesh,
  };
}

/** Support body ids are `<support id>/body` with support ids minted as `hsup-...` (trapezes: `htrp-...`). */
const isSupportBody = (id: string): boolean =>
  (id.startsWith('hsup-') || id.startsWith('htrp-') || id.startsWith('hdsg-')) && id.endsWith('/body');

/** Ids of the support bodies present in `doc`. */
export const supportEntityIds = (doc: Pick<CadDocument, 'entities'>): Set<string> =>
  new Set(Object.keys(doc.entities).filter(isSupportBody));

/** `doc` with every support body rebuilt from the current supports, pipes and steel (unresolved supports have none). */
export function withSupportEntities(doc: CadDocument): CadDocument {
  const supports = getSupports(doc);
  const stale = new Set(Object.keys(doc.entities).filter(isSupportBody));
  const bars = collectSteelBars(doc);
  const bodies: Entity[] = supports.supportOrder.flatMap((id) => {
    const resolved = resolveSupport(doc, own(supports.supports, id) as PlacedSupport, bars);
    return resolved.ok ? [bodyOf(resolved)] : [];
  });
  for (const id of supports.trapezeOrder) {
    const resolved = resolveTrapeze(doc, own(supports.trapezes, id) as PlacedTrapeze, bars);
    if (resolved.ok) bodies.push(trapezeBody(resolved));
  }
  for (const id of supports.designedOrder) {
    const resolved = resolveDesigned(doc, own(supports.designed, id) as DesignedSupport);
    if (resolved.ok) bodies.push(designedBody(resolved));
  }
  const unchanged = bodies.length === stale.size && bodies.every((body) => JSON.stringify(doc.entities[body.id]) === JSON.stringify(body));
  if (unchanged) return doc;
  const entities: Record<string, Entity> = {};
  for (const [id, entity] of Object.entries(doc.entities)) if (!stale.has(id)) entities[id] = entity;
  const fresh = new Set(bodies.map((body) => body.id));
  const order = doc.order.filter((id) => !stale.has(id) || fresh.has(id));
  for (const body of bodies) {
    entities[body.id] = body;
    if (!stale.has(body.id)) order.push(body.id);
  }
  const { layers, layerOrder } = ensureLayerIds(doc.layers, doc.layerOrder, new Set(bodies.map((body) => body.layerId)), LAYER_COLORS);
  return {
    ...doc,
    entities,
    order,
    layers,
    layerOrder,
    selection: doc.selection.filter((id) => entities[id] !== undefined || !stale.has(id)),
  };
}
