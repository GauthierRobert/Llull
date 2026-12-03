// The render geometry of a solid built in the geometry worker (`fullGeometryStream`): null until it arrives, then that geometry. Keyed on
// the solid's shape object (a mesh's data), not the entity, so moving or recolouring the entity does not stream it again. The caller's
// mesh owns the geometry it is given (SolidMeshShell disposes it when replaced or unmounted).

import { useEffect, useState } from 'react';
import type * as THREE from 'three';
import type { Entity } from '@core/model/types';
import { fullGeometryStream } from './fullGeometryStream';
import type { StreamedLod } from './fullGeometryProtocol';

/** `solid` null = nothing to stream (the caller builds on this thread); `shape` = the object whose identity keys the request. */
export function useStreamedGeometry(solid: Entity | null, shape: object | null, lod: StreamedLod): THREE.BufferGeometry | null {
  const [arrived, setArrived] = useState<{ readonly shape: object; readonly geometry: THREE.BufferGeometry } | null>(null);
  useEffect(() => {
    if (solid === null || shape === null) return;
    return fullGeometryStream.request(solid, (geometry) => setArrived({ shape, geometry }), lod);
    // Keyed on the shape: a new entity object with the same mesh (a move) keeps the streamed geometry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, lod]);
  return arrived !== null && arrived.shape === shape ? arrived.geometry : null;
}
