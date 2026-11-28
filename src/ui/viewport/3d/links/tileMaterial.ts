// The one shared material of a tile set (RV1 RV-M5). Without an appearance override the tile's own vertex colours draw (linear, from the
// sRGB bytes). WITH one the override REPLACES the vertex colours: the surface takes the appearance's colour / metalness / roughness /
// emission / glass / clearcoat values (tiles carry no UVs, so its image maps are not applied); `selection` adds the highlight emission.

import * as THREE from 'three';
import type { Appearance } from '@core/model/appearance';
import { displayMetalness } from '../displayMetalness';
import { surfacePlan } from '../appearance/surfacePlan';
import { SELECTION_EMISSIVE, SELECTION_EMISSIVE_INTENSITY } from '../../viewportPalette';

const VERTEX_COLOUR_SURFACE = { color: '#c8c8c8', metalness: 0.05, roughness: 0.7 } as const;

export function createTileMaterial(appearance: Appearance | undefined): THREE.MeshStandardMaterial {
  if (appearance === undefined) {
    return new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: VERTEX_COLOUR_SURFACE.metalness,
      roughness: VERTEX_COLOUR_SURFACE.roughness,
      side: THREE.DoubleSide,
    });
  }
  const plan = surfacePlan(appearance, VERTEX_COLOUR_SURFACE, new Set());
  return new THREE.MeshPhysicalMaterial({
    color: plan.color,
    metalness: displayMetalness(plan.metalness),
    roughness: plan.roughness,
    emissive: plan.emissive,
    emissiveIntensity: plan.emissiveIntensity,
    transmission: plan.transmission,
    ior: plan.ior,
    clearcoat: plan.clearcoat,
    clearcoatRoughness: plan.clearcoatRoughness,
    side: THREE.DoubleSide,
  });
}

/** Applies / removes the selection highlight, restoring the appearance emission. */
export function setTileSelection(material: THREE.MeshStandardMaterial, appearance: Appearance | undefined, selected: boolean): void {
  if (selected) {
    material.emissive.set(SELECTION_EMISSIVE);
    material.emissiveIntensity = SELECTION_EMISSIVE_INTENSITY;
    return;
  }
  const plan = appearance === undefined ? undefined : surfacePlan(appearance, VERTEX_COLOUR_SURFACE, new Set());
  material.emissive.set(plan?.emissive ?? '#000000');
  material.emissiveIntensity = plan?.emissiveIntensity ?? 0;
}
