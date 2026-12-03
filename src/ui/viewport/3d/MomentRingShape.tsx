// Moment / torque glyph about +Y of its parent group: a three-quarter ring with an arrow head at its end, rimmed like ArrowShape.
// Shared by the dynamics and analysis glyph overlays.

import React from 'react';
import type * as THREE from 'three';
import { useRimMaterial } from './ArrowShape';

const SWEEP = Math.PI * 1.5;

export function MomentRingShape({
  material,
  ring,
  tube,
  head,
  renderOrder,
}: {
  material: THREE.Material;
  /** Ring radius. */
  ring: number;
  tube: number;
  /** Length of the arrow head. */
  head: number;
  renderOrder: number;
}): React.ReactElement {
  const rim = useRimMaterial(material);
  const edge = tube * 0.6;
  const headPosition: [number, number, number] = [ring * Math.cos(SWEEP), ring * Math.sin(SWEEP), 0];
  return (
    // the torus lies in its XY plane: tilt it into the XZ plane so the ring turns about +Y (the moment axis)
    <group rotation={[Math.PI / 2, 0, 0]}>
      <mesh material={rim} renderOrder={renderOrder - 1}>
        <torusGeometry args={[ring, tube + edge, 8, 48, SWEEP]} />
      </mesh>
      <mesh material={rim} position={headPosition} rotation={[0, 0, SWEEP]} renderOrder={renderOrder - 1}>
        <coneGeometry args={[tube * 3.2 + edge * 1.6, head + edge * 3, 16]} />
      </mesh>
      <mesh material={material} renderOrder={renderOrder}>
        <torusGeometry args={[ring, tube, 8, 48, SWEEP]} />
      </mesh>
      <mesh material={material} position={headPosition} rotation={[0, 0, SWEEP]} renderOrder={renderOrder}>
        <coneGeometry args={[tube * 3.2, head, 16]} />
      </mesh>
      <mesh material={material} renderOrder={renderOrder}>
        <sphereGeometry args={[tube * 1.8, 12, 8]} />
      </mesh>
    </group>
  );
}
