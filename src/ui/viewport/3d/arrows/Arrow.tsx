// The arrow of the whole app: slender rounded shaft, clean cone head, a soft rim in the background colour. It runs from the origin of its
// parent along +Y and its tip lands exactly at y = length. Lengths are in the parent's units: pixels inside <ScreenSized>.

import type * as THREE from 'three';
import { useGlyphMaterial, HALO_OPACITY } from './materials';
import { useHandlePalette } from './palette';
import { DOT_GEOMETRY, HEAD_GEOMETRY, SHAFT_GEOMETRY } from './geometry';

export interface ArrowDimensions {
  readonly length: number;
  /** Head length. */
  readonly head: number;
  readonly headRadius: number;
  /** Shaft radius. */
  readonly radius: number;
  /** Rim width; 0 draws none. */
  readonly rim: number;
}

/** Standard proportions (pixels) of an annotation arrow of `length`. */
export function arrowDimensions(length: number, weight = 1): ArrowDimensions {
  const head = Math.min(14 * weight, length * 0.45);
  return { length, head, headRadius: head * 0.4, radius: 1.6 * weight, rim: 1.4 };
}

interface ArrowProps extends ArrowDimensions {
  color: string;
  opacity?: number;
  renderOrder: number;
  /** Where the shaft starts (handles leave a gap at the centre). */
  from?: number;
}

const noRaycast = (): void => undefined;

function Part({
  geometry,
  material,
  y,
  scale,
  order,
}: {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  y: number;
  scale: [number, number, number];
  order: number;
}): React.ReactElement {
  return <mesh geometry={geometry} material={material} position={[0, y, 0]} scale={scale} renderOrder={order} raycast={noRaycast} />;
}

export function Arrow({
  length,
  head,
  headRadius,
  radius,
  rim,
  color,
  opacity = 1,
  renderOrder,
  from = 0,
}: ArrowProps): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(color, opacity);
  const halo = useGlyphMaterial(palette.halo, opacity * HALO_OPACITY);
  const base = Math.max(length - head, from);
  const shaft = base - from;
  const layers = [
    { key: 'rim', material: halo, grow: rim, order: renderOrder - 1 },
    { key: 'fill', material: fill, grow: 0, order: renderOrder },
  ];
  return (
    <>
      {layers
        .filter((layer) => layer.key === 'fill' || rim > 0)
        .map(({ key, material, grow, order }) => (
          <group key={key}>
            {shaft > 0 && (
              <Part geometry={SHAFT_GEOMETRY} material={material} y={from} scale={[radius + grow, shaft, radius + grow]} order={order} />
            )}
            <Part
              geometry={DOT_GEOMETRY}
              material={material}
              y={from}
              scale={[radius + grow, radius + grow, radius + grow]}
              order={order}
            />
            <Part
              geometry={HEAD_GEOMETRY}
              material={material}
              y={base - grow}
              scale={[headRadius + grow * 1.3, length - base + grow * 2.8, headRadius + grow * 1.3]}
              order={order}
            />
          </group>
        ))}
    </>
  );
}

/** A rimmed dot (pins, anchors, grips). */
export function Dot({
  radius,
  color,
  opacity = 1,
  renderOrder,
  rim = 1.4,
}: {
  radius: number;
  color: string;
  opacity?: number;
  renderOrder: number;
  rim?: number;
}): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(color, opacity);
  const halo = useGlyphMaterial(palette.halo, opacity * HALO_OPACITY);
  return (
    <>
      <mesh geometry={DOT_GEOMETRY} material={halo} scale={radius + rim} renderOrder={renderOrder - 1} raycast={noRaycast} />
      <mesh geometry={DOT_GEOMETRY} material={fill} scale={radius} renderOrder={renderOrder} raycast={noRaycast} />
    </>
  );
}
