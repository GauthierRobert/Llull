/**
 * The snapshot a link holds (RV1 RV-M5): which entities of a source document become the link's components, how nested components are
 * re-keyed, and how its triangles are counted and tiled. Pure except for the optional asset / tile ports it is handed.
 */

import { type CadDocument, type Component, type Entity, DEFAULT_LAYER_ID, is3D } from '../../model/types';
import { isSheet } from '../../model/curveKinds';
import type { MeshTileSetRef } from '../../model/meshTileSet';
import { LINK_TILE_THRESHOLD } from '../../model/documentLink';
import type { MeshAssetPort } from '../../geometry/mesh/assets';
import type { MeshTilePort } from '../../geometry/meshTiles';
import { expandInstance } from '../../geometry/instanceExpansion';
import { solidTriangles } from '../../geometry/solidTriangles';
import { sheetTriangles } from '../../geometry/nurbsSurface';
import type { Triangle } from '../../geometry/triangles';
import { findComponentCycle } from '../assembly/assemblies';

const MAX_NESTING = 32;

/** Triangles above which a link is refused with LINK_LIMIT (named, provisional: ~1 GB of tiling buffers); counted from what the snapshot really holds. */
export const LINK_MAX_TRIANGLES = 20_000_000;
/** Leaf entities (instances expanded) above which a link is refused with LINK_LIMIT: a nest of instances multiplies. */
export const LINK_MAX_LEAVES = 100_000;

/** The LINK_LIMIT message when `triangles` (from `snapshotTriangleCount`) is over the limits, else null. */
export function linkLimitProblem(triangles: number): string | null {
  if (triangles <= LINK_MAX_TRIANGLES) return null;
  return Number.isFinite(triangles)
    ? `the snapshot holds ${triangles} triangles; the limit is ${LINK_MAX_TRIANGLES}`
    : `the snapshot expands to more than ${LINK_MAX_LEAVES} leaf entities (nested instances); the limit is ${LINK_MAX_LEAVES}`;
}

/** The rule of the snapshot: solids, meshes, instances and NURBS sheets. 2D shapes, 3D curves, lights and cameras stay in the source. */
export const isSnapshotEntity = (entity: Entity): boolean => is3D(entity) || isSheet(entity);

/** `entity` as the snapshot keeps it: on the default layer, without source-only references (material name, appearance); the colour stays. */
function cleaned(entity: Entity, componentIds: ReadonlyMap<string, string>): Entity {
  const copy = { ...entity, layerId: DEFAULT_LAYER_ID } as Entity;
  delete copy.materialId;
  delete copy.appearance;
  if (copy.kind === 'instance') return { ...copy, componentId: componentIds.get(copy.componentId) ?? copy.componentId };
  return copy;
}

export interface LinkSnapshot {
  /** Main component first; nested components re-keyed `<mainId>.<sourceComponentId>`, all carrying `linkId`. */
  readonly components: Readonly<Record<string, Component>>;
  readonly entities: number;
  /** Source instance arrays that were not imported. */
  readonly skippedInstanceArrays: number;
}

/** Ids of the source components reachable from the snapshot entities of `entities` (nested instances, transitively). */
function reachableComponents(source: CadDocument, entities: readonly Entity[]): string[] {
  const reached = new Set<string>();
  const pending = entities.flatMap((entity) => (entity.kind === 'instance' ? [entity.componentId] : []));
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (reached.has(id) || !Object.hasOwn(source.components, id)) continue;
    reached.add(id);
    for (const child of Object.values((source.components[id] as Component).entities))
      if (child.kind === 'instance') pending.push(child.componentId);
  }
  return [...reached];
}

function componentOf(id: string, name: string, linkId: string, entities: readonly Entity[], rekey: ReadonlyMap<string, string>): Component {
  const kept = entities.filter(isSnapshotEntity);
  return {
    id,
    name,
    entities: Object.fromEntries(kept.map((entity) => [entity.id, cleaned(entity, rekey)])),
    order: kept.map((entity) => entity.id),
    linkId,
  };
}

