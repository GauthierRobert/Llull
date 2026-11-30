# X3 — `export_dxf` and `export_svg` for the 2D entities of a document

Status: built. Backlog item X3 (2D drafting): the document's own 2D drafting leaves llull as DXF and SVG, and `import_dxf` reads it back.

## Decisions

### DXF version: R2000 (AC1015), in core

The existing writer (`lib/dxfWriter.ts`, R12) stays for the domain exports (plans, flat patterns, ISO drawings): it is fine for LINE / ARC /
TEXT. R12 has no LWPOLYLINE, ELLIPSE, SPLINE, MTEXT, HATCH or true colour, and the 2D model has all of them, so a faithful general export
needs R2000. R2000 is the oldest version with every entity this model needs and is read by AutoCAD, BricsCAD, DraftSight, LibreCAD, QCAD
and ezdxf. Newer versions add nothing for 2D drafting. The R2000 writer is `lib/dxf2000.ts` (core: aec / aero may reuse it, core imports no
plugin); nothing was duplicated, the R12 writer keeps its callers and its `fmt` / `dxfText` helpers, which the new writer imports.

Verified with ezdxf (`server/tests/exportDxfAudit.test.ts`: `doc.audit()` reports no error and no fix; the layouts `Model` and `Layout1` exist). The file follows the structure of ezdxf's `new('R2000')`: CLASSES, the symbol tables (an `*Active` VPORT, a Standard DIMSTYLE, BLOCK_RECORDs pointing at their layouts), the model / paper space blocks, and OBJECTS (root dictionary with ACAD_GROUP / ACAD_LAYOUT / ACAD_PLOTSETTINGS / ACAD_PLOTSTYLENAME, the Model and Layout1 LAYOUTs with their plot settings). It has not been opened in AutoCAD / BricsCAD: that check is boarded.

### Dimension: DIMENSION entity (X3b) or exploded to geometry + text

X3 wrote a `dimension` as its extension / dimension lines and arrowheads as LINEs plus the value as centred TEXT. X3b (below) writes a real
`DIMENSION` entity with its anonymous block by default; the exploded form stays as `dimensionsAs: 'exploded'` (opens identically in any
viewer, not associative, imports back as lines + text). `export_svg` always draws the exploded form.

### Placement, layers, colours, units

- Each entity is written in world xy by its `position` and Z rotation; the plane elevation (`position[2]`) is the DXF z. A plane tilted about
  X or Y is not expressible without OCS maths per entity: it is skipped with a named warning (`data.skipped`, reason `TILTED_PLANE`) when
  `ids` is omitted and refused (`EXPORT2D_TILTED_PLANE`) when named. Image underlays are skipped / refused the same way (`IMAGE_UNDERLAY`).
- Layers: name (forbidden characters `< > / \ " : ; ? * | = \`` become `\_`, non-ASCII is `\U+XXXX`), colour (ACI nearest + true colour 420),
  hidden (negative ACI) and locked (flag 4). An entity whose colour equals its layer's is by-layer; otherwise it carries ACI + 420.
- `$INSUNITS` = the document units (`in ft mm cm m`); import converts when the target document uses another unit.
- Numbers are written at full precision (`1e-7` as `0.0000001`): the round trip is exact to 1e-9, the R12 writer's 6 decimals are not enough.
- `LLULL` extended data (registered in APPID) tags what plain DXF cannot say: `rectangle` (closed LWPOLYLINE), `spline` (the model points) and
  `region` (loops of an unhatched region). Other CAD ignores it; `import_dxf` uses it to restore the kind.

### SVG

Millimetres (user unit = 1 mm, document units converted), y flipped, `viewBox` = extents + margin (default 5 mm). One `<g data-layer>` per
layer with the layer colour as stroke (an entity with another colour overrides it), hidden layers `display="none"`, one stroke width
(`lineWeightMm`, default 0.25: the model has no per-layer lineweight). Arcs / circles are `A` commands (exact), ellipses two half-ellipse `A`
commands, splines cubic Béziers (exact: the Catmull-Rom curve converted segment by segment), regions even-odd paths filled with `<pattern>`
(parallel / crossed lines at the hatch angle and spacing) or the solid colour, text `<text>` (font-size = cap height / 0.72).
`render/svg.ts` / `drawingSvg.ts` are sheet painters at paper scale with 2-decimal rounding; they were not reused.

## Mapping

