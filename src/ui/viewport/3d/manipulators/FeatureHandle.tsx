// In-Canvas grip of a feature session: a hairline from the anchor to the value point and the app's two-way drag grip there, constant
// size on screen. Pointer rays go to the pure `createHandleDrag`; OrbitControls is parked while a drag runs. Release reports a change once.

import { useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '@ui/store';
import { pixelSizeAt } from '../arrows/cameraPixels';
import { DragGrip, GRIP_PX } from '../arrows/DragGrip';
import { distanceToSegment, GRAB_PX } from '../arrows/gizmoMath';
import { useOrientation } from '../arrows/orientation';
import { rayThrough, toScreen } from '../arrows/projection';
import { ScreenSized } from '../arrows/ScreenSized';
import { useHandlePointer } from '../arrows/useHandlePointer';
import { toRenderPosition } from '../floatingOrigin';
import { type HandleFrame } from '@ui/viewModel/manipulators/featurePlan';
import { type HandleDrag, createHandleDrag } from './handleDrag';
import type { Vec3 } from '@ui/viewModel/manipulators/manipulatorMath';

interface FeatureHandleProps {
  frame: HandleFrame;
  value: number;
  step: number;
  minimum: number;
  color: string;
  onValue: (value: number) => void;
  /** Pointer released after the value changed. */
  onRelease: () => void;
}

export function FeatureHandle({ frame, value, step, minimum, color, onValue, onRelease }: FeatureHandleProps): React.ReactElement {
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const renderOrigin = useStore((s) => s.renderOrigin);
  const dragRef = useRef<HandleDrag | null>(null);

  const { origin, axis } = frame;
  const sign = value < 0 ? -1 : 1;
  const direction: Vec3 = [axis[0] * sign, axis[1] * sign, axis[2] * sign];
  const quaternion = useOrientation(direction);
  const grip: Vec3 = [origin[0] + axis[0] * value, origin[1] + axis[1] * value, origin[2] + axis[2] * value];

  /** Canvas pixels within reach of the drawn grip (its back head to its tip). */
  const overGrip = (x: number, y: number): boolean => {
    const at = new THREE.Vector3(...toRenderPosition(grip, renderOrigin));
    camera.updateMatrixWorld();
    const pixel = pixelSizeAt(camera, at, size.height);
    const step3 = new THREE.Vector3(...direction).multiplyScalar(pixel);
    const back = at.clone().addScaledVector(step3, -19);
    const tip = at.clone().addScaledVector(step3, GRIP_PX);
    return distanceToSegment([x, y], toScreen(back, camera, size), toScreen(tip, camera, size)) <= GRAB_PX;
  };

  useHandlePointer({
    hover: overGrip,
    press: (x, y) => {
      if (!overGrip(x, y)) return false;
      const drag = createHandleDrag({ origin: toRenderPosition(origin, renderOrigin), axis, step, minimum });
      if (!drag.begin(rayThrough(x, y, camera, size), value)) return false;
      dragRef.current = drag;
      if (controls !== null) controls.enabled = false;
      return true;
    },
    drag: (x, y, fine) => {
      const next = dragRef.current?.move(rayThrough(x, y, camera, size), fine);
      if (next !== null && next !== undefined) onValue(next);
    },
    release: (cancelled) => {
      const drag = dragRef.current;
      if (drag === null) return;
      dragRef.current = null;
      if (controls !== null) controls.enabled = true;
      if (drag.end() && !cancelled) onRelease();
    },
  });

  return (
    <group name="feature-handle">
      {value !== 0 && <Line points={[origin, grip]} color={color} lineWidth={2.5} depthTest={false} transparent renderOrder={22} />}
      <ScreenSized position={grip} quaternion={quaternion}>
        <DragGrip color={color} renderOrder={24} />
      </ScreenSized>
    </group>
  );
}
