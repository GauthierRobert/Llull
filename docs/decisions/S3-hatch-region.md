# S3 — `region` entity and `hatch_region`

Status: built. Backlog item S3 (2D drafting): hatch a bounded area, measure it, extrude it.

## Decision

A new 2D entity kind `region` (L7: a planar `Entity` in the one bag, local `Vec2` on the entity plane, `position` / `rotation` place it)
and one command `hatch_region` that creates it from existing drawn shapes.

### Data model (`RegionEntity`, `model/types.ts`)

| field     | meaning                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------- |
| `loops`   | `Vec2[][]`, each >= 3 points, implicitly closed; `loops[0]` is the outer boundary               |
| `curves?` | one closed exact `CurveSegment<Vec2>` chain per loop (same order); `loops` is its tessellation  |
| `hatch?`  | `{ pattern: 'solid' \| 'lines' \| 'cross', angle (rad), spacing (> 0) }`; absent = outline only |

- **Fill rule is even-odd.** A loop inside the outer one is a hole, a loop inside a hole is an island, and so on. Net area = outer − holes +
  islands. One region has one outermost loop; a selection with several disjoint outermost loops makes one region per outermost loop.
- **Curves stay exact, like `ExtrusionEntity.curves`.** There is no bulge convention in the 2D model (`polyline` is straight edges), so
  arcs / ellipses / splines are kept as `CurveSegment` chains and `loops` is the display tessellation. Area, perimeter and snapping read
  the exact chain (a Ø20 hole is exactly 100π), render / DXF / hatch read the polygon. A command rewriting one rewrites both
  (`scale_entity` does).
- **Pattern.** The repo has one plain hatch engine, `@lib/hatch` (`hatchSegments`, ANSI31 = 45° lines, capped at 300 lines across the region). The
  region reuses it (`cappedHatch`, extracted from `ansi31Hatch`): `lines` at `angle` (45° default = ANSI31), `cross` = lines at `angle` and
  `angle + 90°`, `solid` = filled. Named ANSI patterns were added later (see S3b below). Colour = the entity `color`.
- **Even-odd clipping** of the pattern is `hatchSegments` itself (crossings paired), so lines never cross holes.

### `hatch_region`

Exactly one of:

- `ids` — closed shapes (circle, rectangle, ellipse, closed polyline, closed spline); all open pieces (line, arc, open polyline / spline)
  together must join end to end into one more loop (reuses `sketchLoop`). All shapes on one work plane (same rotation, no offset along the
  normal); the region sits at the first listed shape.
- `point` (+ optional `plane` = sketch plane id, default the world XY plane at z = 0) — pick-point hatch (AutoCAD BHATCH): the smallest
  closed shape on that plane around the point is the boundary, the closed shapes directly inside it are its holes. This works over **closed
  shapes**, not over a network of loose lines: there is no planar-graph face finder in `@lib` (`polygonBoolean` is a union of convex pieces),
  and a robust one (T-junctions, overlapping collinear lines, tolerance) is its own task. A shape crossing the chosen boundary is refused
  (`REGION_LOOPS_CROSS`) instead of guessed.

Refusals are coded (`codedRejection`, with remediation): `REGION_EMPTY_SELECTION`, `REGION_ENTITY_NOT_FOUND`, `REGION_UNSUPPORTED_KIND`,
`REGION_OPEN_BOUNDARY`, `REGION_PLANE_MISMATCH`, `REGION_DEGENERATE_LOOP`, `REGION_SELF_INTERSECTING`, `REGION_LOOPS_CROSS`,
`REGION_LOOPS_TOUCH`, `REGION_POINT_NOT_ENCLOSED`, `REGION_POINT_ON_BOUNDARY`, `REGION_TOO_LARGE` (> 256 loops / 4000 tessellated points / 256 shapes around a
pick), `REGION_BAD_PARAM`.

**Contact rule.** The selected loops must neither cross nor touch (`geometry/region.ts`, `loopContact` / `selfContact`, a new helper: `lib/polygon`'s
strict `segmentsIntersect` is unchanged for its other callers). Two edges closer than a tolerance are a contact: a T-touch, a shared vertex, a collinear
overlap, a coincident outline, a tangent circle. The tolerance is 1e-6 for straight loops and 0.2 % of the bounding-box diagonal for a loop tessellated from
exact curves (the 32-sample sagitta), so a circle tangent between two tessellation vertices is still caught, and a curved loop closer than that to
another is refused as touching. A loop touches itself when a vertex lies on another edge or two edges fold back (a spike). Shapes in one call that merely
share an edge are refused too: hatch them in two calls. The pick point is refused when it lies within the same tolerance of any outline
(`REGION_POINT_ON_BOUNDARY`). Nesting probes the midpoint of an inner loop edge, never a vertex; `ids` are de-duplicated; a pick only tessellates shapes whose box
overlaps the pick (then the chosen boundary), so its cost follows the neighbourhood, not the document.

