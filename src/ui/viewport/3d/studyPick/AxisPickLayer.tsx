// In-Canvas layer of a motion set-up: the face under the pointer while its axis is asked for, and the chosen axis as a line through the
// model until the joint exists.

import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { axisOfFace } from '@core/geometry/faceAxis';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { Vec3 } from '@core/model/types';
import { distance3 } from '@lib/vec3';
import { studySolids } from '@ui/studies/partStudy';
import { useStore } from '@ui/store';
import { useAxisPickStore, type MotionAxis } from '@ui/store/axisPickStore';
import { useDisposable } from '../../useDisposable';
import { pickableTriangles } from '../faceEdit/faceTriangles';
import { FacePaint, positionsOf } from './FacePaint';
import { useFacePickPointer, type FacePickTarget } from './useFacePickPointer';

const COLOR = '#ff9100';

const PICK_TARGET: FacePickTarget = {
  parts: () => {
    const { document } = useStore.getState();
    return studySolids(document).flatMap((id) => document.entities[id] ?? []);
  },
  onHover: (face) => useAxisPickStore.getState().setHover(face === null ? null : { entityId: face.entityId, region: face.region }),
  onPick: ({ entityId, region }) => {
    const entity = useStore.getState().document.entities[entityId];
    if (entity === undefined) return;
    const { triangles } = pickableTriangles(entity);
    useAxisPickStore.getState().pick(
      axisOfFace(
        region.flatMap((index) => {
          const triangle = triangles[index];
          return triangle === undefined ? [] : [triangle];
        }),
      ),
    );
  },
};

/** Drawn relative to its own middle: float32 positions stay exact far from the origin. */
function AxisLine({ axis, length }: { axis: MotionAxis; length: number }): React.ReactElement {
  const line = useDisposable(() => {
    const [x, y, z] = axis.direction;
    const half = length / 2;
    const geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-x * half, -y * half, -z * half),
      new THREE.Vector3(x * half, y * half, z * half),
    ]);
    const material = new THREE.LineBasicMaterial({ color: COLOR, depthTest: false, transparent: true });
    const object = new THREE.Line(geometry, material);
    object.renderOrder = 19;
    object.raycast = () => undefined;
    return {
      object,
      dispose: () => {
        geometry.dispose();
        material.dispose();
      },
    };
  }, [axis, length]);
  return <primitive object={line.object} position={[...axis.point]} />;
}

export function AxisPickLayer(): React.ReactElement | null {
  const picking = useAxisPickStore((s) => s.picking);
  const hover = useAxisPickStore((s) => s.hover);
  const axis = useAxisPickStore((s) => s.axis);
  const entities = useStore((s) => s.document.entities);
  const invalidate = useThree((s) => s.invalidate);
  useFacePickPointer(picking, PICK_TARGET);
  useEffect(() => invalidate(), [picking, hover, axis, invalidate]);
  const hovered = useMemo(() => (hover === null ? [] : positionsOf(entities, [hover])), [entities, hover]);
  const length = useMemo(() => {
    if (axis === null) return 0;
    const { document } = useStore.getState();
    const corners = studySolids({ ...document, entities }).flatMap((id): Vec3[] => {
      const entity = entities[id];
      if (entity === undefined) return [];
      const { min, max } = entityBoundsInDoc(document, entity);
      return [min, max];
    });
    return 1.5 * Math.max(1, ...corners.map((corner) => distance3(corner, axis.point)));
  }, [axis, entities]);
  if (!picking && axis === null) return null;
  return (
    <group name="axis-pick" userData={{ noEdges: true }}>
      <FacePaint positions={hovered} color={COLOR} opacity={0.4} />
      {axis !== null && <AxisLine axis={axis} length={length} />}
    </group>
  );
}
