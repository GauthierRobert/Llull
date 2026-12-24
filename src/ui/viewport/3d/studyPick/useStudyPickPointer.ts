// Pointer input while a study asks for faces: hover names the face, a click (not an orbit drag) picks it. Capture-phase listeners on the
// canvas container, so the click never changes the selection; a drag is left to the camera.

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import type { Entity } from '@core/model/types';
import { useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { createFrameScheduler } from '../cage/frameScheduler';
import { createWorldRay } from '../worldRay';
import { studyFaceAt } from './studyFace';

/** Pointer travel above which a press was a camera drag, not a pick. */
const CLICK_SLOP_PX = 4;

function pickableParts(): Entity[] {
  const { entities } = useStore.getState().document;
  return useStudyPickStore.getState().partIds.flatMap((id) => {
    const entity = entities[id];
    return entity === undefined ? [] : [entity];
  });
}

export function useStudyPickPointer(active: boolean): void {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);

  useEffect(() => {
    const host = gl.domElement.parentElement;
    if (!active || host === null) return undefined;
    const rayAt = createWorldRay(gl, camera);
    let press: { x: number; y: number } | null = null;
    const hoverFrame = createFrameScheduler(
      (cb) => window.requestAnimationFrame(cb),
      (handle) => window.cancelAnimationFrame(handle),
    );

    const onPointerDown = (event: PointerEvent): void => {
      press = event.button === 0 && event.target === gl.domElement ? { x: event.clientX, y: event.clientY } : null;
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (event.buttons !== 0) return;
      const { clientX, clientY } = event;
      const onCanvas = event.target === gl.domElement;
      hoverFrame.schedule(() => {
        const face = onCanvas ? studyFaceAt(pickableParts(), rayAt(clientX, clientY)) : null;
        useStudyPickStore.getState().setHover(face === null ? null : { entityId: face.entityId, region: face.region });
      });
    };
    const onClick = (event: MouseEvent): void => {
      if (event.target !== gl.domElement) return;
      event.stopPropagation();
      const from = press;
      press = null;
      if (from === null || Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLOP_PX) return;
      const face = studyFaceAt(pickableParts(), rayAt(event.clientX, event.clientY));
      if (face !== null) useStudyPickStore.getState().toggleFace(face);
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    host.addEventListener('click', onClick, true);
    window.addEventListener('pointermove', onPointerMove);
    const cursor = gl.domElement.style.cursor;
    gl.domElement.style.cursor = 'crosshair';
    return () => {
      host.removeEventListener('pointerdown', onPointerDown, true);
      host.removeEventListener('click', onClick, true);
      window.removeEventListener('pointermove', onPointerMove);
      gl.domElement.style.cursor = cursor;
      hoverFrame.cancel();
      useStudyPickStore.getState().setHover(null);
    };
  }, [active, gl, camera]);
}
