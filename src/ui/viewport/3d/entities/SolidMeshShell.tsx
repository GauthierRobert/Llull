// Shared shell of every 3D solid branch: selection click, display-mode material, BVH raycasting, disposal (R9).

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { BaseEntity } from '@core/model/types';
import { selectOnClick } from '@ui/viewport/selectClick';
import { useBoundsTree, useReleaseOnCleanup } from '../../useDisposable';
import { displayMetalness } from '../displayMetalness';
import { useMaterialProps, type PbrMaterial } from '../useMaterialProps';
import { applyBoxUvs, useFinishTextures } from '../useFinishTextures';
import { useViewportStore } from '@ui/store';
import { useGhostStore } from '@ui/store/ghostStore';
import { useTintStore } from '@ui/store/tintStore';
import { setOnSelectionLayer } from '../effects/selectionLayer';
import { AppearanceMaterial } from '../appearance/AppearanceMaterial';
import { useSolidAppearance } from '../appearance/useSolidAppearance';

export interface SolidSurface {
  roughness: number;
  metalness: number;
  envMapIntensity: number;
}

const DEFAULT_SOLID_SURFACE: SolidSurface = { roughness: 0.45, metalness: 0.08, envMapIntensity: 0.8 };

export interface SolidMeshKindProps<E extends BaseEntity> {
  entity: E;
  selected: boolean;
  onSelect: (id: string, additive: boolean) => void;
  /** From an assigned document material. */
  pbrMaterial?: PbrMaterial | undefined;
}

interface SolidMeshShellProps {
  entity: Pick<BaseEntity, 'id' | 'position' | 'rotation' | 'color' | 'appearance'>;
  geometry: THREE.BufferGeometry;
  selected: boolean;
  onSelect: (id: string, additive: boolean) => void;
  pbrMaterial?: PbrMaterial | undefined;
  surface?: SolidSurface;
  /** Both faces whatever the display mode. */
  doubleSided?: boolean;
  /** BVH for raycasting (default true). */
  boundsTree?: boolean;
  /** Colours come from the geometry's `color` attribute (analysis colour maps). */
  vertexColors?: boolean;
}

export function SolidMeshShell({
  entity,
  geometry,
  selected,
  onSelect,
  pbrMaterial,
  surface = DEFAULT_SOLID_SURFACE,
  doubleSided = false,
  boundsTree = true,
  vertexColors = false,
}: SolidMeshShellProps): React.ReactElement {
  const { position, rotation, color } = entity;

  // O(log n) raycasts; freed with the geometry.
  useBoundsTree(boundsTree ? geometry : undefined);
  useReleaseOnCleanup(geometry, (built) => built.dispose());
  useEffect(() => {
    if (!boundsTree) geometry.computeBoundingBox();
  }, [geometry, boundsTree]);

  // The edge pass outlines whatever is on the selection layer.
  const meshRef = useRef<THREE.Mesh>(null);
  useLayoutEffect(() => {
    // Outside a Canvas (a DOM render in tests) the ref is not a three object.
    if (meshRef.current instanceof THREE.Object3D) setOnSelectionLayer(meshRef.current, selected);
  }, [selected]);

  const ghosted = useGhostStore((s) => s.ghostedIds.has(entity.id));
  const tint = useTintStore((s) => s.tints.get(entity.id));
  const matProps = useMaterialProps({
    color: tint ?? color,
    selected,
    ...surface,
    // A tint (profile rule, class colour, overlay) replaces the colour only: the surface (material or material class) stays.
    pbrOverride: pbrMaterial === undefined || tint === undefined ? pbrMaterial : { ...pbrMaterial, color: tint },
    ghosted,
  });
  const displayMode = useViewportStore((s) => s.displayMode);
  // Resolution order: entity appearance, material appearance, procedural finish, plain colour / metalness / roughness.
  const appearance = useSolidAppearance(entity, pbrMaterial, {
    color: pbrMaterial?.color ?? color,
    metalness: pbrMaterial?.metalness ?? surface.metalness,
    roughness: pbrMaterial?.roughness ?? surface.roughness,
  });
  const finishScale = appearance === null ? pbrMaterial?.finish?.scale : undefined;
  const textures = useFinishTextures(appearance === null ? pbrMaterial : undefined);
  const uvScale = appearance?.needsUvs === true ? appearance.plan.uvScale : finishScale;
  // Image / finish maps need UVs: stored ones are kept, otherwise box-projected per geometry / tile size, before the frame draws.
  useLayoutEffect(() => {
    if (uvScale !== undefined && geometry.userData['storedUvs'] !== true) applyBoxUvs(geometry, uvScale);
  }, [geometry, uvScale]);
  const glassThickness = useMemo(() => {
    geometry.computeBoundingSphere();
    return (geometry.boundingSphere?.radius ?? 0) * 0.5;
  }, [geometry]);
  const appearanceActive = appearance !== null && displayMode === 'shaded' && !ghosted && tint === undefined;
  const textured = textures !== null && displayMode === 'shaded' && !ghosted && tint === undefined;

  return (
    <mesh
      ref={meshRef}
      name={entity.id}
      geometry={geometry}
      position={position}
      rotation={rotation}
      onClick={selectOnClick(entity.id, onSelect)}
      castShadow
      receiveShadow
    >
      {/* Pushed back so lines drawn on the surface (contours, outlines) stay visible. */}
      {appearanceActive ? (
        <AppearanceMaterial
          plan={appearance.plan}
          maps={appearance.maps}
          selectionEmissive={selected ? { color: matProps.emissive, intensity: matProps.emissiveIntensity } : undefined}
          thickness={glassThickness}
          side={doubleSided ? THREE.DoubleSide : matProps.side}
        />
      ) : textured ? (
        <meshPhysicalMaterial
          {...matProps}
          color="#ffffff"
          roughness={1}
          metalness={displayMetalness(1)}
          map={textures.map}
          normalMap={textures.normalMap}
          normalScale={new THREE.Vector2(textures.normalScale, textures.normalScale)}
          roughnessMap={textures.roughnessMap}
          metalnessMap={textures.roughnessMap}
          clearcoat={textures.clearcoat}
          clearcoatRoughness={0.04}
          side={doubleSided ? THREE.DoubleSide : matProps.side}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      ) : (
        <meshStandardMaterial
          // transparent / depthWrite only take effect on a fresh material: rebuild it when the ghost state flips
          key={ghosted ? 'ghost' : 'solid'}
          {...matProps}
          {...(vertexColors ? { vertexColors: true, color: '#ffffff' } : {})}
          side={doubleSided ? THREE.DoubleSide : matProps.side}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      )}
    </mesh>
  );
}
