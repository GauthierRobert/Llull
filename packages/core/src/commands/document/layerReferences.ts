/** Removes a deleted layer from the stored references to it: group filters and per-view layer overrides. */

import type { CadDocument } from '../../model/types';
import type { LayerFilter } from '../../model/layerStyle';
import type { DrawingSheet, DrawingView } from '../../model/sheet';

const withoutKey = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

function pruneFilter(filter: LayerFilter, layerId: string): LayerFilter {
  return filter.kind === 'group' ? { ...filter, layerIds: filter.layerIds.filter((id) => id !== layerId) } : filter;
}

function pruneView(view: DrawingView, layerId: string): DrawingView {
  if (view.layerOverrides === undefined || !Object.hasOwn(view.layerOverrides, layerId)) return view;
  const rest = withoutKey(view.layerOverrides, layerId);
  const { layerOverrides: _gone, ...bare } = view;
  return Object.keys(rest).length === 0 ? bare : { ...bare, layerOverrides: rest };
}

/** @pure `doc` with `layerId` gone from every group filter and view override (unchanged slices keep their identity). */
export function pruneLayerReferences(doc: CadDocument, layerId: string): CadDocument {
  const filters = doc.layerFilters;
  const drawings = doc.drawings;
  const sheets = drawings === undefined ? undefined : Object.values(drawings.sheets);
  return {
    ...doc,
    ...(filters === undefined
      ? {}
      : { layerFilters: Object.fromEntries(Object.entries(filters).map(([id, filter]) => [id, pruneFilter(filter, layerId)])) }),
    ...(drawings === undefined || sheets === undefined
      ? {}
      : {
          drawings: {
            ...drawings,
            sheets: Object.fromEntries(
              sheets.map((sheet): [string, DrawingSheet] => [
                sheet.id,
                { ...sheet, views: sheet.views.map((view) => pruneView(view, layerId)) },
              ]),
            ),
          },
        }),
  };
}
