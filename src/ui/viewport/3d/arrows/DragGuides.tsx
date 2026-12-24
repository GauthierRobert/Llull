// What a running drag adds under the gizmo (pixels, inside <ScreenSized>): the angle sweep of a rotate, the travel line of a move.

import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { useDisposable } from '../../useDisposable';
import { SHAFT_GEOMETRY } from './geometry';
import { useGlyphMaterial } from './materials';
import { useHandlePalette } from './palette';
import { alignToDirection } from './orientation';
import { LAYOUT, axisVector, type AxisIndex } from './gizmoLayout';

const ORDER = 36;
const noRaycast = (): void => undefined;

function Line({
  direction,
  length,
  color,
  opacity,
}: {
  direction: Vec3;
  length: number;
  color: string;
  opacity: number;
}): React.ReactElement {
  const material = useGlyphMaterial(color, opacity);
  return (
    <mesh
      geometry={SHAFT_GEOMETRY}
      material={material}
      quaternion={alignToDirection(direction)}
      scale={[1, length, 1]}
      renderOrder={ORDER}
      raycast={noRaycast}
    />
  );
}

/** Filled sector from where the ring was grabbed to where it stands now. */
export function AngleSweep({ axis, grabbed, angle }: { axis: AxisIndex; grabbed: Vec3; angle: number }): React.ReactElement {
  const palette = useHandlePalette();
  const fill = useGlyphMaterial(palette.active, 0.24);
  const shown = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, angle));
  const radius = LAYOUT.ringRadius;
  const sector = useDisposable(() => new THREE.CircleGeometry(radius, 72, Math.min(0, shown), Math.abs(shown)), [radius, shown]);
  const normal = new THREE.Vector3(...axisVector(axis));
  const u = new THREE.Vector3(...grabbed);
  const basis = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, normal.clone().cross(u), normal));
  const end = u.clone().applyAxisAngle(normal, angle);
  return (
    <>
      <mesh geometry={sector} material={fill} quaternion={basis} renderOrder={ORDER} raycast={noRaycast} />
      <Line direction={grabbed} length={radius} color={palette.neutral} opacity={0.45} />
      <Line direction={[end.x, end.y, end.z]} length={radius} color={palette.active} opacity={1} />
    </>
  );
}

const GUIDE_PX = 3000;

/** A hairline along the dragged axis, both ways. */
export function AxisGuide({ axis }: { axis: AxisIndex }): React.ReactElement {
  const palette = useHandlePalette();
  const [x, y, z] = axisVector(axis);
  return (
    <>
      <Line direction={[x, y, z]} length={GUIDE_PX} color={palette.axes[axis]} opacity={0.4} />
      <Line direction={[0 - x, 0 - y, 0 - z]} length={GUIDE_PX} color={palette.axes[axis]} opacity={0.4} />
    </>
  );
}
