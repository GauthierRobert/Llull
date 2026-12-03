// The three.js material of a solid with an appearance: MeshPhysicalMaterial from a `SurfacePlan` and the loaded image maps.
// Channels: base colour (value tint x map), metalness / roughness (value x map), tangent-space normal, emission, transmission + ior
// (glass), clearcoat. Shaded display mode only; the caller keeps the plain material for wireframe / x-ray / ghost / tint.

import { useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { activeSwizzles, patchFragmentShader, swizzleKey, type SwizzleTarget } from './channelSwizzle';
import { displayMetalness } from '../displayMetalness';
import type { AppearanceMaps } from './useAppearanceMaps';
import type { SurfacePlan } from './surfacePlan';
import { useRenderQuality } from '../useRenderQuality';

interface AppearanceMaterialProps {
  plan: SurfacePlan;
  maps: AppearanceMaps;
  /** Selection highlight: replaces the emission while selected. */
  selectionEmissive?: { readonly color: string; readonly intensity: number } | undefined;
  /** Refraction depth of glass, document units (a fraction of the solid's size). */
  thickness: number;
  side: THREE.Side;
}

/** Opacity of see-through glass (`refractiveGlass` off): fully transmissive glass keeps a quarter of its colour. */
export function seeThroughOpacity(transmission: number): number {
  return Math.max(0.25, 1 - 0.75 * transmission);
}

export function AppearanceMaterial({ plan, maps, selectionEmissive, thickness, side }: AppearanceMaterialProps): React.ReactElement {
  const { refractiveGlass } = useRenderQuality();
  const glass = plan.transmission > 0;
  const refracts = glass && refractiveGlass;
  const normalScale = useMemo(() => new THREE.Vector2(plan.normalScale, plan.normalScale), [plan.normalScale]);
  const emissive = selectionEmissive?.color ?? plan.emissive;
  const emissiveIntensity = selectionEmissive?.intensity ?? plan.emissiveIntensity;
  // A map appearing or going away changes the shader program: a fresh material, as the ghost / solid switch does.
  const swizzles = useMemo(() => {
    const loaded = new Set<SwizzleTarget>(
      (['roughness', 'metalness', 'transmission', 'coat'] as const).filter((target) => maps[target] !== undefined),
    );
    return activeSwizzles(plan.swizzles, loaded);
  }, [plan.swizzles, maps]);
  const swizzle = swizzleKey(swizzles);
  // A map packed in another channel than three.js reads (roughness G, metalness B, transmission / clearcoat R): rewrite that sample.
  const onBeforeCompile = useCallback(
    (shader: { fragmentShader: string }): void => {
      shader.fragmentShader = patchFragmentShader(shader.fragmentShader, swizzles, THREE.ShaderChunk);
    },
    [swizzles],
  );
  const programKey =
    swizzle +
    '|' +
    Object.keys(maps).sort().join(',') +
    (refracts ? '|glass' : glass ? '|see-through' : '') +
    (plan.clearcoat > 0 ? '|coat' : '');
  return (
    <meshPhysicalMaterial
      key={programKey}
      {...(swizzle !== '' && { onBeforeCompile, customProgramCacheKey: () => swizzle })}
      color={plan.color}
      metalness={displayMetalness(plan.metalness)}
      roughness={plan.roughness}
      emissive={emissive}
      emissiveIntensity={emissiveIntensity}
      transmission={refracts ? plan.transmission : 0}
      ior={plan.ior}
      thickness={refracts ? thickness : 0}
      {...(glass && !refracts && { transparent: true, opacity: seeThroughOpacity(plan.transmission), depthWrite: false })}
      clearcoat={plan.clearcoat}
      clearcoatRoughness={plan.clearcoatRoughness}
      envMapIntensity={1}
      side={side}
      polygonOffset
      polygonOffsetFactor={1}
      polygonOffsetUnits={1}
      {...(maps.baseColor !== undefined && { map: maps.baseColor })}
      {...(maps.metalness !== undefined && { metalnessMap: maps.metalness })}
      {...(maps.roughness !== undefined && { roughnessMap: maps.roughness })}
      {...(maps.normal !== undefined && { normalMap: maps.normal, normalScale })}
      {...(maps.emission !== undefined && { emissiveMap: maps.emission })}
      {...(refracts && maps.transmission !== undefined && { transmissionMap: maps.transmission })}
      {...(maps.coat !== undefined && { clearcoatMap: maps.coat })}
    />
  );
}
