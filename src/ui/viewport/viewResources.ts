// GPU resources of a kept-alive view (ViewportStack): hiding a view runs its effects' cleanups (React `Activity`), which would free every
// geometry, material and texture it owns and upload them all again on the reveal (~0.2 s on a plant). An owner frees its resource through
// `releaseOrPark` instead: when the cleanup comes from hiding the view, the resource is parked, taken back by the same owner on the reveal
// (`reclaim`), and anything left parked then (replaced or removed while hidden) is freed, as is everything when the view goes away.

import { createContext } from 'react';
import { useStore } from '@ui/store';
import { useToolStore, type ViewMode } from '@ui/store/toolStore';
import { useSheetViewStore } from '@ui/viewport/sheet/sheetViewStore';

/** The kept-alive view a component draws in (ViewActivity provides it); null outside one: resources are freed at once. */
export const ViewContext = createContext<ViewMode | null>(null);

const parked = new Map<ViewMode, Map<object, () => void>>();

/** True while a drawing sheet covers the viewport. */
export function useSheetCovers(): boolean {
  const openSheetId = useSheetViewStore((s) => s.openSheetId);
  return useStore((s) => openSheetId !== null && s.document.drawings?.sheets[openSheetId] !== undefined);
}

/** The view on screen now (null under a sheet): read at cleanup time, when React has not yet re-rendered. */
function shownView(): ViewMode | null {
  const id = useSheetViewStore.getState().openSheetId;
  if (id !== null && useStore.getState().document.drawings?.sheets[id] !== undefined) return null;
  return useToolStore.getState().viewMode;
}

/** For an effect cleanup: `release()` now, unless `view` is hidden (the cleanup comes from hiding it): then on the reveal or with the view. */
export function releaseOrPark(view: ViewMode | null, resource: object, release: () => void): void {
  if (view === null || shownView() === view) {
    release();
    return;
  }
  let byResource = parked.get(view);
  if (byResource === undefined) parked.set(view, (byResource = new Map()));
  byResource.set(resource, release);
}

/** For an effect setup: `resource` is in use again (the view was shown again), so it is not freed with the leftovers. */
export function reclaim(view: ViewMode | null, resource: object): void {
  if (view !== null) parked.get(view)?.delete(resource);
}

/** Frees what `view` parked and nobody reclaimed. */
export function releaseParked(view: ViewMode): void {
  const byResource = parked.get(view);
  if (byResource === undefined) return;
  parked.delete(view);
  for (const release of byResource.values()) release();
}
