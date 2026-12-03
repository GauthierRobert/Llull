// Arrow along +Y of its parent group: slim shaft + cone head, `length` total, tip at y = length. A dark rim (a slightly larger shell drawn
// first) keeps it legible over any model or result colour. Shared by the aero, dynamics and analysis glyph overlays.

import React from 'react';
import * as THREE from 'three';
import { useDisposable } from '../useDisposable';

/** Colour of the rim drawn behind every glyph (overlay glyphs ignore depth, so the rim is what separates them from the model). */
const RIM_COLOR = '#0b1220';
const RIM_OPACITY = 0.7;
const HEAD_RADIUS = 3.2;

/** The rim material of a glyph material: same fade, dark. */
export function useRimMaterial(material: THREE.Material): THREE.MeshBasicMaterial {
  const opacity = material.opacity * RIM_OPACITY;
  return useDisposable(
    () => new THREE.MeshBasicMaterial({ color: RIM_COLOR, transparent: true, opacity, depthTest: false, toneMapped: false }),
    [opacity],
  );
}

export function ArrowShape({
  material,
  length,
  head,
  radius,
  renderOrder,
}: {
  material: THREE.Material;
  length: number;
  head: number;
  radius: number;
  renderOrder: number;
}): React.ReactElement {
  const rim = useRimMaterial(material);
  const shaft = Math.max(length - head, 0);
  const edge = radius * 0.6;
  return (
    <>
      <mesh material={rim} position={[0, shaft / 2, 0]} renderOrder={renderOrder - 1}>
        <cylinderGeometry args={[radius + edge, radius + edge, shaft + edge, 10]} />
      </mesh>
      <mesh material={rim} position={[0, length - head / 2 + edge * 0.5, 0]} renderOrder={renderOrder - 1}>
        <coneGeometry args={[radius * HEAD_RADIUS + edge * 1.6, head + edge * 3, 20]} />
      </mesh>
      <mesh material={material} position={[0, shaft / 2, 0]} renderOrder={renderOrder}>
        <cylinderGeometry args={[radius, radius, shaft, 10]} />
      </mesh>
      <mesh material={material} position={[0, length - head / 2, 0]} renderOrder={renderOrder}>
        <coneGeometry args={[radius * HEAD_RADIUS, head, 20]} />
      </mesh>
    </>
  );
}
