// Pure glue between the core render plan (R-BATCH-v1) and the viewport: which entities the batch renderer owns, and the draw buckets
// (one InstancedMesh each) of a plan. No three.js, no React.

import type { Entity, EntityId } from '@core/model/types';
import { LEVEL_CULLED, type PlanScene, type RenderPlan } from '@core/geometry/renderPlan';
import type { PlanCamera } from '@core/geometry/renderPlanCamera';
import { hasPrimitiveFaceColors } from '../entities/primitiveFaceColoring';
import { splitImpostors } from './impostorMath';

/** Visible 3D entities from which the plan renderer takes over from the per-entity path (below it the existing renderer is cheaper and exact). */
export const PLANT_BATCH_MIN_INSTANCES = 1500;

/** Kinds whose prototype geometry the LOD cache can build entity-locally (same placement as the per-entity branches). */
const PLANT_KINDS: ReadonlySet<Entity['kind']> = new Set([
  'box',
  'cylinder',
  'cone',
  'sphere',
  'torus',
  'wedge',
  'pyramid',
  'revolution',
  'mesh',
]);

/** True when the plant renderer can draw `entity` (a solid with per-face colours, or any other kind, stays on the per-entity path). */
export function isPlantBatchable(entity: Entity): boolean {
  if (!PLANT_KINDS.has(entity.kind) || hasPrimitiveFaceColors(entity)) return false;
  return (
    entity.kind !== 'mesh' || ((entity.faceColors === undefined || entity.faceColors.length === 0) && entity.vertexColors === undefined)
  );
}

/**
 * Ids of the entities the plant renderer draws: in the plan, a batchable kind, and not claimed by the per-entity path (`needsOwnPath`:
 * animated, finished, transitioning, ghosted, tinted, hidden, exploded...).
 */
export function plantCoveredIds(
  scene: PlanScene,
  entities: Readonly<Record<EntityId, Entity>>,
  needsOwnPath: (entity: Entity) => boolean,
): Set<EntityId> {
  const covered = new Set<EntityId>();
  for (const { id } of scene.instances) {
    const entity = Object.hasOwn(entities, id) ? entities[id] : undefined;
    if (entity !== undefined && isPlantBatchable(entity) && !needsOwnPath(entity)) covered.add(id);
  }
  return covered;
}

export interface ImpostorOptions {
  readonly camera: PlanCamera;
  /** Scene indices drawn as impostors by the previous plan (hysteresis). */
  readonly held?: ReadonlySet<number>;
  /** True when the prototype has a usable atlas; `entityId` is any instance of it. Asked once per LOD1 bucket. */
  readonly available: (prototypeKey: string, entityId: EntityId) => boolean;
}

export interface DrawBucket {
  /** Stable React key and mesh identity: `prototypeKey|materialClass|lod`. */
  readonly key: string;
  readonly prototypeKey: string;
  readonly materialClass: string;
  readonly lod: 0 | 1 | 2;
  /** Entity id per instance: the index is the `instanceId` of a pick. */
  readonly ids: readonly EntityId[];
  /** Scene instance index per instance, ascending (the key of the instance BVH). */
  readonly members: readonly number[];
  /** Prototype key per instance (a LOD2 box bucket mixes prototypes). */
  readonly prototypes: readonly string[];
  /** Drawn as camera-facing octahedral billboards (a far LOD1 bucket); picking still tests the real LOD1 geometry. */
  readonly impostor?: true;
  /** Every unique-geometry (single-instance) prototype of one material class at LOD0, each with its own geometry: one multi-draw
   *  BatchedMesh, not one InstancedMesh per instance (3 000 draw calls per pass on a sugar factory). `prototypes[i]` is instance i's. */
  readonly unique?: true;
}

/**
 * The plan's buckets (plus one LOD0 `unique` bucket per material class of unique-geometry instances) as draw buckets restricted to
 * `covered`; empty buckets dropped.
 * With `keepCulled` (camera in motion) the instances the plan culled by size stay as LOD2 boxes (`$culled`), so nothing inside the
 * widened frustum blinks out while orbiting; the settled plan culls them.
 * @invariant order = plan order (buckets sorted by code unit, then unique batches), members ascending, culled boxes last
 */
