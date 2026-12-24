// The entities a gizmo drag is previewing. They leave their instanced batches meanwhile, so each has an object of its own to move.

import { create } from 'zustand';
import type { EntityId } from '@core/model/types';

export const useDragPreviewStore = create<{ ids: ReadonlySet<EntityId> }>(() => ({ ids: new Set<EntityId>() }));

export function setDraggedEntities(ids: readonly EntityId[]): void {
  if (ids.length === 0 && useDragPreviewStore.getState().ids.size === 0) return;
  useDragPreviewStore.setState({ ids: new Set(ids) });
}
