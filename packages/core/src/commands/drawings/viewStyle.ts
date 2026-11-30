/** Sheet line style of a view's primitives: the view's layer overrides over the entity's own style over its layer's (EN11). */

import type { CadDocument, Entity } from '../../model/types';
import { dashArray } from '../../model/drawing';
import { LINETYPE_PATTERNS, type LinetypeName, type Lineweight } from '../../model/layerStyle';
import type { DrawingView } from '../../model/sheet';

/** Inline SVG declarations: `colour` for every primitive, `stroke` (width, dashes) only for the thick visible / cut ones. */
interface SheetStyle {
  readonly colour: string | null;
  readonly stroke: string | null;
}

/** The style of `entity` in `view`, or null when nothing is set anywhere (the sheet's ISO classes apply). */
export function sheetStyleCss(doc: CadDocument, view: DrawingView, entity: Entity): SheetStyle | null {
  const layer = Object.hasOwn(doc.layers, entity.layerId) ? doc.layers[entity.layerId] : undefined;
  const override =
    view.layerOverrides !== undefined && Object.hasOwn(view.layerOverrides, entity.layerId)
      ? view.layerOverrides[entity.layerId]
      : undefined;
  const linetype: LinetypeName | undefined = override?.linetype ?? entity.linetype ?? layer?.linetype;
  const lineweight: Lineweight | undefined = override?.lineweight ?? entity.lineweight ?? layer?.lineweight;
  const pattern = linetype === undefined ? [] : LINETYPE_PATTERNS[linetype];
  const stroke = [
    ...(lineweight === undefined ? [] : [`stroke-width:${lineweight}`]),
    // Pattern lengths are paper millimetres on a sheet (a plotted linetype, ISO values), times the layer's scale.
    ...(pattern.length === 0 ? [] : [`stroke-dasharray:${dashArray(pattern, layer?.linetypeScale ?? 1)}`]),
    ...(pattern.includes(0) ? ['stroke-linecap:round'] : []),
  ];
  const colour = override?.color === undefined ? null : `stroke:${override.color}`;
  return colour === null && stroke.length === 0 ? null : { colour, stroke: stroke.length === 0 ? null : stroke.join(';') };
}

/** `part` (one SVG element) with the declarations as an inline `style`, which wins over the sheet's classes. */
export const withInlineStyle = (part: string, css: string): string => part.replace(/^<([a-z]+)/, `<$1 style="${css}"`);