**Hatch lines** skip any offset that lies along a boundary edge (region hatches only; `@lib/hatch` default output, used by the DXF ANSI31 fills, is unchanged).

### Other layers

- **Measure.** `measure_area` returns the net area (exact), `measure_perimeter` the total boundary (outer + holes); `check_model` flags a
  region with no net area.
- **2D → 3D.** `extrude_profile id=<region>`: no holes / islands → plain exact `extrusion` (any kernel or none). Holes / islands → one
  kernel recipe (outer prisms united, hole prisms subtracted, the same method as font text) and a mesh solid with its exact B-rep;
  without a kernel: `REGION_NEEDS_KERNEL`. `ExtrusionEntity` has one polygon, so holes cannot live in it.
- **Transforms / copy.** move, rotate, mirror, array, duplicate act on `position` / `rotation` and are kind-agnostic; `scale_entity` scales
  loops, curves and the hatch spacing.
- **Export.** DXF (R12 has no HATCH entity): loop outlines as closed polylines, pattern lines (or SOLID triangles) on `<layer>-PATT`, the same
  convention as drawing fills. render_view SVG: stroked loops + hatch lines, solid = filled triangles. Sheets and technical views project
  3D solids only (`create_sheet` refuses 2D ids): regions are not sheet content. Code export (CadQuery, build123d, OpenSCAD, FreeCAD)
  emits solids; 2D drafting, `region` included, adds none (an extruded region is exported as the extrusion / mesh it produced).
- **Persistence.** `KIND_PROBLEMS.region` validates loops (count, points, caps), curves (parallel closed chains), hatch (pattern, finite angle,
  spacing > 0), that each exact chain is the loop's source (bounds match), and for regions up to 1000 points the same contact rule (larger ones are only size-bounded: the check is quadratic).
- **UI.** `RegionRenderer` (both views, via `Shape2DRenderer`), snapping (exact joints + straight-edge midpoints + every edge as a segment),
  box select, outline / interior picking (even-odd), property rows, and a one-click **Hatch** draw tool dispatching `hatch_region point`.

## Follow-up S3b (as built)

- **`edit_hatch { id, pattern?, scale?, angle?, origin? }`** edits the hatch of an existing region in place (id, loops, curves unchanged). `scale`
  multiplies the current spacing; `pattern: none` removes the hatch; `origin` is new hatch data (`RegionHatch.origin?: Vec2`, plane
  coordinates, default [0, 0]; absent when [0, 0]). The origin shifts where pattern lines fall (`regionHatchLines`: the loops are moved by
  `-origin`, hatched, moved back), scales with `scale_entity`, is validated on load (`hatch.origin` must be a finite `[x, y]`; hostile
  entries in `tests/unit/loadHostileDocument.test.ts`) and is not exported to SVG / DXF (those draw the pattern at the default origin).
  Refusals: `REGION_ENTITY_NOT_FOUND`, `REGION_WRONG_KIND`, `REGION_NO_CHANGE`, `REGION_BAD_PARAM`, `REGION_NO_HATCH` (scale / angle / origin
  on an unhatched region without a pattern). `hatch_region` takes `origin` too.
- **Standard patterns** (`lib/hatchPatterns.ts`, data; engine `lib/hatchFamilies.ts`): ANSI31, ANSI32, ANSI33, ANSI34, ANSI35, ANSI37 as the
  line families of the AutoCAD `acad.pat` library (angle, origin, delta, dashes; inch units at scale 1; source: the long-standing public
  `acad.pat` / `acadiso.pat` definitions, ANSI31 = 45° lines every 0.125 in = 3.175 mm). `hatch.pattern` names them; `angle` is the rotation
  of the whole pattern (0 = as defined; `lines` / `cross` keep "line angle", default 45°); `spacing` is the repeat distance of the first line
  family (scale = spacing / base spacing), so a spacing means the same thing for every pattern. Dashes and dots are clipped to the even-odd
  region; caps: 300 lines across the region per family, 60 000 drawn segments (coarser scale beyond). **Left out on purpose**: ANSI36, ANSI38
  and every ISO (`ISO02W100`…) and AR (`AR-B816`, `AR-CONC`…) pattern: their numbers could not be confirmed offline and are not invented.
  A new pattern is one more entry of `STANDARD_HATCH_PATTERNS`. SVG / DXF export draws a named pattern as its first line family (crossed for
  ANSI37, `geometry/regionHatchPlain.ts`); the viewport, render_view and the DXF building export draw the true lines.
