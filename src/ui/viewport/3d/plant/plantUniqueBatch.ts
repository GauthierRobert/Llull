// The unique-geometry instances of one material class as ONE THREE.BatchedMesh (WEBGL_multi_draw: one draw call per pass, per-instance
// frustum culling, matrices and colours in data textures). An instance is added the first time a plan draws it and only hidden when a later
// plan drops it, so a camera move toggles visibility flags instead of rebuilding geometry. Picking goes through the scene's instance BVH
// (`CandidateSource`) and tests only the candidates' draw ranges. Imperative three.js, no React.

import * as THREE from 'three';
import type { Entity, EntityId } from '@core/model/types';
import { isClippedAway } from '../review/activeClipPlanes';
import { buildLod0 } from './LodGeometryCache';
import { bucketMatrices } from './plantMatrices';
import type { CandidateSource } from './plantPick';

/** Capacity grows by this factor when an instance or a geometry does not fit (BatchedMesh copies its buffers on growth). */
const GROWTH = 1.5;
const MIN_INSTANCES = 64;
const MIN_VERTICES = 4096;

/** `geometry` with exactly a Float32 position + normal and a Uint32 index, as every geometry of one BatchedMesh must have. */
export function batchableGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const source = geometry.getAttribute('position');
  const out = new THREE.BufferGeometry();
  if (source === undefined) return out;
  const count = source.count;
  const position = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    position[i * 3] = source.getX(i);
    position[i * 3 + 1] = source.getY(i);
    position[i * 3 + 2] = source.getZ(i);
  }
  out.setAttribute('position', new THREE.BufferAttribute(position, 3));
  const normals = geometry.getAttribute('normal');
  if (normals !== undefined && normals.count === count) {
    const normal = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      normal[i * 3] = normals.getX(i);
      normal[i * 3 + 1] = normals.getY(i);
      normal[i * 3 + 2] = normals.getZ(i);
    }
    out.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  }
  const index = new Uint32Array(geometry.index === null ? count : geometry.index.count);
  if (geometry.index === null) for (let i = 0; i < count; i++) index[i] = i;
  else for (let i = 0; i < index.length; i++) index[i] = geometry.index.getX(i);
  out.setIndex(new THREE.BufferAttribute(index, 1));
  if (out.getAttribute('normal') === undefined) out.computeVertexNormals();
  return out;
}

const scratchMesh = new THREE.Mesh(new THREE.BufferGeometry());
const scratchInverse = new THREE.Matrix4();
const scratchInstance = new THREE.Matrix4();
const scratchRay = new THREE.Ray();
const scratchHits: THREE.Intersection[] = [];
const scratchRange: THREE.BatchedMeshGeometryRange = {
  vertexStart: 0,
  vertexCount: 0,
  reservedVertexCount: 0,
  indexStart: 0,
  indexCount: 0,
  reservedIndexCount: 0,
  start: 0,
  count: 0,
};

/** Instances of one batch: scene indices, their entity ids and prototype keys (parallel arrays). */
export interface UniqueMembers {
  readonly members: readonly number[];
  readonly ids: readonly EntityId[];
  readonly prototypes: readonly string[];
}

function prototypeGeometry(entity: Entity): THREE.BufferGeometry {
  const built = buildLod0(entity);
  const geometry = batchableGeometry(built);
  built.dispose();
  return geometry;
}

export class UniqueBatch {
  readonly mesh: THREE.BatchedMesh;
  /** Entity id per batch instance id. */
  readonly entityAt: EntityId[] = [];
  private readonly geometryOf = new Map<string, number>();
  private readonly instanceOfMember = new Map<number, number>();
  private readonly visible = new Set<number>();
  private vertexCapacity: number;
  private indexCapacity: number;

  /**
   * Every instance of `all` (the class's unique instances in the whole scene) is added at once, hidden, into buffers sized to fit them:
   * a camera move then only toggles visibility, and the buffers are never regrown and re-uploaded mid-gesture.
   */
  constructor(material: THREE.Material, all: UniqueMembers, entities: Readonly<Record<EntityId, Entity>>) {
    const geometries = new Map<string, THREE.BufferGeometry>();
    let vertices = 0;
    let indices = 0;
    all.ids.forEach((id, slot) => {
      const prototypeKey = all.prototypes[slot] ?? '';
      const entity = entities[id];
      if (entity === undefined || geometries.has(prototypeKey)) return;
      const geometry = prototypeGeometry(entity);
      geometries.set(prototypeKey, geometry);
      vertices += geometry.getAttribute('position')?.count ?? 0;
      indices += geometry.index?.count ?? 0;
    });
    this.vertexCapacity = Math.max(MIN_VERTICES, vertices);
    this.indexCapacity = Math.max(MIN_VERTICES, indices);
    this.mesh = new THREE.BatchedMesh(Math.max(MIN_INSTANCES, all.ids.length), this.vertexCapacity, this.indexCapacity, material);
    this.mesh.sortObjects = false;
    this.mesh.perObjectFrustumCulled = true;
    for (const [prototypeKey, geometry] of geometries) {
      this.geometryOf.set(prototypeKey, this.mesh.addGeometry(geometry));
      geometry.dispose();
    }
    all.members.forEach((member, slot) => {
      const entity = entities[all.ids[slot] ?? ''];
      if (entity !== undefined) this.add(member, all.ids[slot] ?? '', all.prototypes[slot] ?? '', entity);
    });
  }

