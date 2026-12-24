// The transform gizmo (move / rotate / scale) at `position` in its parent's frame, world axes, constant size on screen. It owns hover,
// the drag and the live readout; the caller applies the delta to its preview and dispatches at the end. Escape cancels a drag.

import { useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { type GizmoMode, useStore } from '@ui/store';
import { useEscapeLayer } from '@ui/hooks/useEscapeLayer';
import { ScreenAnchor } from '../../screenAnchor/ScreenAnchor';
import { pixelSizeAt } from './cameraPixels';
import { AngleSweep, AxisGuide } from './DragGuides';
import { startDrag, type DragSession } from './dragSession';
import { type Facing, type HandleId, facingKey, facingOf, handleShapes, sameHandle } from './gizmoLayout';
import { GizmoHandles } from './GizmoHandles';
import { type GizmoDelta, NO_DELTA, pickHandle, readoutText } from './gizmoMath';
import { toScreen, viewDirection } from './projection';
import { ScreenSized } from './ScreenSized';
import { useHandlePointer } from './useHandlePointer';

export interface GizmoProps {
  mode: GizmoMode;
  position: Vec3;
  onStart(): void;
  /** Returns the delta to read out when the caller adjusted it (snapping). */
  onChange(delta: GizmoDelta, handle: HandleId, shift: boolean): GizmoDelta | undefined | void;
  onEnd(cancelled: boolean): void;
}

const world = new THREE.Vector3();
const point = new THREE.Vector3();

interface Drag {
  readonly session: DragSession;
  delta: GizmoDelta;
}

export function Gizmo({ mode, position, onStart, onChange, onEnd }: GizmoProps): React.ReactElement {
  const anchor = useRef<THREE.Group>(null);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const units = useStore((s) => s.document.units);
  const dragRef = useRef<Drag | null>(null);
  const [hovered, setHovered] = useState<HandleId | null>(null);
  const [drag, setDrag] = useState<{ handle: HandleId; grabbed: Vec3; delta: GizmoDelta; shown: GizmoDelta; origin: Vec3 } | null>(null);
  const [facing, setFacing] = useState<Facing>(() => facingOf([-1, 1, -1]));
  const facingRef = useRef(facing);
  facingRef.current = facing;

  const centre = (): THREE.Vector3 => anchor.current?.getWorldPosition(world) ?? world.set(...position);

  // The quadrant facing the camera and the end-on handles; frozen while dragging so a handle never jumps from under the pointer.
  useFrame(() => {
    if (dragRef.current !== null) return;
    const next = facingOf(viewDirection(centre(), camera));
    if (facingKey(next) !== facingKey(facingRef.current)) {
      facingRef.current = next;
      setFacing(next);
    }
  });

  const pickAt = (x: number, y: number): { handle: HandleId; center: THREE.Vector3; pixel: number } | null => {
    const center = centre().clone();
    camera.updateMatrixWorld();
    const pixel = pixelSizeAt(camera, center, size.height);
    const view = facingOf(viewDirection(center, camera));
    const projected = handleShapes(mode, view).map((shape) => ({
      id: shape.id,
      type: shape.type,
      points: shape.points.map((p) =>
        toScreen(
          point
            .set(...p)
            .multiplyScalar(pixel)
            .add(center),
          camera,
          size,
        ),
      ),
    }));
    const handle = pickHandle(projected, [x, y]);
    return handle === null ? null : { handle, center, pixel };
  };

  const pointer = useHandlePointer({
    hover: (x, y) => {
      const handle = pickAt(x, y)?.handle ?? null;
      setHovered((previous) => (sameHandle(previous, handle) ? previous : handle));
      return handle !== null;
    },
    press: (x, y) => {
      const hit = pickAt(x, y);
      if (hit === null) return false;
      const { center, pixel, handle } = hit;
      const session = startDrag(handle, x, y, mode, { camera, size, center: [center.x, center.y, center.z], pixel });
      if (session === null) return false;
      dragRef.current = { session, delta: NO_DELTA };
      setDrag({ handle, grabbed: session.grabbed, delta: NO_DELTA, shown: NO_DELTA, origin: position });
      onStart();
      return true;
    },
    drag: (x, y, shift) => {
      const held = dragRef.current;
      if (held === null) return;
      held.delta = held.session.move(x, y, shift);
      const shown = onChange(held.delta, held.session.handle, shift) ?? held.delta;
      setDrag((previous) => (previous === null ? previous : { ...previous, delta: held.delta, shown }));
    },
    release: (cancelled) => {
      if (dragRef.current === null) return;
      dragRef.current = null;
      setDrag(null);
      onEnd(cancelled);
    },
  });
  useEscapeLayer(drag !== null, pointer.abort);

  const origin = drag?.origin ?? position;
  const moved: Vec3 =
    drag === null ? position : ([0, 1, 2].map((i) => (origin[i] ?? 0) + (drag.delta.translate[i] ?? 0)) as [number, number, number]);

  return (
    <>
      <group ref={anchor} position={[moved[0], moved[1], moved[2]]} />
      <ScreenSized position={moved} name="transform-gizmo">
        <GizmoHandles mode={mode} facing={facing} hovered={hovered} active={drag?.handle ?? null} />
        {drag !== null && drag.handle.kind === 'arc' && (
          <AngleSweep axis={drag.handle.axis} grabbed={drag.grabbed} angle={drag.delta.angle} />
        )}
      </ScreenSized>
      {drag !== null && drag.handle.kind === 'axis' && (
        <ScreenSized position={origin}>
          <AxisGuide axis={drag.handle.axis} />
        </ScreenSized>
      )}
      {drag !== null && (
        <ScreenAnchor id="gizmo-readout" position={moved} zIndex={40} className="gizmo-readout-anchor">
          <output className="gizmo-readout">{readoutText(drag.handle, drag.shown, units)}</output>
        </ScreenAnchor>
      )}
    </>
  );
}
