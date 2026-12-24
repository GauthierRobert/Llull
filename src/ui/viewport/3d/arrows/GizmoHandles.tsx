// The drawn gizmo, in pixels around its centre (inside <ScreenSized>): move arrows, plane squares and the free-move centre; rotate arcs;
// scale stalks with rounded knobs. Hovered / dragged handles take the highlight colour and weight, the others fade while dragging.

import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import type { GizmoMode } from '@ui/store';
import { useDisposable } from '../../useDisposable';
import { Arrow, Dot } from './Arrow';
import { DOT_GEOMETRY, SHAFT_GEOMETRY } from './geometry';
import { useGlyphMaterial, HALO_OPACITY } from './materials';
import { useHandlePalette } from './palette';
import { alignToDirection } from './orientation';
import { axisVector, LAYOUT, type Facing, type HandleId, type HandleShape, sameHandle, handleShapes } from './gizmoLayout';

const ORDER = 40;
const noRaycast = (): void => undefined;

interface Look {
  color: string;
  opacity: number;
  /** Weight multiplier: 1, or heavier when hovered / dragged. */
  weight: number;
}

function ArcHandle({ points, look }: { points: readonly Vec3[]; look: Look }): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(look.color, look.opacity);
  const halo = useGlyphMaterial(palette.halo, look.opacity * HALO_OPACITY);
  const curve = useDisposable(() => {
    const path = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    const radius = LAYOUT.radius * 1.15 * look.weight;
    const arc = new THREE.TubeGeometry(path, 40, radius, 10);
    const rim = new THREE.TubeGeometry(path, 40, radius + 1.4, 10);
    return { arc, rim, radius, dispose: () => [arc, rim].forEach((g) => g.dispose()) };
  }, [points, look.weight]);
  const ends = [points[0], points[points.length - 1]];
  return (
    <>
      <mesh geometry={curve.rim} material={halo} renderOrder={ORDER - 1} raycast={noRaycast} />
      <mesh geometry={curve.arc} material={fill} renderOrder={ORDER} raycast={noRaycast} />
      {ends.map((end, index) => (
        <group key={index} position={end ? [end[0], end[1], end[2]] : [0, 0, 0]}>
          <Dot radius={curve.radius * 1.55} color={look.color} opacity={look.opacity} renderOrder={ORDER} />
        </group>
      ))}
    </>
  );
}

/** Flat square in the handle's plane: tinted fill with a solid border. */
function PlaneHandle({ points, look }: { points: readonly Vec3[]; look: Look }): React.ReactElement {
  const border = useGlyphMaterial(look.color, look.opacity);
  const fill = useGlyphMaterial(look.color, look.opacity * (look.weight > 1 ? 0.75 : 0.3));
  const face = useDisposable(() => {
    const geometry = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    return geometry;
  }, [points]);
  return (
    <>
      <mesh geometry={face} material={fill} renderOrder={ORDER - 2} raycast={noRaycast} />
      {points.map((from, index) => {
        const to = points[(index + 1) % points.length] ?? from;
        const side = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
        return (
          <mesh
            key={index}
            geometry={SHAFT_GEOMETRY}
            material={border}
            position={[from[0], from[1], from[2]]}
            quaternion={alignToDirection([side.x, side.y, side.z])}
            scale={[0.9, side.length(), 0.9]}
            renderOrder={ORDER - 1}
            raycast={noRaycast}
          />
        );
      })}
    </>
  );
}

function ScaleStalk({ shape, look }: { shape: HandleShape; look: Look }): React.ReactElement {
  const axis = axisVector(shape.id.axis);
  const end = shape.points[1] ?? [0, 0, 0];
  return (
    <>
      <group quaternion={alignToDirection(axis)}>
        <Arrow
          length={LAYOUT.scaleTo}
          head={0}
          headRadius={0}
          radius={LAYOUT.radius * look.weight}
          rim={1.4}
          from={LAYOUT.axisFrom}
          color={look.color}
          opacity={look.opacity}
          renderOrder={ORDER}
        />
      </group>
      <group position={[end[0], end[1], end[2]]}>
        <Dot radius={LAYOUT.knob * look.weight} color={look.color} opacity={look.opacity} renderOrder={ORDER + 1} />
      </group>
    </>
  );
}

function CenterHandle({ look }: { look: Look }): React.ReactElement {
  const palette = useHandlePalette();
  const inner = useGlyphMaterial(palette.halo, look.opacity);
  return (
    <>
      <Dot radius={LAYOUT.centerRadius * look.weight} color={look.color} opacity={look.opacity} renderOrder={ORDER + 2} />
      <mesh
        geometry={DOT_GEOMETRY}
        material={inner}
        scale={LAYOUT.centerRadius * look.weight * 0.5}
        renderOrder={ORDER + 3}
        raycast={noRaycast}
      />
    </>
  );
}

function Handle({ shape, look }: { shape: HandleShape; look: Look }): React.ReactElement {
  switch (shape.id.kind) {
    case 'arc':
      return <ArcHandle points={shape.points} look={look} />;
    case 'plane':
      return <PlaneHandle points={shape.points} look={look} />;
    case 'scale':
      return <ScaleStalk shape={shape} look={look} />;
    case 'center':
      return <CenterHandle look={look} />;
    case 'axis':
      return (
        <group quaternion={alignToDirection(axisVector(shape.id.axis))}>
          <Arrow
            length={LAYOUT.axisTo}
            head={LAYOUT.head * look.weight}
            headRadius={LAYOUT.headRadius * look.weight}
            radius={LAYOUT.radius * look.weight}
            rim={1.5}
            from={LAYOUT.axisFrom}
            color={look.color}
            opacity={look.opacity}
            renderOrder={ORDER}
          />
        </group>
      );
  }
}

interface GizmoHandlesProps {
  mode: GizmoMode;
  facing: Facing;
  hovered: HandleId | null;
  active: HandleId | null;
}

export function GizmoHandles({ mode, facing, hovered, active }: GizmoHandlesProps): React.ReactElement {
  const palette = useHandlePalette();
  const lookOf = (id: HandleId): Look => {
    const lit = sameHandle(id, active ?? hovered);
    const base = id.kind === 'center' ? palette.neutral : palette.axes[id.axis];
    return { color: lit ? palette.active : base, opacity: active === null || lit ? 1 : 0.18, weight: lit ? 1.3 : 1 };
  };
  return (
    <>
      {handleShapes(mode, facing).map((shape) => (
        <Handle key={`${shape.id.kind}-${shape.id.axis}`} shape={shape} look={lookOf(shape.id)} />
      ))}
      {mode === 'rotate' && <Dot radius={3} color={palette.neutral} renderOrder={ORDER} />}
    </>
  );
}
