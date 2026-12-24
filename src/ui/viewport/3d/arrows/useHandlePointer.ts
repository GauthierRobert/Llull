// Pointer input of canvas handles. Listeners sit on the window in the capture phase, so a press on a handle is taken before the camera
// controls, the pickers and react-three-fiber see it (handles are drawn over the model, so they win over it); any other press passes.
// The click that ends a handle press is swallowed, so it never changes the selection.

import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { capturePointer, releasePointer } from '../pointerCapture';

export interface HandlePointer {
  /** Canvas pixels. True when a handle is under the pointer; the callee highlights it. */
  hover(x: number, y: number): boolean;
  /** Canvas pixels. True when a drag started (the press is consumed). */
  press(x: number, y: number): boolean;
  drag(x: number, y: number, shift: boolean): void;
  release(cancelled: boolean): void;
}

export function useHandlePointer(handlers: HandlePointer): { abort(): void } {
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const latest = useRef(handlers);
  latest.current = handlers;
  const abortRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const canvas = gl.domElement;
    let held: { id: number } | null = null;
    let hovering = false;
    const at = (event: MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [event.clientX - rect.left, event.clientY - rect.top];
    };
    const consume = (event: Event): void => {
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    const swallowClick = (): void => {
      window.addEventListener('click', consume, { capture: true, once: true });
      // No click follows a cancelled or long drag in every browser: do not eat the next real one.
      window.setTimeout(() => window.removeEventListener('click', consume, { capture: true }), 0);
    };
    const end = (cancelled: boolean): void => {
      if (held === null) return;
      releasePointer(canvas, held.id);
      held = null;
      canvas.style.cursor = '';
      latest.current.release(cancelled);
      invalidate();
    };

    const onDown = (event: PointerEvent): void => {
      if (event.target !== canvas || event.button !== 0 || held !== null) return;
      if (!latest.current.press(...at(event))) return;
      held = { id: event.pointerId };
      capturePointer(canvas, event.pointerId);
      canvas.style.cursor = 'grabbing';
      consume(event);
      invalidate();
    };
    const onMove = (event: PointerEvent): void => {
      if (held !== null) {
        consume(event);
        latest.current.drag(...at(event), event.shiftKey);
        invalidate();
        return;
      }
      const over = event.target === canvas && event.buttons === 0 && latest.current.hover(...at(event));
      if (over !== hovering) {
        hovering = over;
        canvas.style.cursor = over ? 'grab' : '';
        invalidate();
      }
    };
    const onUp = (event: PointerEvent): void => {
      if (held === null || event.pointerId !== held.id) return;
      consume(event);
      swallowClick();
      end(false);
    };
    const onCancel = (): void => end(true);

    abortRef.current = () => {
      if (held !== null) swallowClick();
      end(true);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      end(true);
      canvas.style.cursor = '';
    };
  }, [gl, invalidate]);

  return useRef({ abort: (): void => abortRef.current() }).current;
}
