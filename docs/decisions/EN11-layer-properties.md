# EN11 — layer colour / linetype / lineweight, layer filters, per-view overrides

Status: built. Backlog item EN11 (Lane 1 + 2).

## Audit (before the change)

- `Layer` held `name`, `visible`, `locked` and an optional UI tint `color`; `update_layer` edited those. Entities carry their own required `color` (the
  layer tint is not a ByLayer colour: the viewport draws `entity.color`). That is unchanged: colour stays as it was.
- No linetype or lineweight existed on layers or entities. `LINE_PATTERNS` (`model/drawing.ts`) holds the two ISO patterns of technical views
  (hidden, centre); SVG sheets use fixed CSS classes for weights. `export_svg` writes one stroke width for the whole file (X3).
- DXF (X3): `export_dxf` wrote the layer colour / hidden / locked and entity colours; LTYPE held only `ByBlock`, `ByLayer`, `Continuous`; no group 6 / 370.
  `import_dxf` read layer colour / hidden / locked.
- Sheets: `DrawingSheet.views` (`DrawingView`) exist (`create_sheet`, `create_drawing_view`, `export_sheet_svg`); there is no DXF paper space export.
  Views project 3D solids (`technicalView`, one drawing per solid); 2D drafting entities are not part of sheet views.
- 2D viewport: every drafting renderer goes through `ShapeLine` (1 px GL line); plain `line` entities are batched in one draw call.
- Layers panel: list with eye / lock / swatch / rename / delete; the eye is a local viewport filter.

## Model (additive, all optional; absent = ByLayer / default)

`model/layerStyle.ts` holds the vocabulary and the pure helpers.

| Field                                  | Meaning                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `Layer.linetype`                       | `continuous` (default), `dashed`, `hidden`, `center`, `phantom`, `dot`, `dashdot`                            |
| `Layer.lineweight`                     | ISO mm: 0.13 0.18 0.25 0.35 0.5 0.7 1 1.4 2; absent = default (0.25)                                         |
| `Layer.linetypeScale`                  | pattern multiplier 0.001..1000 (absent = 1)                                                                  |
| `Layer.plot`                           | false = off drawing sheets and written with plotting flag 290 = 0 (the model still shows it)                 |
| `BaseEntity.linetype` / `lineweight`   | own override; absent = ByLayer                                                                               |
| `CadDocument.layerFilters`             | `Record<id, LayerFilter>`: `property` (namePattern glob, color, visible, locked) or `group` (layerIds)      |
| `DrawingView.layerOverrides`           | per layer id: `visible` (false only), `color`, `linetype`, `lineweight`                                      |

Linetype patterns are `[dash, gap, …]` in **millimetres** at scale 1 (ISO `acadiso.lin`: dashed 12.7 / 6.35, hidden 6.35 / 3.175, center 31.75 / 6.35 / 6.35 / 6.35, phantom, dot 0 / 6.35, dashdot; dash 0 = dot), converted once with `MM_PER_UNIT[doc.units]` for the viewport and the DXF, times the layer's
`linetypeScale`. `resolveLineStyle(entity, layer)` is the one ByLayer resolver (entity own > layer > continuous at the default weight).
Layer colour is not changed by EN11: the existing `Layer.color` and `entity.color` stay as they were.

## Commands

- `update_layer` (extended, no duplicate): + `linetype`, `lineweight` (mm or `"default"`), `linetypeScale`, `plot`.
- `set_entity_style { entityIds, linetype?, lineweight? }` (`"bylayer"` drops an override). Refused on a locked layer like any edit.
- `create_layer_filter` / `delete_layer_filter`. Filters are presentation: they narrow the Layers panel list and never touch a layer. `delete_layer` prunes the
  layer from group filters and view overrides. `clear_document` keeps filters with the layers (`keepLayers`) and drops them otherwise.
