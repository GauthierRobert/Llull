/** Per-view layer overrides (EN11): what one drawing-sheet view shows of a layer, without touching the layer. */

import { LINETYPE_NAMES, LINEWEIGHTS_MM, type ViewLayerOverride, isLineweightMm } from '../../model/layerStyle';
import { isHexColor } from '../../lib/isHexColor';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed, noop } from '../noop';
import { findView, isRejection, requireSheet, withSheet, withView } from './sheetOps';

/**
 * @affects sets / clears fields of `layerOverrides[layerId]` on 1 drawing view; affected = [viewId]
 * @invariant the document layer and the other views are unchanged; an override left empty is removed; 'bylayer' / clear drop a field
 * @failure unknown sheet / view / layer, nothing to set, non-#rrggbb color, lineweight outside LINEWEIGHTS_MM -> no-op, affected:[]
 */
export const setViewportLayerOverride = defineCommand({
  name: 'set_viewport_layer_override',
  annotations: { idempotent: true },
  description:
    "Override how ONE layer looks in ONE drawing-sheet view (create_sheet / create_drawing_view): visible (false hides the layer's solids in that " +
    'view only), color (#rrggbb line colour), linetype and lineweight (mm). Other views and the layer itself keep their values. Pass "bylayer" for ' +
    'color / linetype / lineweight to drop that override, or clear:true to drop the whole override. export_sheet_svg draws the overrides.',
  params: z.object({
    sheetId: z.string().describe('Id of the sheet.'),
    viewId: z.string().describe('Id of the view on that sheet.'),
    layerId: z.string().describe('Id of an existing document layer.'),
    visible: z
      .boolean()
      .describe('false hides the layer in this view only; true drops an earlier hide (the layer then follows its own visible flag).')
      .optional(),
    color: z.string().describe('Line colour #rrggbb, or "bylayer" to drop it.').optional(),
    linetype: z
      .enum([...LINETYPE_NAMES, 'bylayer'])
      .describe('Linetype name, or "bylayer" to drop it.')
      .optional(),
    lineweight: z
      .union([z.literal('bylayer'), z.number()])
      .describe(`Line width in mm, one of ${LINEWEIGHTS_MM.join(', ')}; or "bylayer" to drop it.`)
      .optional(),
    clear: z.boolean().describe('true removes every override of this layer in this view (other fields are ignored).').optional(),
  }),
  run: (doc, { sheetId, viewId, layerId, visible, color, linetype, lineweight, clear }): CommandResult => {
    const sheet = requireSheet(doc, 'set_viewport_layer_override', sheetId);
    if (isRejection(sheet)) return sheet;
    const view = findView(sheet, viewId);
    if (!view) return noop(doc, `set_viewport_layer_override rejected: no view '${viewId}' on sheet ${sheetId}.`);
    if (!Object.hasOwn(doc.layers, layerId)) return noop(doc, `set_viewport_layer_override rejected: no layer '${layerId}'.`);
    const given = [visible, color, linetype, lineweight].some((value) => value !== undefined);
    if (clear !== true && !given) return noop(doc, 'set_viewport_layer_override: give visible, color, linetype, lineweight or clear.');
    if (color !== undefined && color !== 'bylayer' && !isHexColor(color))
      return noop(doc, `set_viewport_layer_override: color must be #rrggbb or "bylayer" (got "${color}").`);
    if (typeof lineweight === 'number' && !isLineweightMm(lineweight))
      return noop(
        doc,
        `set_viewport_layer_override: lineweight must be one of ${LINEWEIGHTS_MM.join(', ')} mm or "bylayer" (got ${lineweight}).`,
      );
    const others = Object.fromEntries(Object.entries(view.layerOverrides ?? {}).filter(([id]) => id !== layerId));
    const previous: ViewLayerOverride =
      view.layerOverrides !== undefined && Object.hasOwn(view.layerOverrides, layerId) ? (view.layerOverrides[layerId] ?? {}) : {};
    const next: ViewLayerOverride =
      clear === true
        ? {}
        : {
            ...(visible === undefined
              ? previous.visible === undefined
                ? {}
                : { visible: previous.visible }
              : visible
                ? {}
                : { visible: false }),
            ...pick(previous, 'color', color === 'bylayer' ? null : color),
            ...pick(previous, 'linetype', linetype === 'bylayer' ? null : linetype),
            ...pick(previous, 'lineweight', lineweight === 'bylayer' ? null : isLineweightMm(lineweight) ? lineweight : undefined),
          };
    const { layerOverrides: _old, ...bare } = view;
    const overrides = Object.keys(next).length === 0 ? others : { ...others, [layerId]: next };
    const updated = Object.keys(overrides).length === 0 ? bare : { ...bare, layerOverrides: overrides };
    const text = Object.keys(next).length === 0 ? 'no override left' : JSON.stringify(next);
    return changed(withSheet(doc, withView(sheet, updated)), `View ${viewId} on sheet ${sheetId}: layer ${layerId} override = ${text}.`, [
      viewId,
    ]);
  },
});

/** One field of the new override: `given` replaces it, null drops it, undefined keeps `previous`. */
function pick<K extends 'color' | 'linetype' | 'lineweight'>(
  previous: ViewLayerOverride,
  key: K,
  given: ViewLayerOverride[K] | null | undefined,
): Partial<ViewLayerOverride> {
  const value = given === undefined ? previous[key] : given;
  return value === null || value === undefined ? {} : { [key]: value };
}
