// A plant `unique` bucket (every single-instance prototype of one material class) as one BatchedMesh (`UniqueBatch`): a re-plan toggles
// instance visibility, colours follow the entity / material / tint / selection like the instanced buckets, a click maps the batch
// instance id back to its entity.

import { useEffect, useMemo } from 'react';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Entity, EntityId } from '@core/model/types';
import type { DisplayMode } from '@ui/store';
import { useTintStore } from '@ui/store/tintStore';
import { isAdditiveSelect } from '../../selectClick';
import { SELECTION_EMISSIVE, SELECTION_EMISSIVE_INTENSITY, XRAY_OPACITY } from '../../viewportPalette';
import { useReleaseOnCleanup } from '../../useDisposable';
import { useRenderQuality } from '../useRenderQuality';
import type { DrawBucket } from './plantBatchPlan';
import { instanceBaseColour } from './plantInstanceColours';
import type { CandidateSource } from './plantPick';
import { UniqueBatch, type UniqueMembers } from './plantUniqueBatch';

const SELECTED = new THREE.Color(SELECTION_EMISSIVE);

export interface PlantUniqueBatchMeshProps {
  bucket: DrawBucket;
  /** Every unique instance of the bucket's class in the scene (drawn or not): the batch is filled with them once. */
  all: UniqueMembers;
  entities: Readonly<Record<EntityId, Entity>>;
  material: THREE.Material;
  materialColour: string | undefined;
  displayMode: DisplayMode;
  selectionSet: ReadonlySet<EntityId>;
  onSelect: (id: EntityId, additive: boolean) => void;
  candidates: CandidateSource;
}

export function PlantUniqueBatchMesh({
  bucket,
  all,
  entities,
  material,
  materialColour,
  displayMode,
  selectionSet,
  onSelect,
  candidates,
}: PlantUniqueBatchMeshProps): React.ReactElement {
  const tints = useTintStore((s) => s.tints);
  const { keyShadows, plantShadowMaxLod } = useRenderQuality();
  // One batch per (material, scene members): an edit makes a new plan scene, so the batch is rebuilt with it.
  const batch = useMemo(() => new UniqueBatch(material, all, entities), [material, all, entities]);
  useReleaseOnCleanup(batch, (built) => built.dispose());

  // Rendering reads the visibility flags; syncing in render keeps the first frame complete (no blank frame before an effect).
  batch.sync(bucket.members, bucket.ids, bucket.prototypes, entities);

  useEffect(() => {
    batch.paint((id, target) => {
      target.set(instanceBaseColour(id, entities[id], materialColour, tints));
      if (selectionSet.has(id)) target.lerp(SELECTED, SELECTION_EMISSIVE_INTENSITY);
    });
  }, [batch, bucket, entities, materialColour, selectionSet, tints]);

  useEffect(() => {
    if (displayMode !== 'xray') return;
    (material as THREE.MeshStandardMaterial).opacity = bucket.ids.some((id) => selectionSet.has(id))
      ? XRAY_OPACITY.selected
      : XRAY_OPACITY.idle;
    material.needsUpdate = true;
  }, [displayMode, bucket, selectionSet, material]);

  const raycast = useMemo(() => batch.raycaster(candidates), [batch, candidates]);

  function handleClick(event: ThreeEvent<MouseEvent>): void {
    event.stopPropagation();
    const id = event.instanceId === undefined ? undefined : batch.entityAt[event.instanceId];
    if (id !== undefined) onSelect(id, isAdditiveSelect(event.nativeEvent));
  }

  return (
    <primitive
      object={batch.mesh}
      onClick={handleClick}
      raycast={raycast}
      castShadow={plantShadowMaxLod >= 0}
      receiveShadow={keyShadows}
      userData={{ instanceIds: batch.entityAt }}
    />
  );
}
