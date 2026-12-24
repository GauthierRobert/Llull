// The render geometry of a heavy mesh solid built in the geometry worker (`fullGeometryStream`): null until it arrives, then that geometry.
// Keyed on the mesh data, not the entity, so moving or recolouring the entity does not stream it again, and neither does hiding and showing
// the view. The caller's mesh owns the geometry it is given (SolidMeshShell disposes it when replaced or unmounted).

import { useEffect, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import type { MeshData } from '@core/model/types';
import { markShadowsDirty } from '../renderRigState';
import { fullGeometryStream } from './fullGeometryStream';

/** Meshes from this many triangles are streamed; smaller ones are built in the render (a few milliseconds). */
export const STREAMED_MESH_TRIANGLES = 20_000;
/** Long enough for the canvas to have rendered a just-arrived document or geometry. */
const SETTLE_MS = 50;

let pending = 0;
const waiters = new Set<() => void>();

/** Resolves once no streamed geometry is outstanding: a capture taken before that would show bounding boxes. */
export async function streamedGeometrySettled(): Promise<void> {
  const rendered = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  await rendered();
  while (pending > 0) {
    await new Promise<void>((resolve) => waiters.add(resolve));
    await rendered();
  }
}

/** `mesh` null = nothing to stream (the caller builds on this thread). */
export function useStreamedGeometry(mesh: MeshData | null): THREE.BufferGeometry | null {
  const [arrived, setArrived] = useState<{ readonly mesh: MeshData; readonly geometry: THREE.BufferGeometry } | null>(null);
  const answered = useRef<MeshData | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (mesh === null || answered.current === mesh) return undefined;
    let open = true;
    const close = (): void => {
      if (!open) return;
      open = false;
      pending -= 1;
      if (pending > 0) return;
      for (const resolve of waiters) resolve();
      waiters.clear();
    };
    pending += 1;
    const cancel = fullGeometryStream.request(mesh, (geometry) => {
      answered.current = mesh;
      setArrived({ mesh, geometry });
      markShadowsDirty();
      invalidate();
      close();
    });
    return () => {
      cancel();
      close();
    };
  }, [mesh, invalidate]);
  return arrived !== null && arrived.mesh === mesh ? arrived.geometry : null;
}
