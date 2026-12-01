# VIZ1 — presentation look on the deterministic raster, and review against a reference photo

Status: (b) built 2026-12-01 (VIZ1-a, see 2.6), (c) specification · written 2026-11-30 · origin: teardown comparison 2026-11-02 (PHY-22 OQ-MOV-05) · board task **VIZ1**

## 1. Scope

The teardown comparison named three gaps outside the motion-video pack:

| Gap                                                                                        | State 2026-11-30                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a. `.lld` expressiveness (functions, comprehensions, modules)                              | **built** (08 ASC M4b / M4c; audit 2026-11-29): not specified here.                                                                                                                                                                                                                                              |
| b. Presentation-quality look on the native raster (studio light, AO, outlines, one accent) | `render_view` draws flat Lambert + Blinn-Phong per face, outlines on normal / depth / entity breaks, no AO (RV1 G4: "viewport only"). The photo-real path is `render_realistic` (RV1 RV-M3, path traced, sampled, slow); there is no fast, deterministic "good-looking" mode for a figure, a report or a review. |
| c. Review of a render against a reference photo (beyond `drawing-to-model`)                | none: `drawing-to-model` compares orthographic drawing views and 3D meshes; nothing compares a perspective render to a photograph of a real part / plant.                                                                                                                                                        |

Both b and c stay inside the laws: b is a `render_view` option (core render pipeline, same pure prepare stage, same per-pixel stage with a
bit-identical native twin), c is a read-only query command reading the photo through the existing image asset port (RV1 RV-M1).

## 2. (b) `render_view look: "presentation"`

### 2.1 Contract

New param on `render_view` / `render_walkthrough` / `render_motion` (shared through `viewRequest.ts`):
`look?: 'engineering' | 'presentation'` (default `'engineering'` = today's picture, bit for bit: every existing golden, digest and VIS
snapshot is unchanged). `accentEntityIds?: string[]` (presentation only): the entities drawn in the accent colour; default the review highlight
set when `shading: 'review'`, else none. `accentColor?: '#rrggbb'` (default `#d9480f`, named default). `look` with `shading: 'review'` is allowed:
review dimming applies first, then the presentation lighting.

### 2.2 Prepare stage (`rasterScene.ts`, pure TS, both outputs)

- **Neutral material palette.** Every face colour is mapped to a light neutral (luminance-preserving desaturation to 15 % chroma, value clamped
  to [0.55, 0.85]) except accent entities (accent colour) and entities with an explicit appearance (RV1 `set_material_appearance`: their base
  colour is kept). Rationale: one accent on neutral parts is the presentation convention named in the gap.
- **Studio lighting in camera space** (fixed, so a turntable keeps its look): key light from upper left front (camera-space direction
  (−0.45, 0.55, 0.70), weight 0.75), fill from right (0.60, 0.10, 0.79, weight 0.25), rim from behind above (0.0, 0.6, −0.8, weight 0.30, applied
  as `max(0, n·l)^2` to brighten silhouettes), hemisphere ambient 0.30 (sky above, ground 0.6 × below, interpolated by the camera-space normal's
  up component). Blinn-Phong highlight of the material class kept, from the key light only. All constants named in one `presentationLook.ts`.
- Sun shadows and the site sky (VIS-M8) are not used in `presentation`; the background is a vertical gradient (two named greys) unless a
  `background` is given.

### 2.3 Per-pixel stage (`raster.ts` `rasterScenePixels` + `llull-raster` `scene_cpu.rs`, bit-identical)

- **Screen-space ambient occlusion** on the supersampled depth buffer, before the resolve: for each covered pixel, 8 fixed directions × 4 fixed
  radii (radius in supersampled pixels = `aoRadius` 2.5 % of the shorter image side, named), horizon-based occlusion from the depth differences
  converted to camera-space distance (orthographic: linear; perspective: from z = −1/depth), falloff `1 − d / radius`, result
  `ao = 1 − strength · occlusion` with `strength` 0.6; then a 5 × 5 depth-aware box blur (weights zero across a depth jump > `depthJump`). No
  random numbers, fixed loop order, f64 arithmetic in the order written in the spec; the native twin reproduces the TS bytes (the existing
  hash path rule).
- **Outlines**: the existing normal / depth / entity break detection, drawn 2 supersampled pixels wide (1 today) in a dark neutral (`#2b2b2b`),
  silhouette (coverage break) 3 pixels wide.