- `set_viewport_layer_override { sheetId, viewId, layerId, visible?, color?, linetype?, lineweight?, clear? }`.

## Sheets (per-view overrides)

`viewSolids` leaves out solids on layers that are hidden, `plot: false`, or hidden in that view. Colour / linetype / lineweight are applied per solid:
`technicalView` returns one drawing per entity, and `export_sheet_svg` adds an inline `style` (`stroke`, `stroke-width` mm, `stroke-dasharray`, round caps for
dots) to that entity's primitives. Precedence: view override > entity own > layer; a field set nowhere keeps the sheet's ISO class look (so existing sheets
are byte-identical). On paper the pattern lengths are the ISO millimetres times the layer scale, with no unit conversion. Only the thick `visible` / `cut` primitives take the dash pattern and width (hidden, centre and thin ISO lines keep theirs); the colour applies to all. A detail view derives its parent's geometry under its OWN overrides (the parent's do not leak in).

## DXF

- Export: LTYPE entries for every linetype used (`DASHED`, `HIDDEN`, `CENTER`, `PHANTOM`, `DOT`, `DASHDOT`; signed element lengths in drawing units, so mm / 1000 for a metre document), layer
  table 6 / 370 (`-3` = default) and 290 (only when `plot` is false), entity group 6 / 370 only for own overrides, group 48 = the layer's scale on entities whose
  effective linetype is not continuous (DXF has no layer-level scale).
- Import: layer and entity linetype names map by family (`DASHED2`, `HIDDENX2`, `CENTER2`… → ours; `ACAD_ISO02/03` dashed, `04/08` center, `05/09` phantom, `07` dot, `10` dashdot; unknown names stay ByLayer), group 370 snaps to the nearest ISO
  weight, an entity repeating its layer's linetype / weight is ByLayer, the first group 48 on a layer created by the import becomes its `linetypeScale`.
- Not carried: region entities rebuilt from loops (unhatched region outlines) and 3DFACE meshes lose entity-level style; the layer style survives.

## 2D viewport

`ShapeLine` takes `styledBy` (the entity): the dash pattern is cut on the CPU (`geometry/dashPattern.ts`, phase carried along a polyline, dots as short
dashes, solid beyond 50 000 dashes) and a lineweight above ~1.5 px becomes a fat line (`LineSegments2`). Styled `line` entities stay batched: one buffer per resolved (pattern, width) group, one drawing-wide budget of 400 000 dashes (lines past it draw solid), so a 10 000-line dashed layer is a handful of objects. Width is `mm × 96/25.4` px, capped at 12 px,
independent of zoom (like a drafting program's LWT display). A "Show lineweight" checkbox in the Layers
panel (`useViewportStore.showLineweight`, render-only, default on) turns the widths off; dashes stay. Solid-view technical drawings, dimensions, text and hatch
lines keep their fixed ISO look. Non-`line` kinds drawn through `ShapeLine` (polyline, rectangle, circle, arc, ellipse, spline, region outline) are capped per entity at 50 000 dashes (solid beyond) with no drawing-wide budget.

## Layers panel

Per row: linetype and lineweight selects (→ `update_layer`). A filter bar: pick a filter (local state), add a name-pattern filter, delete the selected one.

## Load validation

`persistence/layerStyleValidation.ts` rejects: layer / entity `linetype` or `lineweight` outside the vocabulary, `linetypeScale` outside range, non-boolean `plot`,
non-`#rrggbb` layer colour, malformed filters (key / id mismatch, unknown kind, non-string or unknown layer ids in a group, over-long pattern, non-boolean flags,
reserved keys), and per-view overrides naming an unknown layer or holding bad values. Filter ids join the step-scoped id counter.

## Not done

- Entity ByLayer colour (entities keep their own required colour).
- Sheet views draw 3D solids only; there is no 2D-entity paper space, so overrides do not reach 2D drafting and `export_svg` keeps its single stroke width (X3).