export function drawBuckets(
  scene: PlanScene,
  plan: RenderPlan,
  covered: ReadonlySet<EntityId>,
  keepCulled = false,
  impostors?: ImpostorOptions,
): DrawBucket[] {
  const result: DrawBucket[] = [];
  const push = (
    prototypeKey: string,
    materialClass: string,
    lod: 0 | 1 | 2,
    members: readonly number[],
    flag?: 'impostor' | 'unique',
  ): void => {
    const ids: EntityId[] = [];
    const kept: number[] = [];
    const prototypes: string[] = [];
    for (const index of members) {
      const instance = scene.instances[index];
      if (instance === undefined || !covered.has(instance.id)) continue;
      ids.push(instance.id);
      kept.push(index);
      prototypes.push(scene.prototypeKeys[instance.prototype] ?? '');
    }
    if (ids.length > 0)
      result.push({
        key: `${prototypeKey}|${materialClass}|${lod}${flag === 'impostor' ? '|imp' : ''}`,
        prototypeKey,
        materialClass,
        lod,
        ids,
        members: kept,
        prototypes,
        ...(flag === 'impostor' && { impostor: true as const }),
        ...(flag === 'unique' && { unique: true as const }),
      });
  };
  for (const bucket of plan.buckets) {
    const first = bucket.members[0];
    const firstId = first === undefined ? undefined : scene.instances[first]?.id;
    if (bucket.lod === 1 && impostors !== undefined && firstId !== undefined && impostors.available(bucket.prototypeKey, firstId)) {
      const { near, far } = splitImpostors(scene, bucket.members, impostors.camera, impostors.held);
      push(bucket.prototypeKey, bucket.materialClass, 1, near);
      push(bucket.prototypeKey, bucket.materialClass, 1, far, 'impostor');
    } else push(bucket.prototypeKey, bucket.materialClass, bucket.lod, bucket.members);
  }
  for (const batch of plan.uniqueBatches)
    push(
      '$unique',
      batch.materialClass,
      0,
      [...batch.members].sort((a, b) => a - b),
      'unique',
    );
  if (keepCulled) {
    const byClass = new Map<string, number[]>();
    plan.levels.forEach((level, index) => {
      if (level !== LEVEL_CULLED) return;
      const materialClass = scene.materialClasses[scene.instances[index]?.materialClass ?? 0] ?? '';
      const list = byClass.get(materialClass);
      if (list === undefined) byClass.set(materialClass, [index]);
      else list.push(index);
    });
    for (const [materialClass, members] of byClass) push('$culled', materialClass, 2, members);
  }
  return result;
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

function sameBucket(a: DrawBucket, b: DrawBucket): boolean {
  return (
    a.key === b.key &&
    a.lod === b.lod &&
    a.impostor === b.impostor &&
    sameList(a.ids, b.ids) &&
    sameList(a.members, b.members) &&
    sameList(a.prototypes, b.prototypes)
  );
}

/**
 * `next` with every bucket whose content did not change replaced by its `previous` object: a re-plan while the camera moves (every few
 * hundred ms) then re-renders and rewrites only the buckets that really changed, not the thousands of a plant.
 */
export function stableBuckets(previous: readonly DrawBucket[], next: readonly DrawBucket[]): DrawBucket[] {
  const byKey = new Map(previous.map((bucket) => [bucket.key, bucket]));
  return next.map((bucket) => {
    const before = byKey.get(bucket.key);
    return before !== undefined && sameBucket(before, bucket) ? before : bucket;
  });
}

/** A bucket the plan dropped, kept mounted (empty) since `since` (ms). */
export interface RetiredBucket {
  readonly since: number;
}

/**
 * `live` plus, after it, an empty stand-in for each bucket of `rendered` that the plan dropped less than `keepMs` ago: its InstancedMesh
 * stays mounted (drawing nothing), so a bucket that blinks out and back while the camera moves (an LOD or frustum edge) is not disposed
 * and rebuilt (GPU buffers, shader program) each time. A stand-in goes once expired or as soon as its bucket is live again.
 */
export function withRetiredBuckets(
  rendered: readonly DrawBucket[],
  live: readonly DrawBucket[],
  retired: ReadonlyMap<string, RetiredBucket>,
  now: number,
  keepMs: number,
): { buckets: DrawBucket[]; retired: Map<string, RetiredBucket> } {
  const liveKeys = new Set(live.map((bucket) => bucket.key));
  const buckets = [...live];
  const nextRetired = new Map<string, RetiredBucket>();
  for (const bucket of rendered) {
    if (liveKeys.has(bucket.key)) continue;
    const since = retired.get(bucket.key)?.since ?? now;
    if (now - since > keepMs) continue;
    nextRetired.set(bucket.key, { since });
    buckets.push(bucket.ids.length === 0 ? bucket : { ...bucket, ids: [], members: [], prototypes: [] });
  }
  return { buckets, retired: nextRetired };
}

/** Unique-geometry instances of the scene that the plant renderer draws (`covered`), per material class: what each class's batch holds. */
export function uniqueMembersByClass(
  scene: PlanScene,
  covered: ReadonlySet<EntityId>,
): Map<string, { members: number[]; ids: EntityId[]; prototypes: string[] }> {
  const byClass = new Map<string, { members: number[]; ids: EntityId[]; prototypes: string[] }>();
  scene.instances.forEach((instance, index) => {
    if (scene.prototypeCounts[instance.prototype] !== 1 || !covered.has(instance.id)) return;
    const materialClass = scene.materialClasses[instance.materialClass] ?? '';
    let entry = byClass.get(materialClass);
    if (entry === undefined) byClass.set(materialClass, (entry = { members: [], ids: [], prototypes: [] }));
    entry.members.push(index);
    entry.ids.push(instance.id);
    entry.prototypes.push(scene.prototypeKeys[instance.prototype] ?? '');
  });
  return byClass;
}

/** Entity id of a pick (`instanceId` of the bucket's InstancedMesh), undefined when out of range. */
export function entityIdAt(bucket: Pick<DrawBucket, 'ids'>, instanceId: number | undefined): EntityId | undefined {
  return instanceId === undefined ? undefined : bucket.ids[instanceId];
}
