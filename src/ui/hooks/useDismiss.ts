// While `open`, calls `close` on Escape (consumed: the selection stays) or on a pointer-down outside `ref` (popovers, trays, menus).

import { type RefObject, useEffect } from 'react';
import { useEscapeLayer } from './useEscapeLayer';

export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  useEscapeLayer(open, close);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent): void => {
      if (!(e.target instanceof Node) || ref.current?.contains(e.target) !== true) close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [ref, open, close]);
}
