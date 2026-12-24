// Moment / torque glyph about +Y of its parent: a three-quarter ring ending in the arrow system's head, right-hand rule.

import * as THREE from 'three';
import { useDisposable } from '../../useDisposable';
import { useGlyphMaterial, HALO_OPACITY } from './materials';
import { useHandlePalette } from './palette';
import { DOT_GEOMETRY, HEAD_GEOMETRY } from './geometry';

const SWEEP = Math.PI * 1.5;
const noRaycast = (): void => undefined;

interface MomentRingProps {
  /** Ring radius, in the parent's units (pixels inside <ScreenSized>). */
  ring: number;
  color: string;
  opacity?: number;
  renderOrder: number;
}

export function MomentRing({ ring, color, opacity = 1, renderOrder }: MomentRingProps): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(color, opacity);
  const halo = useGlyphMaterial(palette.halo, opacity * HALO_OPACITY);
  const tube = 1.6;
  const rim = 1.4;
  const arc = useDisposable(() => new THREE.TorusGeometry(ring, tube, 10, 64, SWEEP), [ring]);
  const arcRim = useDisposable(() => new THREE.TorusGeometry(ring, tube + rim, 10, 64, SWEEP), [ring]);
  const end: [number, number, number] = [ring * Math.cos(SWEEP), ring * Math.sin(SWEEP), 0];
  const head = Math.min(14, ring * 0.7);
  const layers = [
    { key: 'rim', geometry: arcRim, material: halo, grow: rim, order: renderOrder - 1 },
    { key: 'fill', geometry: arc, material: fill, grow: 0, order: renderOrder },
  ];
  return (
    // The torus lies in its XY plane; tilted into XZ it turns about +Y.
    <group rotation={[-Math.PI / 2, 0, 0]}>
      {layers.map(({ key, geometry, material, grow, order }) => (
        <group key={key}>
          <mesh geometry={geometry} material={material} renderOrder={order} raycast={noRaycast} />
          <group position={end} rotation={[0, 0, SWEEP]}>
            <mesh
              geometry={HEAD_GEOMETRY}
              material={material}
              position={[0, -grow, 0]}
              scale={[head * 0.4 + grow * 1.3, head + grow * 2.8, head * 0.4 + grow * 1.3]}
              renderOrder={order}
              raycast={noRaycast}
            />
          </group>
          <mesh geometry={DOT_GEOMETRY} material={material} scale={2.8 + grow} renderOrder={order} raycast={noRaycast} />
        </group>
      ))}
    </group>
  );
}