- **Ground contact shadow**: optional `contactShadow: boolean` (default true in presentation): a soft dark ellipse per visible 3D entity on
  the ground plane under its footprint (planar projection of its bounding box, opacity 0.25, blurred by the AO blur), drawn before the faces.
- Cost budget: presentation at 1600 × 1000 ≤ 1.5 × the engineering render time on the CPU twin (measured, PERF1 row added); above
  `SUPERSAMPLE_MAX_PIXELS` AO runs on the non-supersampled buffer and the summary says so.

### 2.4 Outputs and provenance

The SVG embeds the PNG as today. `data.look`, `data.renderer.look` and the digest input carry `look`, so engineering and presentation digests
never collide. The UI's "Save image" dialog gets a Look selector (presentation / engineering); the viewport itself is unchanged (it already
has GTAO + outlines).

### 2.5 Tests

Golden digests of three scenes (bracket, plant skid, 2D-plus-3D sheet) in presentation look; TS vs native twin byte equality (cargo +
server native test); AO unit tests (flat plane → no occlusion; a concave corner → occlusion in [0.2, 0.6]; depth jump → no bleed across the
silhouette); accent applied only to the named ids; `look` default leaves every existing digest unchanged (contract test).

### 2.6 As built (VIZ1-a, 2026-12-01)

Built on `lane/viz1a`. Files: `commands/render/{presentationLook,presentationScene,presentationPixels,lookParams,rasterBuffers,blinnPhong}.ts`
(prepare stage, scene scalars, per-pixel stage, shared params, shared z-buffer / outline rule, shared Blinn-Phong), `model/raster.ts`
(`RasterScene.look?: RasterLook`), native twin `solver/crates/llull-raster/src/scene_presentation.rs` (+ `Look` in `scene.rs`, `edge_kinds` in
`scene_cpu.rs`). Tests: `tests/unit/render/presentationLook.test.ts`, `tests/golden/presentationLook.test.ts`,
`tests/unit/native/presentationRasterReference.test.ts` (writes `llull-raster/tests/fixtures/scene_presentation.json`),
`solver/crates/llull-raster/tests/scene_presentation.rs`, `server/tests/visNativeParity.test.ts` (real binary, job runner and persistent process).

**Contract.** `look`, `accentEntityIds`, `accentColor`, `contactShadow` are shared params (`lookParams.ts`) of `render_view`, `render_walkthrough`
and `render_motion`. Default (`look` omitted or `"engineering"`) is byte-identical to before: the engineering digests of the three golden scenes
(bracket `b0e5ce59…`, plant skid `a86557d3…`, 2D + 3D sheet `dc630f20…`) were computed on the parent commit `3b3e4ba3e` in a separate worktree and
equal the digests of this code; the existing `sceneRasterReference` hashes, the golden corpus and the render suites pass unchanged. The scene
`job.json` gains an optional `look` object (`version: 1`); a job without it runs as before, and `raster-serve` carries it in its JSON header
(shadow footprints travel as extra `loops` / `points` records that no fill references, so no new buffer and no protocol change).

**Departures from 2.1-2.4 (what the code does instead, and why).**

- Unknown `accentEntityIds` are ignored and named in the summary (the review `highlightEntityIds` behaviour), not refused; a bad `accentColor`
  or `look` value is refused by the schema (`invalid params`); `look: "presentation"` with `mode: "vector"` is refused (`VIS_RENDER_INVALID`).
  Accent parameters with the engineering look are ignored and named.
- `data.look: 'presentation'` and `data.lookVersion: 'presentation/1'` (`PRESENTATION_LOOK_VERSION`) instead of `data.renderer.look` (`renderer`
  is a string, `"reference"` / `"native"`). The digest differs from the engineering one by the PNG, and the SVG root carries `data-look="presentation"`.
- Presentation turns the caption, ground grid and axis triad off unless `showGrid` / `showAxes` is passed (a figure look). A given `background`
  replaces the gradient (`#f4f5f7` to `#c5cad3`). The gradient is an SVG `linearGradient` in `render_view`; `render_walkthrough` frames are
  composited over the same gradient when no `background` is given; `render_motion` frames stay transparent over the sheet.
- Palette: Rec. 709 luminance, chroma cut to 15 %, the value (largest channel) scaled into [0.55, 0.85]; the explicit-appearance exception is an
  entity with `appearance` or a material with `appearance`. 2D strokes keep their colour. Cut caps keep the lighten-and-hatch rule of the engineering look.