| Model kind        | DXF R2000                                                                                                         | SVG                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| line              | LINE                                                                                                              | `<line>`                                    |
| polyline          | LWPOLYLINE (closed flag)                                                                                          | `<polyline>` / `<polygon>`                  |
| rectangle         | closed LWPOLYLINE + `LLULL rectangle`                                                                             | `<polygon>`                                 |
| circle            | CIRCLE                                                                                                            | `<circle>`                                  |
| arc               | ARC (degrees)                                                                                                     | `<path>` `M … A r r 0 large 0 …`            |
| ellipse           | ELLIPSE (major axis vector, ratio, 0..2π)                                                                         | `<path>` two `A`                            |
| spline            | SPLINE degree 3, piecewise-Bézier knots (exact curve) + `LLULL spline` points                                     | `<path>` `C`                                |
| point             | POINT                                                                                                             | filled `<circle>`                           |
| text              | TEXT (alignment 72 / 11) or MTEXT when multi-line                                                                 | `<text>`                                    |
| dimension         | DIMENSION + `*D<n>` block (X3b); `dimensionsAs: 'exploded'`: LINEs + centred TEXT                                 | `<line>` + `<text>`                         |
| region, hatched   | HATCH (even-odd; edge paths for exact curves (X3b), else polyline paths; `_USER` lines / crossed lines, or SOLID) | `<path evenodd>` + `<pattern>` / solid fill |
| region, unhatched | one closed LWPOLYLINE per loop + `LLULL region n`                                                                 | `<path evenodd>` no fill                    |
| image             | not exported (skipped / refused)                                                                                  | not exported                                |

## Round trip (`export_dxf` -> `import_dxf`)

`tests/unit/exchange/exportDraft.test.ts` exports a golden drawing with every kind, placed (position, Z rotation, elevation) on three
layers, imports it into an empty document of the same unit (mm, m, in) and compares world-space signatures: same kinds, layer names,
colours, geometry within 1e-9, layer visible / locked. Equivalences: an ellipse comes back with its major axis as `radiusX` (a `radiusY >
radiusX` ellipse is the same figure rotated 90°); a rectangle / ellipse / text keeps its place as `position` + `rotation` instead of an
origin at 0,0; ids are new.

Gaps, all asserted or visible in the summary, none silent:

1. Dimension: exploded form (`dimensionsAs: 'exploded'`) comes back as lines + text; the default DIMENSION comes back as a free dimension (X3b).
2. Multi-line text: exported as MTEXT (inserted at the top of its first line, attachment 1-3, direction vector for rotation); `import_dxf` restores content (`P` as newline), rotation, anchor and baseline position. Only MTEXT from other CAD with other attachments (middle / bottom) keeps its insertion point as is.
3. Layer names: forbidden characters become `_` (`A:B` is `A_B`).
4. Solid hatch: the model's `angle` / `spacing` of a solid region are not in the DXF; import defaults them (45°, 1/40 of the diagonal).
5. Region with exact `curves`: a hatched one is exported as HATCH edge paths (X3b); an unhatched one through its `loops` tessellation (closed LWPOLYLINEs); the import always has `loops` only.
6. A hatched region has no stroked outline in DXF (a hatch is a fill); the shapes it was made from carry the outline.
7. Text fonts / outline text (`font`, `verticalAnchor`, `onCurve`, letter spacing): annotation text only.
8. Image underlays and entities on tilted planes: skipped with a named warning, or refused when named.
9. Foreign DXF: a SPLINE without `LLULL` data is sampled (or uses its fit points); an elliptical arc becomes a polyline; HATCH spline /
   ellipse edges are sampled into the loop (S3b); loops that cross become polylines.

## Refusals (`EXPORT2D_*`, remediation in the error)

`EMPTY_SELECTION` (`ids: []`), `NO_ENTITIES` (none exportable), `UNKNOWN_ID`, `NOT_2D` (a solid id: never skipped silently),
`TILTED_PLANE`, `IMAGE_UNDERLAY`, `DIMENSION_DANGLING`, `BAD_GEOMETRY` (non-finite coordinate).

## Import additions

`import_dxf` now reads ELLIPSE, SPLINE, HATCH (regions), TEXT alignment, `\U+XXXX` escapes (text and layer names), true colours (420) and
layer visibility / lock, and restores rectangles, splines and unhatched regions from `LLULL` data. `flattenDxf` primitives gained
`ellipse`, `spline`, `hatch`; `import_survey_dxf` ignores them.

## X3b — DIMENSION entities, exact region edges (built)

Board item "left after X3": per-layer lineweights / linetypes, a real DIMENSION entity, exact region curves as edge-path HATCH, HATCH spline /
ellipse edges on import.