  /** Shows exactly the instances of `members` (scene indices, entity `ids[i]`, prototype `prototypes[i]`), adding the ones not seen yet. */
  sync(
    members: readonly number[],
    ids: readonly EntityId[],
    prototypes: readonly string[],
    entities: Readonly<Record<EntityId, Entity>>,
  ): void {
    const shown = new Set<number>();
    members.forEach((member, slot) => {
      let instanceId = this.instanceOfMember.get(member);
      if (instanceId === undefined) {
        const entity = entities[ids[slot] ?? ''];
        if (entity === undefined) return;
        instanceId = this.add(member, ids[slot] ?? '', prototypes[slot] ?? '', entity);
      }
      shown.add(instanceId);
    });
    for (const instanceId of this.visible) if (!shown.has(instanceId)) this.mesh.setVisibleAt(instanceId, false);
    for (const instanceId of shown) if (!this.visible.has(instanceId)) this.mesh.setVisibleAt(instanceId, true);
    this.visible.clear();
    for (const instanceId of shown) this.visible.add(instanceId);
  }

  /** Colour of every instance (`colourOf` gets the entity id). */
  paint(colourOf: (id: EntityId, target: THREE.Color) => void): void {
    const colour = new THREE.Color();
    this.entityAt.forEach((id, instanceId) => {
      colourOf(id, colour);
      this.mesh.setColorAt(instanceId, colour);
    });
  }

  /** `Object3D.raycast` of the batch: only the BVH candidates that are drawn are tested, each on its own draw range. */
  raycaster(candidates: CandidateSource): (raycaster: THREE.Raycaster, intersects: THREE.Intersection[]) => void {
    const batch = this.mesh;
    return (raycaster, intersects) => {
      scratchInverse.copy(batch.matrixWorld).invert();
      scratchRay.copy(raycaster.ray).applyMatrix4(scratchInverse);
      const { origin, direction } = scratchRay;
      const geometry = scratchMesh.geometry;
      geometry.index = batch.geometry.index;
      geometry.attributes = batch.geometry.attributes;
      geometry.boundingBox ??= new THREE.Box3();
      geometry.boundingSphere ??= new THREE.Sphere();
      scratchMesh.material = batch.material;
      for (const member of candidates([origin.x, origin.y, origin.z], [direction.x, direction.y, direction.z])) {
        const instanceId = this.instanceOfMember.get(member);
        if (instanceId === undefined || !this.visible.has(instanceId)) continue;
        const geometryId = batch.getGeometryIdAt(instanceId);
        batch.getGeometryRangeAt(geometryId, scratchRange);
        geometry.setDrawRange(scratchRange.start, scratchRange.count);
        batch.getBoundingBoxAt(geometryId, geometry.boundingBox);
        batch.getBoundingSphereAt(geometryId, geometry.boundingSphere);
        scratchMesh.matrixWorld.multiplyMatrices(batch.matrixWorld, batch.getMatrixAt(instanceId, scratchInstance));
        scratchHits.length = 0;
        scratchMesh.raycast(raycaster, scratchHits);
        for (const hit of scratchHits) {
          if (isClippedAway(hit.point)) continue;
          hit.object = batch;
          hit.instanceId = instanceId;
          intersects.push(hit);
        }
      }
      geometry.index = null;
      geometry.attributes = {};
    };
  }

  dispose(): void {
    this.mesh.dispose();
  }

  private add(member: number, id: EntityId, prototypeKey: string, entity: Entity): number {
    let geometryId = this.geometryOf.get(prototypeKey);
    if (geometryId === undefined) {
      const geometry = prototypeGeometry(entity);
      this.reserve(geometry.getAttribute('position')?.count ?? 0, geometry.index?.count ?? 0);
      geometryId = this.mesh.addGeometry(geometry);
      geometry.dispose();
      this.geometryOf.set(prototypeKey, geometryId);
    }
    if (this.mesh.instanceCount >= this.mesh.maxInstanceCount) this.mesh.setInstanceCount(Math.ceil(this.mesh.maxInstanceCount * GROWTH));
    const instanceId = this.mesh.addInstance(geometryId);
    this.mesh.setMatrixAt(instanceId, scratchInstance.fromArray(bucketMatrices([entity])));
    this.mesh.setVisibleAt(instanceId, false);
    this.instanceOfMember.set(member, instanceId);
    this.entityAt[instanceId] = id;
    return instanceId;
  }

  private reserve(vertices: number, indices: number): void {
    const { unusedVertexCount, unusedIndexCount } = this.mesh;
    if (vertices <= unusedVertexCount && indices <= unusedIndexCount) return;
    const usedVertices = this.vertexCapacity - unusedVertexCount;
    const usedIndices = this.indexCapacity - unusedIndexCount;
    this.vertexCapacity = Math.ceil(Math.max(usedVertices + vertices, this.vertexCapacity * GROWTH));
    this.indexCapacity = Math.ceil(Math.max(usedIndices + indices, this.indexCapacity * GROWTH));
    this.mesh.setGeometrySize(this.vertexCapacity, this.indexCapacity);
  }
}