- AO is horizon based on the tangent plane of the pixel's own face (central depth slope of the same face, so a tilted plane gives exactly 0
  and a face is never occluded by its own slope), 8 fixed directions x 4 radii (`0.15, 0.35, 0.65, 1` of the radius), per direction the largest
  `lifted / range * (1 - (range / R)^2)` (quadratic falloff), summed over the directions and scaled by `AO_GAIN = 0.25` (a wall can occlude half of
  the directions at most; capped at 1), then the 5 x 5 depth-aware blur (weight 0 across `scene.depthJump`). Neighbours that are empty or sketch
  strokes never occlude. The slope of a pixel's tangent plane is taken over neighbours of the same surface: the same face, or the same owner with the
  same normal (components within 1e-9), so a plane split into 1-px face strips has no self-occlusion. `ao = 1 - 0.6 * occlusion`. Measured: a right-angle concave corner reads 0.30 at its foot (spec band 0.2-0.6), a tilted plane
  0, no bleed across a depth jump (tests). The radius is 2.5 % of the shorter side of the supersampled buffer.
- Outlines: 2 px / 3 px windows in supersampled pixels (`#2b2b2b`), over faces, over background and over the AO; sketch strokes are never outlined.
- Contact shadow: the footprint ellipse (24-gon, 1.25 x the half extents of each part's footprint, at most 256 parts) on the plane of the lowest drawn
  point, opacity 0.25, box-blurred by half the AO radius, drawn only where no face is (the raster has no ground plane, faces are always over it).
- The GPU path stays engineering-only: `llull-compute` answers a `gpu` request for a presentation scene with the CPU twin and the reason
  `CpuFallback` ("the presentation look is drawn by the native CPU twin"); `render_view renderer: "native"` asks for `cpu` directly and says so.
- Above `SUPERSAMPLE_MAX_PIXELS` (1,200,000 output pixels, so 1600 x 1000 is already past it) the render is not supersampled: AO and outlines run on
  the output buffer (widths 2 / 3 px of it) and the summary says so.
- Built (UI): `src/ui/components/SaveImageDialog.tsx`, the "Save image…" entry of the More menu Export section. Look (default presentation), named view, size (presets, px) and background feed `render_view` through `runQuery`; the file is the PNG embedded in `data.svg` (`svgPicture.ts`), or the SVG itself when it holds no single PNG. Only named views are offered: the orbit camera is not carried over (no pure orbit-to-direction helper in the UI). Test: `tests/component/SaveImageDialog.test.tsx`.

**Bit-identity.** AO and outlines use only IEEE basic operations and `sqrt`, a fixed loop order, `floor(x + 0.5)` sample offsets and the
same table of constants on both sides. Evidence: `scene_presentation.rs` hashes the CPU twin's RGBA of six scenes (iso with accent and shadow,
front without shadow, perspective, cutaway, unsupersampled 1100 x 1100, and a hand-built scene whose shadow loops are partly and fully off-screen, empty, or have horizontal edges) against the TypeScript hashes written by `presentationRasterReference.test.ts`
(all equal on the first run and after each tuning change); `visNativeParity.test.ts` repeats it through the real `llull-compute` job runner and
`raster-serve` (RGBA byte equal, PNG equal in the end-to-end `render_view`).

**Budget (PERF1 row `render.view.presentation1280_warm`, `server/tests/perf/budgets.ts`).** Target: the presentation stage costs at most 1.5 x the
engineering stage on a populated, supersampled scene (CPU twin). `llull-compute raster-serve`, CPU twin, 4 cores shared with other lanes (noisy:
medians of 9, the minimum in brackets), scene in the request, RGBA reply, ms. Supersampled means width x height <= `SUPERSAMPLE_MAX_PIXELS`
(1,200,000): the 800 x 600 rows are supersampled 2 x; the 1600 x 1000 and 2000 x 2000 rows are **not** (AO and outlines run on the output buffer).

| Scene (view)            | Size        | Supersampled | Engineering | Presentation | Ratio   |
| ----------------------- | ----------- | ------------ | ----------- | ------------ | ------- |
| bracket (3 solids), iso | 800 x 600   | yes          | 50 (30)     | 139 (110)    | 2.8     |
| bracket, iso            | 1600 x 1000 | no           | 45 (36)     | 139 (118)    | 3.1     |
| plant skid (2 vessels)  | 800 x 600   | yes          | 105 (69)    | 135 (116)    | 1.3     |
| plant skid              | 1600 x 1000 | no           | 105 (83)    | 144 (125)    | 1.4     |
| plant skid              | 2000 x 2000 | no           | 197 (141)   | 358 (314)    | 1.8     |
| 36 parts (PERF1 gate)   | 1280 x 720  | yes          | 77-129      | 156-276      | 2.0-2.1 |

