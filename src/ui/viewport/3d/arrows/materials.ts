// The one material of every arrow and handle: flat, unlit, drawn over the model.

import * as THREE from 'three';
import { useDisposable } from '../../useDisposable';

export function useGlyphMaterial(color: string, opacity = 1): THREE.MeshBasicMaterial {
  return useDisposable(
    () =>
      new THREE.MeshBasicMaterial({
        color,
        opacity,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      }),
    [color, opacity],
  );
}

/** Opacity of the contrast rim relative to its glyph. */
export const HALO_OPACITY = 0.9;