- **`explode_region { id }`** replaces a region by its loops: exact `line` / `arc` entities from the exact chain, a circle loop (two arcs of one
  circle) as one `circle`, consecutive straight pieces as one polyline, a loop of only straight edges as one closed polyline; Béziers and ellipse
  quarters (no exact 2D kind) become tessellated polylines (counted in the summary). New entities take the region's position, rotation, layer
  and colour; the hatch is dropped. Refusals: `REGION_ENTITY_NOT_FOUND`, `REGION_WRONG_KIND`.
- **`hatch_at_point { point, plane?, tolerance?, pattern, ... }`** (pick point over loose linework, `geometry/planarGraph.ts` +
  `planarFaces.ts`, segments from `draw2d/faceSegments.ts`). All lines, arcs, circles, ellipses, rectangles, polylines and splines on the
  plane are tessellated to segments, split at every crossing / T-contact / collinear overlap end (sweep on min x, pair tests), vertices
  within `tolerance` merged (default 1e-6 of the extent; a larger one also closes gaps up to that size), duplicates dropped. Dangling edges and
  bridges (an edge with the same face on both sides) are removed repeatedly; the remaining directed edges are traced into left-hand cycles
  (bounded face = positive area, component outline = negative). The face is the smallest positive cycle containing the point; its holes are
  the outlines of the components inside it that are not inside a face of another inner component. Collinear split vertices on the face
  boundary are dropped. The region has polygon loops only (no `curves`: arcs are tessellated, use `hatch_region ids` for an exact circle). Costs
  are bounded: > 6000 segments -> `REGION_TOO_LARGE` (as are > 256 loops / 4000 points of the face); a graph that does not settle in 64
  bridge-removal rounds -> `REGION_TOO_COMPLEX`; a point not inside any loop -> `REGION_POINT_NOT_ENCLOSED`; within `tolerance` of a line ->
  `REGION_POINT_ON_BOUNDARY`; a face that touches itself (a pinch) goes through the same loop check as `hatch_region` and is refused
  (`REGION_SELF_INTERSECTING`, `REGION_LOOPS_TOUCH`). `hatch_region point` is unchanged (closed shapes only, exact curves).
- **DXF HATCH import** already existed (polyline and line / arc edge paths, pattern angle / scale, solid). Added: ellipse edges (centre, major
  axis end, ratio, start / end parameter in degrees, either direction, full ellipse = 0..360) and spline edges (degree, knots, control points,
  weights; fit data skipped; sampled like a SPLINE entity, `sampleNurbs`), and pattern names: a predefined pattern named ANSI31..ANSI35 /
  ANSI37 (case-insensitive) with its line data becomes that named pattern (rotation = first line angle minus the pattern's own first angle,
  spacing from the file's first line); any other name stays `lines` / `cross` as before. Hostile corpus: spline edge with absurd counts, 99 990
  control points, ellipse edges with zero / NaN / negative ratio and huge angles (`tests/helpers/hostile/exchangeReaders.ts`).
- **Associativity: not built, design note.** A region would record `sources: { kind: 'ids', ids } | { kind: 'point', point, plane, tolerance }`
  and a plugin-style derivation (L8: plugin-derived geometry is read-only and re-derived on load) would re-run `boundaryLoops` /
  `faceAtPoint` whenever a source entity changes. It does not fit cleanly yet: (1) derived entities are made read-only by derivation guards, but
  a hatch must stay editable (`edit_hatch`, `explode_region`) and keep user pattern settings across re-derivation, so the split needs a
  "derived loops, owned hatch" entity the guard layer does not have; (2) re-deriving on every source edit in a recipe replay needs the pick
  result to be stable when a source moves (a point that leaves the face breaks the region: it needs a named "orphaned" state, not a silent
  refusal); (3) the cost of `faceAtPoint` per touched source on large drawings needs an incremental index. Until those exist, re-run
  `hatch_region` / `hatch_at_point` after editing a boundary.

## Not done

- Associativity (design note above).
- ANSI36, ANSI38, ISO and AR patterns (definitions not confirmed offline); hatch pattern origin in SVG / DXF export; DXF pattern base point
  (codes 43 / 44) on import.
- `hatch_at_point` keeps no exact arcs (polygon boundary), and a face that touches itself is refused instead of split at the pinch.