The row gates the last scene in ms (300 ms, provisional) and reports its ratio. The 1.5 x target holds for the plant skid (1.3 supersampled, 1.4 not
supersampled) and is **missed** on the sparse scenes: the bracket (2.8-3.1 x) and the 36-part gate scene (2.0-2.1 x). The cost the presentation stage
adds depends on the scene: +39 ms on the skid and +94 ms on the bracket at 1600 x 1000 (it is not a fixed 95 ms; the engineering stage of a sparse scene
is cheap, so the same extra work is a large ratio). No scene was found that meets the target in the PERF1 gate; the ms row bounds the cost, the ratio
miss is a departure (below). Follow-up: evaluate AO on a 2 x coarser grid.

**The TypeScript reference is the default `render_view` path** (no `renderer`, or no native raster in the host) and draws the presentation look about
9 x slower than the engineering reference (2.3 s vs 0.25 s at 800 x 600). The budget above is the native CPU twin only.

**Departures from the spec as written.**

- The 1.5 x budget is missed on sparse scenes (bracket 2.8-3.1 x, 36-part gate scene 2.0-2.1 x) on the native CPU twin.
- The default (TypeScript reference) path costs about 9 x the engineering reference; it is not budgeted, only the native twin is.
- Unknown accent ids are ignored and named (not refused); `data.renderer.look` is replaced by `data.look` / `data.lookVersion`; the presentation look turns
  the caption, grid and axes off unless asked for; the GPU path stays engineering-only (CPU twin with a reason).
- The Save-image Look selector is built (`SaveImageDialog`); owner check in VIS-HUMAN.

## 3. (c) `compare_to_photo` — review a render against a reference photo

### 3.1 Contract

Query command (core `commands/review/`, read-only):
`compare_to_photo { imageKey, camera: { kind: 'viewpoint', viewpointId } | { kind: 'points', pairs: [{ model: Vec3, image: [u, v] }] (≥ 6) },
entityIds?, edgeTolerancePx?: number (default 3), width?: number }` →
`data { camera: { position, target, up, fovDeg, reprojectionErrorPx }, silhouetteIoU, edgeChamfer: { meanPx, p95Px }, edgeRecall, edgePrecision,
diff: { imageKey }, status: 'match' | 'deviation' | 'inconclusive', codes[] }`.

- The photo is an image already in the image asset store (`ctx.imageAssets`, put there by the CLI `file=` path or the desktop "Load reference
  photo" button, the texture route of RV-M1). PNG decoding in core (`@lib/png` gains a decoder: zlib inflate is already in `@lib`); JPEG is
  decoded by the host into PNG bytes before storing (`server/`), never in core.
- **Camera**: from a saved viewpoint, or estimated from ≥ 6 user-picked correspondences by DLT + Levenberg–Marquardt on (rotation, translation,
  focal length; principal point at the image centre, no distortion — named assumption). `reprojectionErrorPx` reported; > 5 px →
  `PHOTO_CAMERA_POOR` (warning) and status `inconclusive`. Fewer than 6 pairs, collinear / coplanar-degenerate points → `PHOTO_CAMERA_INVALID`.
- **Silhouette**: render the model at the photo's resolution (scaled to `width`, default ≤ 1600 px) with the estimated camera (engineering
  look, coverage mask), the photo's foreground by a background-colour flood from the border (threshold named) or an optional user mask image
  (`maskKey`); IoU of the two masks.
- **Edges**: model edges from the raster's outline pass; photo edges by a fixed Sobel + non-maximum suppression + hysteresis (named
  thresholds); chamfer distances by a two-pass distance transform; recall / precision at `edgeTolerancePx`.
- **Diff image**: model edges in one colour over the photo, photo-only edges in another, written to the image asset store
  (`writeImage`, idempotent) and returned as a key; the CLI `--save` writes it to disk.
- **Status**: `match` when IoU ≥ 0.9 and edge recall ≥ 0.8 (calibration targets, named, to be measured on the corpus below before they gate
  anything); `deviation` otherwise with `PHOTO_DEVIATION` and the worst image region (bounding box of the largest connected mismatch);
  `inconclusive` on a poor camera.

### 3.2 What it is not

Not photogrammetry (no reconstruction), not a shading / colour comparison (lighting of a photo is unknown), not a measurement: the summary
says that pixel agreement does not prove dimensions (the `drawing-to-model` and `measure` tools do).

