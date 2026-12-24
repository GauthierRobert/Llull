// What bounds the 3D scene. The document's world bounds (null for an empty one), computed once per content change and shared by the clipping planes and the depth
// passes. The entities bag is the identity (order alone misses in-place edits).

import { useMemo } from 'react';
import type { CadDocument } from '@core/model/types';
import { type Bounds, mergeBounds } from '@core/geometry/bounds';
import { useStore } from '@ui/store';
import { useScanViewStore } from '@ui/store/scanViewStore';
import { mergedEntityBounds } from './fitBounds';

const known = new WeakMap<CadDocument['entities'], Bounds | null>();

function boundsOf(document: CadDocument): Bounds | null {
  let bounds = known.get(document.entities);
  if (bounds === undefined) known.set(document.entities, (bounds = mergedEntityBounds(document, document.order)));
  return bounds;
}

export function useSceneBounds(): Bounds | null {
  const entities = useStore((s) => s.document.entities);
  const order = useStore((s) => s.document.order);
  return useMemo(
    () => boundsOf(useStore.getState().document),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the store read is of these two
    [entities, order],
  );
}

/**
 * The model plus the point clouds drawn with it (their extent comes from the stream, the document has none): what the clipping planes must
 * not cut. A cloud reaches far beyond the building it was scanned for, up to the eye. @invariant same object while nothing changed
 */
export function useDrawnBounds(): Bounds | null {
  const model = useSceneBounds();
  const streams = useScanViewStore((s) => s.streams);
  return useMemo(
    () =>
      Object.values(streams).reduce<Bounds | null>(
        (box, { bounds }) => (bounds === null ? box : box === null ? bounds : mergeBounds(box, bounds)),
        model,
      ),
    [model, streams],
  );
}