Already built elsewhere, verified here: **EN11** writes per-layer and per-entity linetypes (LTYPE table, group 6 / 48) and lineweights (group 370, layer
`lineweight`, `plot` flag 290) (`dxfLineStyle.ts`, `tests/unit/layerStyle.test.ts`, round trip through `import_dxf`); **S3b** reads HATCH ellipse and
spline edges (`readHatch` edge types 3 / 4, `tests/unit/exchange/importDxfShapes.test.ts`). X3b adds the writer side of both edge types.

### DIMENSION entity (`export_dxf`, default `dimensionsAs: 'entities'`)

The dimension is evaluated first (`resolveDimensionTargets`, so references follow their geometry and a broken one uses its anchors), then
`geometry/dimensionDefinition.dimensionDefinition` gives the definition points with the same placement rules as `dimensionDrawing`.

| llull kind        | DXF type (group 70, +32 own block, +128 text position) | Subclass markers                           | Points                                                                                            |
| ----------------- | ------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| linear            | 0 (160)                                                | AcDbAlignedDimension, AcDbRotatedDimension | 10 dimension-line point, 13 / 14 extension origins, 50 direction (0 or 90, llull's dominant axis) |
| aligned           | 1 (161)                                                | AcDbAlignedDimension                       | 10, 13, 14                                                                                        |
| radial            | 4 (164)                                                | AcDbRadialDimension                        | 10 centre, 15 point on the circle at the leader angle, 40 leader length 0                         |
| diameter          | 3 (163)                                                | AcDbDiametricDimension                     | 10 and 15 opposite circle points, 40                                                              |
| angular, 2 lines  | 2 (162)                                                | AcDb2LineAngularDimension                  | 13 / 14 first line (vertex, far end), 15 / 10 second line, 16 point on the arc                    |
| angular, 3 points | 5 (165)                                                | AcDb3PointAngularDimension                 | 10 point on the arc, 13 / 14 arm points, 15 vertex                                                |

Common to all: AcDbEntity (layer, colour, lineweight as every entity), AcDbDimension: 2 block name `*D<n>` (n in export order), 11 text middle point
(the evaluated label anchor), 71 = 5 (middle centre), 3 style name, 42 measurement (radians for angular types, as AutoCAD and ezdxf store it), 1 text override only where AutoCAD's own formatting would not
reproduce the text: a `label` (kept with its `<>`), a `tolerance` (`<> tol`), a radius (AutoCAD would prefix R; the text is explicit), a dimension
`precision` different from the style's. No `1` otherwise: AutoCAD formats the measurement with the DIMSTYLE.

Anonymous block per dimension: BLOCK_RECORD `*D<n>`, BLOCK (flag 1 = anonymous) / ENDBLK with their own handles, the block's entities owned by the
record (330). It holds the evaluated drawing: extension and dimension lines as LINE, closed arrowheads as filled SOLID (other arrow shapes as LINE
strokes) and the text as a centred MTEXT at the label anchor with the llull text (Ø included), so any reader that draws the block shows what llull
shows. `entityCount` counts the DIMENSION, not the block content.

DIMSTYLE per used llull style (`styleId`; a dimension with none uses `Standard`, written with llull's renderer defaults: text 0.6, arrow 0.3, decimals =
`displayPrecision`): 140 text height, 41 / 141 arrow size, 42 extension offset (llull gap), 44 extension extension (llull overshoot), 271 / 272 decimals,
179 angular decimals, 278 decimal separator (character code), 3 `prefix<>suffix`, 142 tick size for the tick arrow, 41 = 0 for none, and the text
inside the dimension line (73 / 74 = 1). The exact llull arrow shape is kept in the record's `LLULL` extended data (`arrow:<shape>`): AutoCAD sees
its closed default arrow for open / closed / dot. Names are sanitised like layers and unique; a llull style called Standard replaces the default
entry. A file with no dimension keeps AutoCAD's own STANDARD numbers.

Fallbacks, never silent: a dimension whose targets have no DXF definition (two coincident linear points) is written exploded and counted in the
summary like the others; `DIMENSION_DANGLING` / `DIMENSION_BROKEN_ANCHORED` behave as before.

Validation: `tests/unit/exchange/exportDimensions.test.ts` (group codes per type, blocks, BLOCK_RECORD, DIMSTYLE, handles, text overrides, evaluated
points, `dimensionsAs`) and `tests/unit/exchange/exportEzdxf.test.ts`, which has ezdxf (python3, or `EZDXF_PATH`) open the file, audit it with no error,
and read back every dimension type, block reference, style and populated block (skipped, and counted in `skipped by tool: python`, when ezdxf is not installed; point `EZDXF_PATH` at a directory holding it, or install it into the python3 on PATH). By hand with ezdxf 1.4.5,
`DIMENSION.render()` regenerated every kind from the definition points + DIMSTYLE without error. Not opened in AutoCAD itself.

### DIMENSION import (`import_dxf`)

Reads types 0 (rotated horizontal / vertical), 1, 2, 3, 4, 5 at their definition points (WCS, through the block transform) and creates a free dimension
(`entityIds: []`, `anchors` = the evaluated points: points, segments or a circle, z kept), `offset` recomputed from the dimension-line / arc / leader point
(the same value the drawing was made with), `label` from group 1 (`<>` / empty = none, control codes decoded, 1000 characters at most). So the round trip
draws the same dimension (test compares value, text, every stroke and the label anchor). The style is mapped by name: a document style of that name
(case-insensitive) is reused, else one is created from the file's DIMSTYLE (text height, arrow size, extension offset / overshoot, DIMSCALE applied, decimals,
angular decimals, separator, DIMPOST split at `<>`, arrow shape from `LLULL` data or DIMTSZ / DIMASZ), lengths converted to document units; no DIMSTYLE
record and no document style = no style. Dimensions are created after the drawing's other entities. `import_survey_dxf` does not sample the blocks of unreadable dimensions (`flattenDxf(…, explodeDimensions)` is only set by `import_dxf`).

