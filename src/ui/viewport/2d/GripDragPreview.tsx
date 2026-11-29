// Preview of a vertex-grip drag: the outline with the moved / inserted vertex and the grip under the pointer, updated in place on every
// pointer move (no React state per move). The drag plane here also reports the release.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import type { PolylineEntity, SplineEntity, Vec2 } from '@core/model/types';
import { OVERLAY_ACCENT, SELECTION_COLOR } from '../viewportPalette';
import { closeLoop } from '../lineGeometry';
import { GroundPlane, toDocumentPoint } from './GroundPlane';
import { type GripDrag, dragPreviewPoints, toDocumentFrame, toLocalPoint } from './vertexGrips';

type GripShape = PolylineEntity | SplineEntity;

/** The grip and outline preview of the drag in progress; pointer moves update them in place (no React state per move). */
export function GripDragPreview({
  shape,
  drag,
  size,
  onRelease,
}: {
  shape: GripShape;
  drag: GripDrag;
  size: number;
  onRelease: (end: Vec2) => void;
}): React.ReactElement {
  const invalidate = useThree((s) => s.invalidate);
  const gripRef = useRef<THREE.Mesh | null>(null);
  const lineGeometry = useMemo(() => new THREE.BufferGeometry(), []);
  const lineMaterial = useMemo(() => new THREE.LineBasicMaterial({ color: OVERLAY_ACCENT, depthTest: false }), []);
  const line = useMemo(() => new THREE.Line(lineGeometry, lineMaterial), [lineGeometry, lineMaterial]);
  useEffect(
    () => () => {
      lineGeometry.dispose();
      lineMaterial.dispose();
    },
    [lineGeometry, lineMaterial],
  );

  // One attribute per gesture (the vertex count is fixed while dragging), rewritten in place on every move.
  const positions = useMemo(() => {
    const count = dragPreviewPoints(shape, drag, drag.start).length + (shape.closed ? 1 : 0);
    const attribute = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    attribute.setUsage(THREE.DynamicDrawUsage);
    lineGeometry.setAttribute('position', attribute);
    return attribute;
  }, [shape, drag, lineGeometry]);

  // Vertices relative to the drag start keep float32 exact at large coordinates; the line object carries the anchor.
  const place = useCallback(
    (at: Vec2): void => {
      const preview = dragPreviewPoints(shape, drag, toLocalPoint(shape, at));
      const ring = shape.closed ? closeLoop(preview) : preview;
      ring.forEach((p, i) => {
        const world = toDocumentFrame(shape, p);
        positions.setXYZ(i, world[0] - drag.start[0], world[1] - drag.start[1], 0.02);
      });
      positions.needsUpdate = true;
      lineGeometry.computeBoundingSphere();
      gripRef.current?.position.set(at[0], at[1], 0.015);
      invalidate();
    },
    [shape, drag, lineGeometry, positions, invalidate],
  );
  useEffect(() => place(drag.start), [place, drag.start]);

  return (
    <>
      <primitive object={line} position={[drag.start[0], drag.start[1], 0]} renderOrder={999} />
      <mesh ref={gripRef} scale={[size, size, 1]} renderOrder={1001}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial color={SELECTION_COLOR} depthTest={false} />
      </mesh>
      <GroundPlane
        z={0.02}
        onPointerMove={(e) => {
          place(toDocumentPoint(e.point));
        }}
        onPointerUp={(e) => onRelease(toDocumentPoint(e.point))}
      />
    </>
  );
}
