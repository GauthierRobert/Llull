# VIZ1 — presentation look on the deterministic raster, and review against a reference photo

Status: specification · written 2026-11-30 · origin: teardown comparison 2026-11-02 (PHY-22 OQ-MOV-05) · board task **VIZ1**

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