/** The snapshot of `source` under component id `mainId` for link `linkId`, or the reason it cannot be one (a component cycle). */
export function snapshotDocument(source: CadDocument, linkId: string, mainId: string, name: string): LinkSnapshot | string {
  const topLevel = source.order
    .flatMap((id) => (Object.hasOwn(source.entities, id) ? [source.entities[id] as Entity] : []))
    .filter(isSnapshotEntity);
  const nested = reachableComponents(source, topLevel);
  const rekey = new Map(nested.map((id) => [id, `${mainId}.${id}`]));
  const components: Record<string, Component> = { [mainId]: componentOf(mainId, name, linkId, topLevel, rekey) };
  for (const id of nested) {
    const component = source.components[id] as Component;
    const newId = rekey.get(id) as string;
    components[newId] = componentOf(
      newId,
      component.name,
      linkId,
      component.order.flatMap((cid) => component.entities[cid] ?? []),
      rekey,
    );
  }
  const cycle = findComponentCycle(components, mainId);
  if (cycle !== null) return `the document's components form a cycle (${cycle.join(' -> ')})`;
  return { components, entities: topLevel.length, skippedInstanceArrays: Object.keys(source.instanceArrays ?? {}).length };
}

/** Leaf entities of `entity` in the component frame: an instance is expanded through its component, recursively. */
function* leavesOf(entity: Entity, components: Readonly<Record<string, Component>>, depth = 0): Generator<Entity> {
  if (entity.kind !== 'instance') {
    yield entity;
    return;
  }
  const component = Object.hasOwn(components, entity.componentId) ? components[entity.componentId] : undefined;
  if (component === undefined || depth > MAX_NESTING) return;
  for (const child of expandInstance(entity, component)) yield* leavesOf(child, components, depth + 1);
}

const leafTriangles = (leaf: Entity): Triangle[] => (isSheet(leaf) ? sheetTriangles(leaf) : solidTriangles(leaf));

/** Leaf entities of `component` with nested instances expanded, counted per component in one pass (no expansion; a cycle counts its repeat as 0). */
function structuralLeaves(component: Component, components: Readonly<Record<string, Component>>): number {
  const memo = new Map<string, number>();
  const visit = (current: Component, depth: number): number => {
    let total = 0;
    for (const entity of Object.values(current.entities)) {
      if (entity.kind !== 'instance') total += 1;
      else if (depth <= MAX_NESTING && Object.hasOwn(components, entity.componentId)) {
        const known = memo.get(entity.componentId);
        if (known !== undefined) total += known;
        else {
          memo.set(entity.componentId, 0);
          const counted = visit(components[entity.componentId] as Component, depth + 1);
          memo.set(entity.componentId, counted);
          total += counted;
        }
      }
      if (total > LINK_MAX_LEAVES) return total;
    }
    return total;
  };
  return visit(component, 0);
}

/** Full-resolution triangles of an asset-backed mesh as the asset store records them (never the document's own claim), else null. */
function storedTriangles(leaf: Entity, assets: MeshAssetPort | null | undefined): number | null {
  if (leaf.kind !== 'mesh' || leaf.asset === undefined) return null;
  const recorded = assets?.manifest(leaf.asset.key)?.triangles;
  return recorded !== undefined && Number.isSafeInteger(recorded) && recorded >= 0 ? recorded : null;
}

/**
 * Triangles of the main component at full resolution: an asset-backed mesh counts what the asset store holds for it (the document's `asset.triangles` is
 * untrusted and ignored; an unreadable asset counts its display level). Stops early above the limits: the result is then over `LINK_MAX_TRIANGLES`
 * (infinite when the instances expand past `LINK_MAX_LEAVES`); see `linkLimitProblem`.
 */
