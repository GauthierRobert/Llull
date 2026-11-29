# X4 — `import_svg`: SVG paths and shapes to 2D entities

Status: built. Backlog item X4 (2D drafting). The mirror of `export_svg` (X3); STL / OBJ stay `import_mesh_file`. Core command `import_svg`
(`packages/core/src/commands/exchange/importSvg.ts`, readers `svg*.ts`), toolset `exchange`, next to `import_dxf`.

## Mapping

| SVG                                       | llull                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<line>`, 2-point open path               | `line`                                                                                                                                                                             |
| `<polyline>`, open straight path          | `polyline` (open)                                                                                                                                                                  |
| `<polygon>`, closed straight path         | `polyline` (closed)                                                                                                                                                                |
| `<rect>` (axis-aligned after transform)   | `rectangle`; rotated: closed `polyline`; with `rx` / `ry`: `region` with exact arcs                                                                                                |
| `<circle>` (similarity transform)         | `circle`; non-uniform scale: `ellipse` (axis-aligned) else `region`                                                                                                                |
| `<ellipse>`                               | `ellipse` when axis-aligned after the transform, else a `region` of exact ellipse quarters                                                                                         |
| path `A` (circular, similarity transform) | `arc` entity (open) or an `arc` curve segment (closed)                                                                                                                             |
| path `A` (elliptical / non-similarity)    | exact `ellipse` quarters + one cubic remainder; `C` / `S`, `Q` / `T` (raised to cubic, exact): cubic `bezier`                                                                      |
| closed subpath with curves                | one-loop `region` carrying its exact `curves` (extrude_profile `id=<region>` keeps arcs / Béziers exact)                                                                           |
| several closed subpaths of one path       | one `region` when they nest validly and, under `nonzero` (default, inherited `fill-rule`), wind opposite to their container; `evenodd` accepts any nesting; else separate outlines |
| open run of Béziers                       | `spline` through 8 samples per piece (approximate: llull has no Bézier entity)                                                                                                     |

An affine transform of an ellipse quarter or a Bézier is exact, so rotation, skew and non-uniform scale keep the curve exact. Circular arcs stay `arc` only under a similarity transform (uniform scale, rotation,
mirror).

## Scale and axes

User units → millimetres from `width` / `height` + `viewBox` (px = 1/96 in, mm, cm, in, pt, pc; `meet` fit unless `preserveAspectRatio="none"`; the
viewBox alignment offset is not applied), else px at 96 dpi; `sourceUnit` overrides it (one user unit = that unit). Then to document units.
SVG y-down becomes y-up about the viewBox bottom (the height without a viewBox), so a drawing stays in the positive quadrant and
`export_svg` output round-trips onto its own coordinates.

## Safety and limits

Text goes through `@lib/xmlRead` (no DOCTYPE, no entities, no recursion). Limits and their codes (document unchanged on refusal):
size 20 M characters (`SVG_IMPORT_TOO_LARGE`), nesting 64 (`SVG_IMPORT_TOO_DEEP`), 200 000 elements or 500 000 visits incl. expanded `<use>`
(`SVG_IMPORT_TOO_MANY_ELEMENTS`), 2 M path commands in total (`SVG_IMPORT_TOO_MANY_PATH_COMMANDS`), 20 000 shapes
(`SVG_IMPORT_TOO_MANY_ENTITIES`, checked while building), 2 M curve sample points over all outlines (`SVG_IMPORT_TOO_COMPLEX`); also `SVG_IMPORT_DTD_FORBIDDEN`, `SVG_IMPORT_MALFORMED_XML`, `SVG_IMPORT_NOT_SVG`. Region validity checks are quadratic per outline: each is capped at 4000 points and all together at a Σn² budget of 2·10⁸; past it, outlines stay unvalidated closed polylines (no refusal). Malformed path data keeps
the valid part (the SVG error rule) and is counted in the summary.

Skipped and named in the summary: `text`, `image`, `foreignObject`, `switch`, unknown elements, elements with a malformed `transform`,
unresolvable / too deep `<use>`; `clip-path` is noted (the shape is imported unclipped); nested `<svg>` viewports are ignored (noted), shapes with unreadable or non-finite geometry are noted; `display:none` subtrees and `defs` / `symbol` /
`pattern` / `marker` / gradients / `clipPath` / `mask` contents are not drawn. Colour: stroke, else fill (`#rgb`, `#rrggbb`, `rgb()`);
inherited down groups. `layersFromGroups` puts each top-level `<g id>` (or `inkscape:label`) on a layer of that name.

## CLI

`llull import_svg file=<path>` reads the SVG text from disk (`server/src/cli/exchange.ts` FILE_PARAMS row, as `import_pcf`).
