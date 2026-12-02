// Escape stack: the most recently activated layer (the innermost menu, flyout or session) handles Escape first and consumes it
// (preventDefault), so outer layers, armed tools and the global Escape (clear selection) stay out of it. One capture-phase window
// listener while any layer is active. Pass a memoized `onEscape`.

import { useEffect } from 'react';
import { isEditingKeyEvent } from './useKeyboardShortcuts';

interface EscapeLayer {
  readonly onEscape: () => void;
  /** Escape typed into a field or dialog is left to it. */
  readonly ignoreWhileEditing: boolean;
}

const layers: EscapeLayer[] = [];

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = layers.at(-1);
  if (top === undefined || (top.ignoreWhileEditing && isEditingKeyEvent(event))) return;
  event.preventDefault();
  top.onEscape();
}

/** A menu, flyout or session currently owns Escape (armed tools leave it to that layer). */
export function hasEscapeLayer(): boolean {
  return layers.length > 0;
}

export function useEscapeLayer(active: boolean, onEscape: () => void, options: { ignoreWhileEditing?: boolean } = {}): void {
  const ignoreWhileEditing = options.ignoreWhileEditing === true;
  useEffect(() => {
    if (!active) return undefined;
    const layer: EscapeLayer = { onEscape, ignoreWhileEditing };
    if (layers.length === 0) window.addEventListener('keydown', onKeyDown, true);
    layers.push(layer);
    return () => {
      const index = layers.indexOf(layer);
      if (index >= 0) layers.splice(index, 1);
      if (layers.length === 0) window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [active, onEscape, ignoreWhileEditing]);
}