What llull cannot represent keeps its block geometry instead of being dropped: ordinate (type 6), a rotated dimension whose direction is not the dominant axis
of its points (llull measures x or y by dominance), oblique (group 52 is ignored), coincident points, zero radius, parallel angular lines, an angular arc point outside the minor sector between its arms, a mirrored /
non-uniformly scaled insert. The anonymous block is imported as lines / text and the summary says `N DIMENSION(s) llull cannot represent … imported as the
geometry of their block`; with no block the dimension is skipped and named (`skipped N DIMENSION`). The tolerance, user text position, text style and
oblique angle of a foreign dimension are not kept.

### Region edge paths

A hatched region with `curves` writes each loop whose chain has a curved segment as an edge path (`group 92` without the polyline bit, `93` edges), the other
loops as polyline paths. Edge types: 1 line; 2 circular arc (centre, radius, start / end angle in degrees, 73 counter-clockwise flag; the arc through three
points becomes centre + radius); 3 elliptic arc (a conjugate-quarter `[start, centre, end]` becomes principal axes by
`phi = atan2(2 u.v, |u|^2 - |v|^2) / 2`, ratio b / a, polar start / end angles about the centre in the ellipse frame, 73 from the orientation); 4 spline (each Bézier
as a degree-3 clamped B-spline, 8 knots, 4 controls, non-rational). Each loop is written in the traversal direction with fewer clockwise arcs (the chain or its
reverse), so clockwise edges (73 = 0) only appear where both directions need one. A clockwise arc or ellipse edge stores the complement of its real angles (50 = 360 - real start, 51 = 360 - real end), the AutoCAD convention ezdxf reads (ArcEdge / EllipseEdge `load_tags`); `readHatch` complements them back (before this fix, AutoCAD-written clockwise edges imported wrong). Spline edges carry no fit-data count (AC1015); the reader takes a group 97 as fit data only when fit points (11) follow. Loop flags (92): outermost loops
external + derived (5, +2 for a polyline path = 7), holes derived (4, polyline 6). A degenerate chain (collinear arc points, coincident ellipse axes) or `curves` that
do not match `loops` falls back to the polygon. Pattern data (`_USER` lines, crossed, SOLID, named ANSI as first family) is unchanged. An unhatched region is still one
closed LWPOLYLINE per loop (its tessellation) with `LLULL region`; the import restores `loops` only (the S3b reader samples edges, `curves` are not rebuilt).

Validation: `exportHatchEdges.test.ts` (edge groups per type, flags, fallbacks, entity placement) and its round trip through `import_dxf` (arcs on the exact radius,
ellipse equation for axis-aligned and oblique conjugate quarters in both senses, Béziers, clockwise dips, curved holes); `exportEzdxf.test.ts` reads the same hatches with
ezdxf (`ezdxf.path.from_hatch`) and compares the loop area with the exact curves (arcs, clockwise arcs, ellipse quarters in both senses, Bézier circle), which confirms the angle
conventions (clockwise arcs, ellipse polar angles) against an independent reader.

### Left

Ordinate dimensions (no llull kind), restoring `curves` on import, tolerance / oblique / text style of foreign dimensions, AutoCAD-regenerated radius text (R prefix), opening
the file in AutoCAD / BricsCAD (boarded).