export function snapshotTriangleCount(
  components: Readonly<Record<string, Component>>,
  mainId: string,
  assets: MeshAssetPort | null | undefined,
): number {
  const main = components[mainId] as Component;
  if (structuralLeaves(main, components) > LINK_MAX_LEAVES) return Number.POSITIVE_INFINITY;
  let total = 0;
  let leaves = 0;
  for (const id of main.order)
    for (const leaf of leavesOf(main.entities[id] as Entity, components)) {
      leaves += 1;
      if (leaves > LINK_MAX_LEAVES) return Number.POSITIVE_INFINITY;
      total += storedTriangles(leaf, assets) ?? leafTriangles(leaf).length;
      if (total > LINK_MAX_TRIANGLES) return total;
    }
  return total;
}

export interface LinkWarning {
  readonly code: string;
  readonly message: string;
}

export interface TileOutcome {
  readonly tiles?: MeshTileSetRef;
  readonly warnings: readonly LinkWarning[];
}

function hexColor(color: string): number {
  const value = Number.parseInt(color.slice(1), 16);
  return Number.isFinite(value) ? value : 0xc8c8c8;
}

/** Component-frame triangles with one colour and one member (the position in the main component's `order`) each; an asset-backed mesh is read at full resolution when the store holds it (else its display level). */
function tileInput(
  components: Readonly<Record<string, Component>>,
  mainId: string,
  assets: MeshAssetPort | null | undefined,
  total: number,
): { positions: Float32Array; indices: Uint32Array; colors: Uint32Array; members: Uint32Array; lodOnly: number } {
  const positions = new Float32Array(total * 9);
  const colors = new Uint32Array(total);
  const members = new Uint32Array(total);
  let triangle = 0;
  let lodOnly = 0;
  const main = components[mainId] as Component;
  for (const [member, id] of main.order.entries()) {
    for (const leaf of leavesOf(main.entities[id] as Entity, components)) {
      let source = leaf;
      if (leaf.kind === 'mesh' && leaf.asset !== undefined) {
        const full = assets?.readMesh(leaf.asset.key) ?? null;
        if (full === null) lodOnly += 1;
        else source = { ...leaf, mesh: full };
      }
      const rgb = hexColor(leaf.color);
      for (const [a, b, c] of leafTriangles(source)) {
        if (triangle >= total) break;
        positions.set([...a, ...b, ...c], triangle * 9);
        colors[triangle] = rgb;
        members[triangle] = member;
        triangle += 1;
      }
    }
  }
  const used = triangle;
  const indices = new Uint32Array(used * 3).map((_, index) => index);
  return {
    positions: positions.subarray(0, used * 9),
    indices,
    colors: colors.subarray(0, used),
    members: members.subarray(0, used),
    lodOnly,
  };
}

/** Tiles of a large snapshot through `port`; a small one, a missing port or a failing port never refuses the link (warning instead). */
export function tileSnapshot(
  components: Readonly<Record<string, Component>>,
  mainId: string,
  triangles: number,
  port: MeshTilePort | null | undefined,
  assets: MeshAssetPort | null | undefined,
): TileOutcome {
  if (triangles <= LINK_TILE_THRESHOLD) return { warnings: [] };
  if (port === null || port === undefined)
    return {
      warnings: [
        {
          code: 'LINK_UNTILED',
          message: `${triangles} triangles exceed ${LINK_TILE_THRESHOLD} but no mesh tile builder is installed; linked untiled`,
        },
      ],
    };
  const input = tileInput(components, mainId, assets, triangles);
  const outcome = port.build({ positions: input.positions, indices: input.indices, colors: input.colors, members: input.members });
  const warnings: LinkWarning[] =
    input.lodOnly > 0
      ? [{ code: 'LINK_ASSET_LOD_ONLY', message: `${input.lodOnly} asset-backed mesh(es) were unreadable; tiled from their display level` }]
      : [];
  if (!outcome.ok)
    return { warnings: [...warnings, { code: outcome.code, message: `tile build failed (${outcome.message}); linked untiled` }] };
  return { tiles: outcome.tileSet, warnings };
}
