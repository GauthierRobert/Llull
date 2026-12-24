// The document's world bounds (null for an empty one), computed once per content change and shared by the clipping planes and the depth
// passes. The entities bag is the identity (order alone misses in-place edits).

import { useMemo } from 'react';
import type { CadDocument } from '@core/model/types';
import type { Bounds } from '@core/geometry/bounds';
import { useStore } from '@ui/store';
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