### 3.3 Tests and corpus

Synthetic ground truth: a llull render with a known camera, re-read as the "photo" → camera recovered within 0.5 px / 0.1°, IoU 1, chamfer 0;
the same with Gaussian noise and a cluttered background (seeded) → match; a model with a hole removed → `deviation` locating the hole;
degenerate correspondences → `PHOTO_CAMERA_INVALID`. A real-photo corpus (3 photos of printed parts with their models) is an owner item;
the thresholds stay "calibration targets" until it runs.

## 4. Delivery

| M      | Content                                                                                                          | Cloud-buildable             |
| ------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------- |
| VIZ1-a | presentation look: prepare stage + AO + outlines + contact shadow in TS, native twin, goldens, CLI / UI selector | yes (UI check in VIS-HUMAN) |
| VIZ1-b | `compare_to_photo`: PNG decode, host JPEG → PNG, DLT + LM camera, masks, edges, chamfer, diff image              | yes                         |
| VIZ1-c | real-photo calibration corpus, thresholds confirmed                                                              | no (owner photos)           |

## 5. Laws

L1 / L5: `look` is a param of existing commands; `compare_to_photo` is a registered read-only command (CLI tool + UI button). L2: no DOM;
image bytes only through `ctx.imageAssets`; JPEG decode in `server/`. L3: both are pure (the diff image write is the port's idempotent cache
write, as textures). L9: no kernel needed. Determinism: AO and edge detection use fixed loops and no randomness; the native twin is
bit-identical (RS1 hash-path rule).

## 6. As built — VIZ1-b (`compare_to_photo`)

- **Decoder**: `@lib/pngDecode` (`decodePng`): non-interlaced PNG of every colour type, 1-16 bit (16-bit keeps the high byte), palette + `tRNS`; CRC of every chunk, size
  checked before any allocation (40 megapixels, 32768 per side), inflate capped at the header's size; interlaced is `PNG_INTERLACED`. Never throws.
- **Host JPEG**: `server/src/imageAssets/photoImport.ts` uses `jpeg-js` (pure JS, BSD-3-Clause; added to `server/package.json`), applies the EXIF orientation, re-encodes PNG
  (node zlib). CLI: `compare_to_photo file=PHOTO` (PNG or JPEG) fills `imageKey`; `maskFile=PATH` fills `maskKey`; `--save out.png` copies the diff picture from the store.
- **Command** (`commands/review/compareToPhoto.ts`, helpers in `review/photo/`): model rendered by `render_view` (reference raster, scratch viewpoint in a copy of the document;
  `entityIds` filters the copy). Camera `points`: normalised DLT + `levenbergMarquardt` (`model/materialLaws`), error = RMS pixels at the analysis size. Edges: 3 x 3 binomial blur,
  Sobel, NMS, hysteresis (30 / 12 grey levels per pixel), the same detector on the model render over white and on the photo. Distances: 8-neighbour two-pass transform.
  Model edges come from the render's outlines (same detector), not from the raster's internal outline buffer (not exported).
- **Definitions**: recall = model edge pixels with a photo edge within the tolerance; precision = photo edge pixels within the tolerance of the model silhouette that have a model
  edge within the tolerance; chamfer = model edge pixel to nearest photo edge. Photo foreground = colour farther than 48 (RGB) from the border median, enclosed background-coloured
  regions of >= 0.05 % of the image count as holes.
- **Status addition**: besides IoU >= 0.9 and recall >= 0.8, the largest connected silhouette mismatch (pixels farther than the tolerance from the other silhouette) must be
  under 2 % of the model silhouette (`PHOTO_MATCH_REGION_SHARE`), so a through-opening in a large part is not hidden by a high IoU. All thresholds remain calibration targets.
- **Known limits**: a cluttered background differing from the border colour reads as foreground (use `maskKey`); blind features inside the silhouette are only seen through edges
  (precision is reported, not gated); no lens distortion.
- **Synthetic truth** (480 x 360, perspective 40 deg): camera from 9 exact points recovered to 1e-13 units / 1e-13 deg, reprojection error 3e-14 px; render re-read as photo: chamfer
  0 / 0 px, recall 1, precision 1, IoU 0.984 (flood foreground) and 1.000 (exact mask); seeded noise (sigma 6 and 10) on cluttered coloured backgrounds: match, IoU 0.92-0.99,
  recall >= 0.99; opening filled in the model: deviation, worst region inside the projected opening.
