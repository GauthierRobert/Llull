# EN6 — vertex editing and multi-pick modify (as built)

## Audit (before)
- No vertex or grip editing existed: no command edited `points`, and the 2D viewport had no grips (only select / box-select / modify pick tools).
- Model: `polyline` = straight segments (`points`, `closed`; no bulge / arc segments). `spline` = Catmull-Rom through its `points` (fit points,
  `closed`); there is no degree, knot vector or separate control polygon.
- `offset_2d`, `trim`, `extend` took one `id`; the modify tools picked one target.

## Commands
- `edit_vertices { id, ops[] }` (modify2d, toolset 2d): ops `move {index, to}`, `insert {afterIndex, point}`, `delete {index}`, applied in order
  on the evolving list. One batch command (not three) so one UI gesture / CLI call is one feature step; a single edit is a one-element `ops`.
  Atomic: any invalid op (index out of range, non-finite point, delete below 2 vertices open / 3 closed, > MAX_PROFILE_POINTS) refuses the whole call
  with the op number named. The entity keeps its id, `closed`, position and style. Coordinates are entity-local. `data`: counts per op kind.
- `offset_2d`, `trim`, `extend` accept `ids` next to `id` (merged, de-duplicated). Targets apply sequentially, each on the document the previous
  produced, in one step. Partial success: refused targets are skipped and named in `summary` and `data.results[{id, applied, summary}]`;
  the call is a no-op only when every target is refused (or none was given). A single target keeps its original summary. `offset_2d` applies the
  same signed distance to each source (one new entity each).

## UI (2D viewport)
- `VertexGrips2D`: grips on the sole selected polyline / spline when no tool is armed. Drag a square grip = move vertex; drag or click a round
  midpoint grip = insert a vertex (click lands on the chord midpoint); double-click a vertex grip = delete. Live preview while dragging, Esc abandons,
  camera pan is disabled during the drag. Every gesture dispatches `edit_vertices`.
- Modify tools: Shift-click adds targets (offset / trim / extend), a plain click or Enter ends the list; the dispatch carries `id` for one target,
  `ids` for several. Esc clears the picks first.

## Not built
- Context-menu "Insert / Delete vertex" (the viewport menu has no pointer-location context; grips cover both).
- Bulge / arc segments (not in the model), spline degree / knots (not in the model), snapping while dragging a grip.
