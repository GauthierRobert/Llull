// Ends the loading screen of a large document (documentLoadingStore) once a viewport has drawn it: its effect runs after the commit that
// built the scene for the new entities (r3f renders the canvas in its own root, so only a component inside the canvas knows), and the
// screen goes away on the frame after. Mounted in both viewports; the sheet viewer, which has no canvas, ends it itself.

import { useEffect } from 'react';
import { useStore } from '@ui/store';
import { useDocumentLoadingStore } from '@ui/store/documentLoadingStore';

export function DocumentLoadSettled(): null {
  const entities = useStore((s) => s.document.entities);
  const hydrated = useDocumentLoadingStore((s) => s.load?.hydrated === true);
  useEffect(() => {
    if (!hydrated) return undefined;
    const frame = requestAnimationFrame(() => useDocumentLoadingStore.getState().finish());
    return () => cancelAnimationFrame(frame);
  }, [entities, hydrated]);
  return null;
}
