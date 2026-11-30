# EN5 — Associative dimensions

## Audit (before this change)

- `dimension` entity (`DimensionEntity`): kinds `linear | aligned | radial | diameter | angular` (no ordinate); `entityIds` names the measured
  entities (line / point for linear, aligned, angular; circle / arc / ellipse for radial, diameter). No coordinates are copied: the value,
  extension lines and arrows are re-derived on read from the referenced entities by `geometry/dimensionAnnotation.dimensionDrawing`
  (2D view, `render_view`, `export_dxf` / `export_svg`, `export_building_dxf`, scene). So whole-entity association already existed; moving,
  scaling or editing a referenced line / circle moved the dimension.
- Missing: references to PARTS of geometry (a polyline vertex, a rectangle corner or edge, an arc end, a circle centre), any signal for a
  broken reference (the drawing was silently `null`; draft export skipped it as `DIMENSION_DANGLING`), `<>` in the label, a way to repair.
- Styles (`create_/update_/delete_/apply_dimension_style`, `set_active_dimension_style`, `list_dimension_styles`): text height, arrows,
  extension gap / overshoot, length + angular precision, decimal separator, prefix, suffix, colour. Tolerance text is per dimension.
  Exports write a dimension as LINEs + TEXT (X3: no DXF `DIMENSION` / `DIMSTYLE`; that is X3b).

## Decision

1. Model (additive, optional): `DimensionEntity.refs` (`{ entityId, feature, index? }` per `entityIds` element; features `self | start | end |
vertex | center | edge`) and `anchors` (the world geometry each ref resolved to when it was last written: point, segment, circle).
2. Evaluation on read, nothing written back (L8): `geometry/dimensionRefs.resolveDimensionTargets` turns each ref into a stand-in point /
   line / circle from the CURRENT entity and hands those to the unchanged `dimensionDrawing`. A ref that fails (entity deleted, index out of
   range, kind changed) falls back to its stored anchor, so the dimension keeps its last points; `dimensionHealth` reports `live | broken | free`
   with reasons. Move, rotate, scale and vertex moves need no dimension update: they change the entity the resolver reads. Refs name vertices and edges by
   INDEX, so the commands that renumber them remap the refs of the dimensions on that entity in the same pure result
   (`commands/draw2d/dimensionRemap.ts`, one shared helper): `edit_vertices` insert / delete and `fillet_2d` / `chamfer_2d` shift later vertices
   and edges; a removed vertex or edge gets an out-of-range index, so the dimension falls back to its anchors, is `broken`, and the command summary
   names it. `start` / `end` are positional (first / last vertex) and follow the ends. `delete_entities` names the dimensions it broke.
3. Commands: `add_dimension` gets `refs` (instead of `entityIds`); `associate_dimension { id, refs }` re-links or refreshes the anchors;
   `dissociate_dimension { id }` freezes the dimension to its anchors (`entityIds: []`, never broken); `check_dimensions { ids? }` (read-only)
   reports the status per dimension and the repair options.
4. Text: a `<>` inside `label` is replaced by the formatted value (style precision, separator, Ø, prefix / suffix); tolerance is not added when
   a label is set. Units / tolerance format stay in the style, nothing duplicated.
5. Persistence: `refs` must match `entityIds` one to one with a known feature and integer index; `anchors` hold 1 to 3 finite shapes; a
   dimension without `entityIds` needs anchors (`persistence/dimensionRefValidation`, cases in `tests/unit/loadHostileDocument.test.ts`).
6. Consumers read the evaluated points: 2D view (`DimensionRenderer2D`, label pick box), `render_view`, `export_dxf` / `export_svg`,
   `export_building_dxf`. A broken dimension with anchors still exports and renders; the draft export refusal `DIMENSION_DANGLING` now only
   applies to a dimension without anchors (all legacy ones).

## Limits and follow-ups

- Anchors are the state at the last `add_dimension` / `associate_dimension`, not at the moment of deletion (writing them back would make every
  delete / edit command touch dimensions). Run `associate_dimension` after moving geometry if the fallback points matter.
- Legacy dimensions (no `refs`) have no anchors: when a reference is deleted they behave as before (not drawn) but `check_dimensions` flags them.
- `describe_scene` dimensions carry `associative` (`broken` / `free`) and the evaluated value; `check_model` reports `dangling_dimension_ref` /
  `broken_dimension_ref` (a warning when anchors exist); draft exports warn `DIMENSION_BROKEN_ANCHORED`.
- Dimension bounds (fit / pick) use the resolved targets, then the anchors. Anchors are world-space; only a free dimension (`entityIds: []`) draws them through its position / rotation. Moving or rotating a live or broken dimension changes its position but nothing visible (it follows its references); `move_entities` / `rotate_entity` say so in the summary.
- Any other command that renumbers polyline vertices must call `remapDimensionRefs`.
- Ordinate dimensions, DXF `DIMENSION` / `DIMSTYLE` (X3b), and snapping a dimension to the nearest vertex in the UI tool are not part of EN5.
