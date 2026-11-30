# RV1 — Realistic visualisation and large scenes: the gap to Blender (2026-11-27)

**Status:** RV-M1 to RV-M8 built (2026-11-28 / 29, as built in §5a, §5c, §5e, §5f, §5h; real-GPU VIS-HUMAN checks are the owner's); originally RV-M3 to RV-M8 planned (owner decision of §6, 2026-11-27). Written at the owner's request ("why does Blender succeed with big, very realistic 3D models and digital
twins, what are we missing; evaluate the gap, verify it against what we have, write the specs and the validation layers").

## 1. The short answer

Blender's pictures look real for five reasons, none of which is modelling accuracy:

1. **Light transport.** Cycles is a path tracer: it follows light through many bounces, so soft shadows, colour bleeding, reflections,
   refraction and ambient light come out of the physics instead of being faked. A denoiser and adaptive sampling make it affordable.
2. **Appearance data.** Every surface carries a layered physically based material driven by image textures (base colour, roughness,
   normal, displacement) laid out with UV coordinates, lit by a measured HDR environment.
3. **A colour pipeline.** Rendering is done in scene-linear light and shown through a film-like view transform (AgX), with HDR
   files (OpenEXR) as output.
4. **Scale by sharing, not copying.** Instances share one geometry, linked libraries keep a big scene in many files, and the
   renderer builds a bounding-volume hierarchy over it.
5. **Assets and people.** Most of the realism in a published "digital twin" image is authored: scanned textures, HDRIs, asset
   libraries, and an artist's lighting.

Blender is not an engineering tool: meshes instead of exact B-rep, no parametric history, no units discipline, no checks, no
semantic plant data. Its "digital twins" are visual twins; the live-data kind is built on USD platforms, not in Blender itself.
llull is the reverse: the engineering content is there and the picture is a deterministic technical raster.

So the gap is **rendering and appearance, not geometry or scale of repeated parts**.

## 2. What the research found (Blender)

| Area               | What Blender does                                                                                                                          | Source                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Integrator         | Path tracing with direct light sampling; a light tree picks lights by distance and intensity; path guiding for hard light paths (CPU only) | Cycles manual, Sampling                                |
| Noise control      | Adaptive sampling to a target noise level; OpenImageDenoise (default) and OptiX denoisers                                                  | Cycles manual, Sampling                                |
| Real-time engine   | EEVEE (4.2 on): virtual shadow maps, screen-space ray tracing for every BSDF, light-probe volumes; no hardware ray tracing yet             | EEVEE 4.2 release notes                                |
| Colour             | OpenColorIO; render in scene-linear; AgX view transform (16.5 stops) replaces Filmic                                                       | Manual, Color Management                               |
| Instancing         | Instances duplicate an object without duplicating its data; 8 nesting levels drawn; the viewport becomes CPU-bound near 100k instances     | Manual, Geometry Nodes Instances; Blender issue 113771 |
| Scene assembly     | Linked libraries with library overrides keep linked data editable and in sync; reloading overrides is expensive                            | Manual, Library Overrides                              |
| Exchange           | USD import / export (scene-graph instances as collection instances, UsdPreviewSurface materials), Alembic, glTF                            | Manual, USD                                            |
| Engineering limits | Mesh representation, single precision, no parametric history; exports are "dumb" meshes                                                    | community comparisons (anecdotal)                      |

Sources are listed in §9. Version caveat: the manual pages span Blender 3.5 to 5.x; details differ between releases.

## 3. What llull has today (verified in the code, 2026-11-27)

| Area             | Has                                                                                                                                                            | Evidence                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Reference render | CPU z-buffer raster: flat Lambert + Blinn-Phong highlight, 2x supersampling, sun shadow map (1024), Preetham sky; size clamped to 64..2000 px                  | `packages/core/src/commands/render/renderView.ts`, `rasterScene.ts`, `sunShadows.ts`, `skyRaster.ts` |
| Native raster    | Bit-identical CPU twin and an optional wgpu path; Hi-Z occlusion culling                                                                                       | `solver/crates/llull-raster`                                                                         |
| Viewport         | three.js: ACES tone mapping, procedural environment (no HDRI file), key light with cascaded shadows, half-res GTAO, outline pass, FXAA                         | `src/ui/viewport/3d/`                                                                                |
| Materials        | colour, metalness, roughness, five procedural finishes (256 px maps, box-projected UVs), text decals                                                           | `packages/core/src/model/types.ts`, `model/materialFinish.ts`                                        |
| Scale            | GPU instancing, frustum / 1-px culling, 3-level LOD, octahedral impostors, instance BVH, packed instance arrays up to 4,000,000 members, streamed point clouds | `geometry/renderPlan.ts`, `model/instanceArray.ts`, `solver/crates/llull-bvh`, `llull-cloud`         |
| Exchange         | glTF export with PBR, finish textures and GPU instancing; STEP AP242; IFC export; E57 / LAS / LAZ / PLY clouds                                                 | `commands/exchange/exportGltf.ts`, `domain-aec`                                                      |
| Site             | latitude / longitude / date, NOAA sun, terrain, scan-to-model deviation                                                                                        | `commands/document/siteContext.ts`, `domain-aec/src/scan`                                            |
| Animation        | spin / oscillate clips, walkthroughs between viewpoints, simulation playback, MP4 / GIF / APNG                                                                 | `commands/motion/animation.ts`, `solver/crates/llull-media`                                          |

Stated position today: "Physically-based offline path tracing. `render_view` stays a deterministic rasteriser." is listed as out of
scope in `docs/plant/09-plant-visualization-review/FUNCTIONAL_SPEC.md`.

## 4. The gap, one line each

| Id  | Gap                                    | Blender                                               | llull today                                                        | Weight                 |
| --- | -------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ | ---------------------- |
| G1  | Global illumination                    | path tracing, many bounces                            | none: direct sun + constant ambient 0.35                           | critical               |
| G2  | Reflection and refraction              | traced, glass and metal are correct                   | none in renders; environment reflection in the viewport only       | critical               |
| G3  | Soft and multiple shadows              | any light, area lights                                | one sun shadow map, hard                                           | high                   |
| G4  | Ambient occlusion in renders           | implicit in the integrator                            | viewport only; `render_view` draws none                            | high                   |
| G5  | Denoising and adaptive sampling        | OpenImageDenoise, target noise                        | not applicable (no sampling)                                       | critical (with G1)     |
| G6  | Image textures and stored UVs          | full texture pipeline                                 | `MeshData` is positions + indices; procedural 256 px finishes only | critical               |
| G7  | Layered physical materials             | Principled BSDF (coat, sheen, transmission, emission) | colour, metalness, roughness, clearcoat on finishes                | high                   |
| G8  | Material library with appearance       | asset browser, shared libraries                       | ten display classes; engineering material data only                | high                   |
| G9  | HDR environment lighting               | HDRI files, sky models                                | procedural light formers; Preetham sky backdrop                    | high                   |
| G10 | Light objects                          | point, spot, area, sun, emissive meshes               | sun from the site context only                                     | high                   |
| G11 | Camera objects                         | focal length, depth of field, motion blur             | viewpoints with field of view only                                 | medium                 |
| G12 | Colour pipeline and HDR output         | scene-linear, AgX, OpenEXR                            | sRGB PNG; no tone mapping in offline renders                       | high                   |
| G13 | Render resolution                      | arbitrary, tiled                                      | 2000 px maximum                                                    | medium                 |
| G14 | Transparency in renders                | traced                                                | none in the raster                                                 | high                   |
| G15 | Scene assembly from many files         | linked libraries, overrides                           | one JSON document; no external references                          | high                   |
| G16 | Instance-array members in the viewport | drawn                                                 | stored and rendered offline, not drawn in the viewport             | medium                 |
| G17 | Tiled streaming of mesh geometry       | (not Blender's strength either)                       | point clouds stream; meshes do not                                 | medium                 |
| G18 | USD / USDZ                             | import and export                                     | none                                                               | high for digital twins |
| G19 | glTF import fidelity                   | materials, textures, hierarchy, animation             | base colour only, hierarchy flattened, no Draco / meshopt          | medium                 |
| G20 | Keyframe animation                     | full curve editor                                     | spin / oscillate clips and walkthroughs                            | medium                 |
| G21 | Scatter and procedural dressing        | geometry nodes                                        | patterns and arrays; no scatter                                    | low                    |
| G22 | Live data on the model                 | (not in Blender; USD platforms)                       | rule colouring on properties; no time series or live source        | high for digital twins |
| G23 | Full coordinate reference systems      | add-ons                                               | 2D Helmert calibration only                                        | medium                 |
| G24 | Real-GPU verification                  | large user base                                       | cascaded shadows and impostors not yet checked on a real GPU       | medium                 |

Where llull is already level or ahead, and should not spend effort: exact geometry and checks, repeated-part scale (instancing,
LOD, impostors, 4,000,000-member arrays), point-cloud streaming, STEP / IFC, deterministic reference renders.

## 5. Specification

One new native renderer, the appearance data it needs, and the scene assembly around it. Everything obeys the architecture laws:
each capability is a registered command (L1), native code lives in `solver/` behind a host transport (L6, L9, C7), nothing needs a
network (AF-41).

### RV-M1 — Appearance data (closes G6, G7, G8)

- `MeshData` gains optional `uvs` and `normals`; kernels fill box-projected UVs where none are stored.
- An image asset store beside the mesh asset store (content-addressed, outside the document).
- Commands: `import_texture`, `set_material_appearance` (base colour, metalness, roughness, normal, emission, transmission, index of
  refraction, coat, each a value or a texture reference), `apply_appearance`, `list_appearances`.
- A local appearance library (steel, galvanised, painted, concrete, insulation cladding, glass, rubber) shipped offline.
- Limits declared up front: texture size cap, total texture memory budget, refusal codes when exceeded.

### RV-M2 — Lights, cameras, environment (closes G9, G10, G11)

- Entity kinds `light` (sun, point, spot, area) and `camera` (focal length, sensor, focus distance, aperture) through the
  `add-entity-kind` checklist.
- Commands: `add_light`, `add_camera`, `set_environment` (HDR file from the asset store, or the existing sky model with turbidity).
- The site context sun stays the default; a document without lights renders as today.

### 5a. As built: RV-M1 and RV-M2 (2026-11-28)

- Model: `model/appearance.ts` (`TextureRecord`, `Appearance` channels value / texture, `SceneEnvironment`, `CadDocument.appearance`),
  `model/sceneKinds.ts` (`light`, `camera` kinds; no geometry, `is3D` false), `MeshData.uvs` / `normals`, `Material.appearance`,
  `BaseEntity.appearance` (visual-only override; mass keeps `materialId`).
- Commands (`commands/appearance/`, toolset materials): `import_texture` (PNG / JPEG / Radiance .hdr; `file=` → image asset store key,
  or inline base64 up to 1 MiB), `set_material_appearance`, `apply_appearance` (offline library: steel, stainless, galvanised, painted,
  concrete, insulation_cladding, glass, rubber, copper, brass), `clear_entity_appearance`, `remove_texture`, `list_appearances`,
  `set_environment` (sky / hdr / color / default). Limits: side 8192 px, 1 GiB decoded per document; refusals `TEXTURE_TOO_LARGE`,
  `TEXTURE_BUDGET_EXCEEDED`, `TEXTURE_FORMAT_UNSUPPORTED`, `TEXTURE_ASSET_UNAVAILABLE`, `TEXTURE_COLOR_SPACE` (srgb for colour
  channels, linear for data maps, hdr only for the environment), `TEXTURE_IN_USE`.
- Commands (`commands/scene/`): `add_light` (sun / point / spot / area; without an intensity a light gives the default sun's
  3 W/m2 at its target), `add_camera`, `edit_light`, `edit_camera` (`set_camera` stays the viewport orbit), `render_view camera=<id>`
  (perspective through a camera entity). Lights do not change `render_view` shading: they feed the viewport and RV-M3.
- Host: `server/src/imageAssets/store.ts` (`LLULL_IMAGE_CACHE`), `GET /assets/image/<key>` for the renderer; the renderer runs without
  the store, so a `fileKey` import resyncs from the snapshot (sync rule).
- Viewport: physical materials with textures (stored or box-projected UVs), light glyphs + three.js lights (no light entity = the scene
  as before), camera frusta with "Look through camera", colour / sky / HDR environment.
- Left for later milestones: HDR backdrop through the post-processing chain and the real-GPU gate (RV-M4); glTF `KHR_lights_punctual`
  and camera export (RV-M6); OBJ `vt` / `vn` import (the importer welds vertices).

### RV-M3 — Path-traced render (closes G1 to G5, G12 to G14)

- New crate `solver/crates/llull-pathtrace` (Rust, wgpu compute with a CPU reference path), reached through its own host port (as
  built: CPU only, own SAH BVH; §5c). Instances traced without expansion.
- Command `render_realistic` (a new command; `render_view` stays the deterministic technical raster, so spec 09 keeps its promise
  for that command).
- Params: camera or viewpoint, size up to 8192 px (tiled), samples or target noise, bounces, denoise on / off, seed.
- Unidirectional path tracing with next-event estimation and multiple importance sampling; a GGX metal-roughness BSDF with coat and
  transmission; environment importance sampling.
- Output in scene-linear: OpenEXR and tone-mapped PNG (AgX-like view transform, documented curve).
- The result records sample count, seed, device and `deterministic: true | false` (PERF1 rule 4: no silent trade).
- Denoiser: a bundled open model run locally; off by default for reference renders. (As built: the à-trous filter; a learned model
  is optional later work, §5c.)

### 5b. RV-M3 wire contract (2026-11-28, fixed before the build)

`render_realistic` (core, `commands/render/realistic/`) builds a `PathTraceScene` and hands it to `ctx.pathTrace` (a `PathTracePort`,
synchronous like `ctx.raster`). The host port (`server/src/native/pathTracePort.ts`) writes one job folder and runs
`llull-compute pathtrace <folder>` (crate `solver/crates/llull-pathtrace`). Without the port the command refuses `NATIVE_TOOL_MISSING`.

Conventions: world = document frame, +Z up, lengths in document units; `unitMetres` converts them for light falloff. Colours are
scene-linear Rec.709 (TS converts `#rrggbb` sRGB to linear). Radiance unit: W / (m² sr); the default site sun is 3 W/m², so a white
Lambert plane facing it shows radiance 3/π ≈ 0.95 and exposure 0 EV maps radiance 1 near white.

Job folder:

- `job.json`: `{ kind: "pathtrace", version: 1, width, height (1..8192), samples (1..65536), targetNoise (null or relative error;
sampling stops early per tile once reached), maxBounces (0..64), seed (u32), denoise, engine ("cpu" | "gpu"), exr, png,
exposure (EV), maxSeconds, unitMetres, camera, meshes, materials, instanceCount, textures, lights, environment }`.
- `camera`: `{ position, forward, up (unit vec3), projection: "perspective" | "orthographic", fovY (radians, vertical),
orthoHeight (document units), apertureRadius (document units, 0 = pinhole), focusDistance (document units) }`.
- `meshes[i]`: `{ vertexOffset, vertexCount, indexOffset, indexCount }` into `positions.f32` (xyz), `normals.f32` (xyz, unit),
  `uvs.f32` (uv; always present, box-projected by TS where none are stored), `indices.u32` (mesh-local vertex indices).
- `instances.f64`: `instanceCount` rows of 14 little-endian f64: meshIndex, materialIndex, then the 3x4 local-to-world affine row-major
  (r00 r01 r02 tx r10 … tz; scale included). Instances are traced without expanding the mesh (two-level BVH).
- `materials[i]`: `{ baseColor [r,g,b], baseColorTexture, metalness, metalnessTexture, roughness, roughnessTexture, normalTexture,
normalScale, emission [r,g,b] (radiance, strength multiplied in), emissionTexture, transmission, transmissionTexture, ior, coat,
coatTexture, coatRoughness, metalnessChannel, roughnessChannel, transmissionChannel, coatChannel }`; each `*Texture` is a `textures`
  index or null (texture value × factor, glTF style); each `*Channel` (0 r, 1 g, 2 b, 3 a; absent = 0) is the channel that scalar map
  reads (glTF packs roughness in g, metalness in b of one image).
- `textures[i]`: `{ file: "tex-<i>.<png|jpg|hdr>", format: "png" | "jpeg" | "hdr", colorSpace: "srgb" | "linear" }`; sampled bilinear,
  repeat wrap, image row 0 at v = 1.
- `lights[]`: `{ type: "sun", direction (unit, toward the sun), irradiance [rgb] W/m², angularRadius }` ·
  `{ type: "point", position, power [rgb] W, radius }` · `{ type: "spot", position, direction (aim), power, radius, coneAngle (full),
blend }` · `{ type: "area", position (centre), uAxis, vAxis (full edge vectors), normal (emitting side), power }`; each with
  `castShadows`. Point power P gives intensity P/(4π) W/sr; an area light radiance P/(π A), A in m².
- `environment`: `{ type: "sky", turbidity, intensity, sunDirection }` (Preetham, scaled so its mean upper-hemisphere radiance is
  0.3 × intensity) · `{ type: "hdr", texture, rotation, intensity }` · `{ type: "color", color, intensity }` (uniform radiance
  color × intensity) · `{ type: "default" }` (uniform radiance 0.3, the reference raster's ambient). HDR lookup: world direction d
  turned by -rotation about +Z to (x, y, z); u = 0.5 + atan2(-y, x) / 2π, v = 0.5 + asin(z) / π (the viewport's orientation).

Outputs: `image.png` (8-bit sRGB after exposure and the AgX-like view transform, opaque), `beauty.exr` (scene-linear RGBA half, the
denoised beauty when `denoise`), `stats.json` `{ samples (mean per pixel), seed, device, deterministic, elapsedMs, noise, denoised,
triangles, instances, stoppedBy: "samples" | "noise" | "time" }`. `deterministic` is true only on the CPU path with no time stop.

### 5c. As built: RV-M3 and RV-M4 (2026-11-28)

RV-M3, command (`commands/render/realistic/`, toolset render): `render_realistic` builds the §5b scene. It includes every visible solid,
NURBS sheet and instance-array member. Identical solids, component children and array members share one mesh placed by instance rows;
nested instances pass their material / appearance on, and an array member without a material takes the array colour, as the viewport
draws it. Appearance is the entity override over the material, with textures read from `ctx.imageAssets`. Lights are the light entities,
else one 3 W/m² sun (site sun or the reference key light). The environment comes from `set_environment`; absent, a site context gives
the Preetham site sky, else uniform 0.3. The camera is a camera entity (with depth of field from `fStop`), a viewpoint, or a named /
custom view framed on the drawn geometry (perspective by default). An optional ground plane (albedo 0.18) is added.
Guards: 8,000,000 placed parts, 50,000,000 unique triangles (`RENDER_SCENE_TOO_LARGE`, checked before a buffer grows). Refusals:
`NATIVE_TOOL_MISSING`, `RENDER_SCENE_EMPTY`, `RENDER_NO_LIGHT`, `TEXTURE_ASSET_UNAVAILABLE`, the camera codes of render_view,
`RENDER_CAMERA_INVALID`, and the native job's own codes. Output: `data.files` render.png and render.exr; an EXR over 160 MiB goes to
the host export sink (`data.file`) or is left out with `RENDER_EXR_NOT_RETURNED`. Every result is marked `illustration: true`.
CLI `--save out.png | out.exr | dir/`.

RV-M3, native (`solver/crates/llull-pathtrace`, job `llull-compute pathtrace`, host port `server/src/native/pathTracePort.ts`). It
departs from §5 / §5b in these places:

- **BVH:** its own binned-SAH two-level BVH (a BLAS per mesh, a TLAS over instances). `llull-bvh` is a closest-point tree, unsuited to
  rays.
- **Diffuse weight:** (1 − F(cos i))(1 − F(cos o)), reciprocal and energy-conserving; the glTF (1 − F(wo·h)) gained ~1 % at
  grazing angles. Schlick f90 = min(1, 50 f0); transmission uses exact dielectric Fresnel, including total internal reflection.
- **Conventions fixed by the crate:**
  - **Bounces:** `maxBounces` counts scattering events (1 = direct light only).
  - **Pixel filter:** tent, radius 1 px.
  - **Sky:** baked to a 512 x 256 map without a sun disk (the sun light gives it); below the horizon it is 0.3 x the mirrored sky.
  - **Sun cone:** radiance E / (π sin² α).
  - **Spot light:** point-light normalisation with a smoothstep blend.
  - **Lights:** not seen by camera rays.
  - **Surfaces:** emission and the opaque lobes are two-sided.
  - **Unknown job fields:** ignored.
  - **`deterministic`:** means bit-identical on the same binary and platform.
- **Denoiser (decision 2026-11-28, amends §5):** the shipped denoiser is the edge-aware à-trous filter, guided by albedo / normal /
  depth and the per-pixel variance. It is deterministic, has no third-party binary, and is off by default; above 4096² pixels it is
  skipped with `PATHTRACE_DENOISE_SKIPPED`. The learned model of §5 is an optional later item, needing the owner's explicit go-ahead.
  The only offline source is Intel Open Image Denoise 1.4.3 (Apache-2.0): a prebuilt Linux library in PyPI's `oidn` wheel, which
  would be loaded through unsafe FFI.
- **Emissive triangles:** every (instance, triangle) whose material has non-zero `emission` is a light.
  - **Choice:** by power (luminance of factor x emission-texture mean x world area), from an alias table.
  - **Sampling:** uniform on the triangle's area, converted to solid angle with |cos| (emission is two-sided); shadow-tested like the
    other lights.
  - **MIS:** combined with BSDF hits by the power heuristic, through an O(1) instance -> first-emitter lookup.
  - **Cap:** 1,000,000 emissive triangles (`MAX_EMITTERS`); above it, emission is hit-only with warning `PATHTRACE_EMITTER_LIMIT`.
  - **Determinism:** unchanged on the CPU; scenes without emitters keep their random streams.
  - **Measured:** a 0.1 x 0.1 emitter at 16 spp gives RMSE 0.0018 with NEE against 0.6832 hit-only (GPU 0.0020 on lavapipe).
- **GPU** (crate feature `gpu`, in `llull-compute --features gpu`; `src/gpu/`): `engine: "gpu"` renders on wgpu compute. It uses the
  CPU's own BLAS / TLAS flattened into storage buffers, textures in a storage-buffer atlas (no binding limits), and a line-by-line WGSL
  port of the BSDF, lights, emissive triangles (rows appended to `objects`), environments, NEE + MIS and camera; denoise / AgX / EXR stay on the CPU path. Rendering is progressive in
  256² tiles, with submissions sized to ~100 ms so no dispatch trips a driver timeout. `maxSeconds` and `targetNoise` behave as on the
  CPU. `device` is the adapter name and `deterministic` is false (32-bit sampler hash, GPU rounding). It falls back to the CPU with
  `fallbackReason` "<cause>; rendered on the CPU" and `PATHTRACE_GPU_FALLBACK` when: there is no adapter or `LLULL_GPU=off`; there are
  fewer than 7 storage buffers per stage; a buffer is over the device limits; the BVH is deeper than 62; or there is a device / shader
  error. Verified on lavapipe (software Vulkan): furnace within 1 %, per-channel means within 0.3 % of the CPU, RMSE ratio GPU/CPU
  0.95-1.10 at equal spp. 256² at 64 spp: llvmpipe 7.5-9.5 s vs CPU 2.7-3.6 s. A real-GPU measurement is part of the human gate.

Validation as built:

- **V0:** crate `tests/gpu.rs` (feature gpu, run on lavapipe); unit + contract suites (`tests/unit/render/renderRealistic*.test.ts`, server `pathTraceNative.test.ts` with native runs).
- **V1:** crate tests `physics.rs` and `bsdf.rs`:
  - Lambert / metal / coat furnaces within 0.5 %;
  - an emitting closed box;
  - Lambert plane under sky, sun, point and area lights against closed forms within 1 %;
  - an HDR furnace;
  - reciprocity, pdf consistency, and albedo ≤ 1 + 1 % over 200 parameter sets.
- **V2:** `convergence.rs` (slopes −0.48 to −0.51 against a 16,384-spp reference split into two independent halves, not 65,536) and
  `determinism.rs` (same seed, 1 / 3 / 4 threads give identical EXR hashes).
- **V3** (`npm run render:reference`, docs/QUALITY_GATES.md "Render reference gate"): 10 scenes rendered by Blender 4.0 Cycles from the
  same job folder (`quality/render/cycles_from_job.py`), pinned by sha256 in `quality/render-reference.json`, compared by a
  luminance-weighted relative error, bias and HDR-FLIP. Radiometry factors are all 1 (sun, point, spot, area within 0.02 %).
  - **Bugs found and fixed:**
    - the diffuse and coat weights lost ~9 % per bounce;
    - rough dielectrics were 9–16 % dark;
    - refraction ignored the base colour.
  - **Fixes:** diffuse / coat weighted by the GGX directional albedo E (`albedo.rs`, tabulated) as (1 − E(μi))(1 − E(μo)) / (1 − Ē);
    refraction tinted by √ρ per interface.
  - **Bias against Cycles:** Cornell −24 % → +4.3 %; material balls −14 % → +0.1 %; plant −15 % → +1.8 %; HDR balls −17.7 % → −2.2 %.
  - **Residual:** llull's reciprocal diffuse is ~5 % brighter than Cycles' (1 − E(μo)) under near-normal direct light
    (textured-lights +7.4 %).
  - **Thresholds:** re-baselined after the fix and only lowered from here.
- **V4** (`npm run perf`, `server/tests/perf/renderRealistic.gate.ts`):
  - first image at 256², 16 spp: 0.6 s (budget 1 s);
  - 1,000,000 array members at 256², 4 spp: 4.8 s, native peak 268 MiB, host growth 280 MiB;
  - 8,000,001 parts refused in 7 ms (array members counted before any is placed);
  - 4 GiB of textures: `TEXTURE_BUDGET_EXCEEDED`.
- **V6** (`tests/production`, scenario `plant-rendered-views`): six rendered views plus a 12-frame turntable (frames at 30° steps;
  `render_realistic` has no animation), graded on the files: 5 of 6 criteria. `appearance-coverage` closed 2026-11-29 by appearance rules
  (`set_appearance_rule` / `remove_appearance_rule`, `AppearanceModel.rules`: a tag and / or name selector and a library appearance, document
  data, so they reach plugin-derived solids without editing them and survive regeneration and save / load).
  - **Precedence (every renderer):** entity override > first matching rule > instance look (on component children) > material. A rule
    never selects an instance entity: component children are matched by their own tags and names.
  - **Readers:** render_realistic, the USD export, the viewport and the appearance panel.
  - **Viewport batching:** a rule is a plant-batch bucket (`rule:<id>` material key: its colour, metalness, roughness; coat approximated),
    so rule-styled solids stay batched; only a rule appearance with image maps, emission or transmission takes the per-entity path.
    Sugar-factory stage 4: 5,872 plan instances, 2,499 → 2,521 prototype × material buckets with its 35 rules. Below plant scale a
    rule-styled solid is drawn by its own mesh; a component whose child a rule selects is not instanced.
  - **Not covered:** instance-array members in the viewport (the array renderer draws plain colours; render_realistic applies their
    rules); tiled links (the link override styles them, while untiled linked members and render_realistic follow the host's rules).
  - **Known issue since:** `turntable` (11 / 12, the end-on frame of the thin painted rack; PRODUCTION_GATE.md).
  - **Per-element alternative:** `set_element_appearance` (building plugin) stores `{ libraryId, color? }` on the element record
    (`elementIds` and / or `categories`, validated on load) and copies it onto every surface solid the element generates on each evaluation,
    so it survives regeneration, save / load and replay; assembly parts (platform / rack) keep it by part id. The V6 script uses rules.
- **V7** (human, real GPU): deferred to the VIS-HUMAN queue (decision 2026-11-28), like the earlier viewport milestones. RV-M3 and
  RV-M4 are done pending that sign-off; the checklist is below.

Measured (4-core container, release):

- 256² at 64 spp, 10,242 triangles: 5.7 s.
- 8192² at 1 spp: 414 MB peak, 38 s.
- 4096² with the denoiser: 1.16 GB peak before RV-M3-FU (whole-image Guide / colour / variance / ping-pong buffers, computed 1.17 GB);
  0.63 GB after (measured VmHWM 627 MB, computed 621 MB, `tests/denoise_memory.rs`; `denoise::peak_bytes` < 1 GiB is unit-tested). The filter now
  runs in 1024² blocks widened by a 62 px halo (2 · (1+2+4+8+16), the filter's dependency radius), the filtered beauty replacing the input at
  the end: output bit-identical to the whole-image run (tested on 5 sizes x 5 block sizes incl. non-multiples and edges), thread-count independent. The halos cost about 19 % extra filter work at 4096² (4 x 4 blocks, 1148² filtered per 1024² kept).

Host caveat (owner decision): the port is synchronous (§5b). In the desktop backend a long render blocks the backend event loop, and
with it live sync and `--app` commands, for up to `maxSeconds` plus five minutes. Prefer the CLI on a document file for long renders.
A worker-based backend execute is the fix if this matters.

RV-M4 (`src/ui/viewport/3d/instanceArray/`, effects chain):

- **HDR backdrop:** the HDR environment is the backdrop with the post-processing chain on. `HighQualityEffects` keeps a texture
  background, so it is tone-mapped with the scene; GTAO's normal / depth pass hides it.
- **Instance arrays:** members are drawn as InstancedMeshes per (child solid x LOD tier), straight from the packed table, with
  typed-array frustum / pixel culling and the `componentLod` thresholds.
  - Cap: at most 1,500,000 members drawn per array; the surplus is warned on the console.
  - Picking: reports `instanceMemberId(arrayId, index)`.
  - As built (RV-M4-FU, 2026-11-29): a member is selected by its reference string `<arrayId>#<index>` in the same `CadDocument.selection`
    (`string[]`, so every reader keeps working; an entity id can never take that form, load refuses it). `set_selection` accepts a
    reference when the array exists and index < count, drops and names the rest; load keeps a valid one in `selection` and refuses a stale
    one like any dangling id. Tools that resolve ids through `doc.entities` skip references (they are not entities). A click selects the
    member (shift / ctrl toggles), the viewport tints selected (warm) and hovered (light) members through the tier mesh's `instanceColor`.
  - As built (VIS1-3, 2026-11-29): `delete_entities` and `move_entities` accept member references (delete tombstones the member in
    `InstanceArray.omitted`; move detaches it into an `instance` entity, moves that, and the selection now holds the new instance id); the UI
    Delete / arrow move dispatch them with the refs (members of a locked layer are skipped). `detach_array_instances` promotes members explicitly.
    Other member indices never shift (tombstones, not re-packing), so refs in step params and review stay valid across replay; `duplicate_entities` (VIS1-CLI) copies a member into a new `instance`
    (array unchanged, UI Duplicate passes refs); `rotate` and the other entity tools still ignore members. Design and the reader list: VIS1 Next steps 3.
  - Nested instances in an array component: the viewport bakes them into solids of the component frame (`componentSolids`, depth 8, the
    nested instance's material filling solids without one); `render_realistic` and USD export already recursed; bounds and `planScene`
    count one member per array slot as before.
  - Left: member references in `measure_bounding_box useSelection`, delete and transform tools are ignored, not applied; real-GPU check of the tint.
  - Hover / pick at any array size (RV-M4-FU): `arrayPickIndex` keeps one sphere-box BVH (`instanceBvh`) per array transform table + radius
    (new record = new index), queried per pointer ray and checked against the linear scan (identical slots; omitted / culled members are
    not in a tier's list). Arrays under 2,048 members scan linearly; up to 150,000 the BVH is built on the first ray; above, in the plant
    BVH worker (else a deferred task) while picks answer nothing and the status line says whole-array selection until ready. Measured
    (node, shared CI box): build 100k 110-285 ms, 1M 2.3-2.8 s; ray query 0.11-0.24 ms at both sizes.
- **Real-GPU human gate (VIS-HUMAN, G24):** not run; no GPU or Electron in the build container. Record GPU, driver, resolution and
  quality tier. Checks:
  1. Plant-scale document (≥ 1,500 solids, site sun), quality High.
  2. Cascaded shadows: no seams, popping or acne while orbiting / dollying or moving the sun; ≥ 30 fps.
  3. Impostor / LOD transitions: no flicker at the hysteresis points; billboards right from every azimuth; nothing blinks out at the
     screen edge.
  4. HDR environment with edges + GTAO on: the backdrop shows the HDR and matches the lighting; rotation and intensity move both
     together. No grey look against a standard-tier render, and no halo at silhouettes. Switching back restores the palette.
  5. A ~4,000,000-member instance array: interactive orbit; right positions and colours; far members turn into boxes and then drop
     out; hiding the layer hides them; a click does not crash.
  6. `render_realistic` of the same view next to the viewport: same light direction, backdrop, colours and shadow placement.

### RV-M4 — Viewport realism (closes G16, G24, part of G9)

- HDR environment files in the viewport; instance-array members drawn through the existing batch renderer.
- Human gate on a real GPU for cascaded shadows, impostors and the new environment (VIS-HUMAN).

### RV-M5 — Scene assembly and scale (closes G15, G17)

- External references: `link_document` places another `.llull` file as a read-only component with overrides for placement,
  visibility and appearance; guarded like plugin-derived geometry (L8).
- Tiled mesh streaming for a linked document, reusing the octree and store design of `llull-cloud`.

### RV-M6 — Exchange (closes G18, G19)

- `export_usd` / `import_usd`: hierarchy, instances as scene-graph instances, UsdPreviewSurface materials with textures.
- glTF import: full metal-roughness materials with textures, hierarchy kept, Draco and meshopt decoded.

### 5d. RV-M5 / RV-M6 wire contract (2026-11-28, fixed before the build)

**Ports** (core, injected like `ctx.pathTrace`; hosts install them when `llull-compute` exists):

- `ctx.meshCodec` (`geometry/meshCodec.ts`): `decode({ meshopt[], draco[] })`, one call per imported file. Native job
  `llull-compute meshcodec <folder>`: `job.json` `{ version: 1, meshopt: [{ file, count, byteStride, mode, filter }], draco: [{ file,
attributes: { SEMANTIC: uniqueId } }] }` + one input file per request; outputs `meshopt-<i>.bin` (exactly `count * byteStride` bytes,
  filter applied, the layout the buffer view declares) and `draco-<i>.bin` (`u32 indexCount, u32 attributeCount`, the u32 indices, then per
  attribute in ascending semantic order `u32 nameLength, name utf8, u32 components, u32 vertexCount, f32 values`). Crate
  `solver/crates/llull-meshcodec` (Draco: `draco-core`; meshopt: pure Rust decoder; both bounded: 2,000,000 triangles and 64 MiB per request,
  `MESH_CODEC_LIMIT`; a bad stream is `MESH_CODEC_CORRUPT`, never a panic).
- `ctx.meshTiles` (`geometry/meshTiles.ts`): `build({ positions, indices, colors, maxTrianglesPerTile })` -> `MeshTileSetRef`. Native job
  `llull-compute meshtiles <folder>`: inputs `job.json` `{ version: 1, maxTrianglesPerTile, store }`, `positions.f32`, `indices.u32`,
  `colors.u32`, optional `members.u32` (one u32 member id per input triangle; §5f); writes the tile set into the tile store `<LLULL_TILE_CACHE, default ~/.llull/cache/tiles>/<key>/`: `manifest.json`
  `{ version: 1, key, triangles, bounds, rootError, members?: true, tiles: [{ id, level, parent, children, bounds, geometricError, triangles, file }] }` and one
  `<id>.bin` per tile (`"LLMT"`, u32 version 1, u32 vertexCount, u32 triangleCount, f32 positions, u32 indices, u8 sRGB rgb per vertex; version 2 adds a
  u32 member id per vertex after the colours, §5f).
  Octree split until a leaf holds at most `maxTrianglesPerTile` (default 65,536) triangles (leaves are the input triangles, clipped by
  centroid, never re-meshed); each inner tile is its children merged and decimated to the budget (`llull-meshops` decimation),
  `geometricError` = its measured one-sided Hausdorff distance to the input. Key = sha256 of the canonical input + options, so a rebuild is a
  cache hit. Crate `solver/crates/llull-meshtile`. Served by the backend at `GET /assets/mesh-tiles/<key>/manifest.json` and
  `GET /assets/mesh-tiles/<key>/<id>.bin`.

**RV-M5 model** (`model/documentLink.ts`): `CadDocument.links?: Record<id, DocumentLink>` + `linkOrder`; `DocumentLink { id, name,
source: { path, key (sha256 of the file), units, entities, triangles }, componentId, instanceId, overrides: { visible, appearance?,
hiddenEntityIds? }, tiles?: MeshTileSetRef }`; `Component.linkId`. Placement is the instance entity's own transform (one source of
truth). Commands (`commands/link/`): `link_document` (fileKey of the mesh asset store file, or text; the CLI `file=` fills it), `refresh_link`,
`set_link_override`, `unlink_document`, `embed_link` (the snapshot becomes an ordinary editable component), `list_links`. A core derivation
guard refuses any other command that edits a linked component, its members or a link record (`LINK_READ_ONLY`). A link of more than
`LINK_TILE_THRESHOLD` (200,000) triangles is tiled through `ctx.meshTiles` (without the port it links untiled with warning
`LINK_UNTILED`); the viewport then streams the tiles of that instance by screen-space error instead of drawing the members.

**RV-M6**: `import_gltf` keeps materials (metal-roughness factors and textures, emissive + `KHR_materials_emissive_strength`,
`KHR_materials_transmission`, `KHR_materials_ior`, `KHR_materials_clearcoat`, `KHR_texture_transform` offset / scale) as document
appearances, embedded images as textures (`ctx.imageAssets`; without it the factors stay and `GLTF_TEXTURES_SKIPPED` warns), `TEXCOORD_0`
and `NORMAL` into `MeshData.uvs` / `normals`, normalized and quantized accessors (`KHR_mesh_quantization`), Draco and meshopt through
`ctx.meshCodec` (without it `GLTF_DECODER_MISSING`), and the node hierarchy (`hierarchy: 'keep'` default: one entity group per named parent
node; `'flatten'` = the old behaviour). `export_usd` (`format: usda | usdz`): one `Xform` per entity, components as `instanceable` prototypes
referenced by their instances (instance arrays as `PointInstancer`), `UsdPreviewSurface` materials with `UsdUVTexture` textures (usdz
packs them), `metersPerUnit` and `upAxis = "Z"`, lights (`UsdLux`) and cameras. `import_usd` reads usda and usdz (with a usda root layer)
back into the same model; a binary crate file is refused with `USD_BINARY_UNSUPPORTED` (remediation: `usdcat in.usdc -o out.usda`).
V5: `usdchecker` (pip `usd-core`) on exports and the Khronos glTF validator where installed (gate tests skip with a note otherwise),
round trip of instances, hierarchy and appearance, and a pinned sample corpus (sha256) with Draco and meshopt files.

### 5e. As built: RV-M6 exchange (2026-11-28)

- `import_gltf` (`commands/exchange/gltf*.ts`, shared `importBuild.ts`, `exchangeTextures.ts`): materials become `BaseEntity.appearance` (identical materials share one
  object; no document `Material` is created, mass is untouched). glTF packs roughness in G and metalness in B of ONE `metallicRoughnessTexture`, so both channels point
  at the same linear texture with `ScalarChannel.channel` `'g'` / `'b'` (new optional field, default `r`; transmission and clearcoat read R). `KHR_texture_transform`
  (offset, rotation, scale) is baked into the stored UVs (an appearance has one texture space); v is flipped on import (llull: image row 0 at v = 1). Images use the
  `import_texture` limits (`appearance/textureBytes.ts`); a skipped one warns `GLTF_TEXTURES_SKIPPED` in `data.warnings` and the summary. Quantized (BYTE / SHORT,
  normalized or not) and sparse accessors; `EXT_` / `KHR_meshopt_compression` (the `COLOR` filter views are not decoded: vertex colours are not imported) and
  `KHR_draco_mesh_compression` through ONE `ctx.meshCodec.decode` call (`GLTF_DECODER_MISSING` without the port; the codec's code otherwise). `hierarchy: keep` = an
  `EntityGroup` per named node with at least 2 entities below it; groups do not nest in the model (`memberIds` are entities), so a parent group holds its descendants'
  entities too (nesting = member overlap). `KHR_lights_punctual` lights and perspective cameras become light / camera entities.
- `export_usd` / `import_usd` (`commands/exchange/exportUsd.ts`, `importUsd.ts`, `usd/`): `/Root` (defaultPrim) holds one Xform per entity (`translate`, `rotateZYX` =
  llull's Euler XYZ, `scale`), group Xforms, `/Root/Prototypes` (invisible) with one Xform per component referenced by `instanceable` instance prims, PointInstancer for
  instance arrays (`orientations` quath + `orientationsf`), `/Root/Materials` (UsdPreviewSurface; `llull:transmission` / `llull:emissionStrength` custom attributes
  carry what the schema has no input for). usdz = store-only zip, 64-byte aligned (`lib/zip.ts` `alignment`). The importer parses a bounded usda subset
  (`usd/usdaParser.ts`), composes internal references, reads xform ops, meshes, UsdPreviewSurface, UsdLux, cameras; limits and codes `USD_*`. Faces are triangulated in their Newell best-fit plane (`usd/usdFaceTriangles.ts`):
  a strictly convex face is fanned, a concave one or one with collinear runs is ear-clipped by `lib/triangulate` (per-vertex / per-corner normals and `st` follow the new
  triangles); a zero-area face is skipped (`USD_DEGENERATE_FACE`), a self-intersecting one fanned (`USD_FACE_FAN_FALLBACK`). A PointInstancer becomes instance arrays
  (`ScenePlan.arrays`, `importBuild.ts`): one packed array per (prototype, scale) with every point's position and Euler rotation, named after the prim (`_0`, `_1` when
  split), `invisibleIds` skipped (`USD_INVISIBLE_POINTS_SKIPPED`); a mirrored / sheared point is baked to meshes, a zero-scale one counted skipped, scale variants past 64
  per instancer stay instance entities; export_usd -> import_usd keeps the array (count, transforms). `draco-core` 2.3.3 (Apache-2.0) is in `THIRD_PARTY_DATA/NOTICE.md`
  with its licence text (`LICENSE-draco-core-Apache-2.0.txt`).
- V5: `tests/unit/usd/usdchecker.test.ts` runs `usdchecker` when present (`LLULL_USDCHECKER`, or `LLULL_USDCHECKER_PYTHON` with pip `usd-core` <= 25.11 and
  `tests/helpers/usdchecker.py`; newer wheels dropped the compliance checker); the pinned glTF samples are `quality/corpus.json` entries with gate `gltf-import`
  (`tests/unit/importGltfCorpus.test.ts`; Draco and meshopt run against the native `llull-compute meshcodec`).

### 5f. As built: RV-M5 scene assembly (2026-11-28)

- Model `model/documentLink.ts` (`DocumentLink`, `LINK_TILE_THRESHOLD` 200,000), `model/meshTileSet.ts`; commands `commands/link/`
  (`link_document`, `refresh_link`, `set_link_override`, `unlink_document`, `embed_link`, `list_links`; toolset assembly). The snapshot keeps
  the source's 3D entities and NURBS sheets (2D, curves, lights, cameras stay in the source), on the default layer without `materialId` /
  `appearance`; components reached through instances are copied as `<main>.<sourceComp>` with the same `linkId` (a linked source is
  flattened: no link chains); instance arrays of the source are skipped (counted in the summary). Geometry stays in source units; the
  instance scale converts units. The appearance override is a full `Appearance` (library id + optional colour) kept on the link record.
- Limits: `LINK_MAX_TRIANGLES` 20,000,000 and `LINK_MAX_LEAVES` 100,000 (provisional) refuse `LINK_LIMIT`; the triangle count is what the
  asset store / display meshes hold, never the source's claimed `asset.triangles`. Other codes: `LINK_NOT_FOUND`, `LINK_SOURCE_INVALID`,
  `LINK_SOURCE_UNAVAILABLE`, `LINK_PARAM_INVALID`, `LINK_IN_USE`; warnings `LINK_UNTILED`, `LINK_ASSET_LOD_ONLY`.
- Guard `LINK_READ_ONLY` (`commands/derivationGuards.ts`, the core guard list ahead of plugin guards at both call sites): any other command
  that edits a linked component, its members, a link record, adds a component claiming a `linkId`, or deletes / re-points the link instance
  is refused; moving the instance is allowed. `build_project` is judged per link on the final document. History meta-commands and replay
  are exempt.
- Native: `solver/crates/llull-meshtile` (`llull-compute meshtiles`, octree + `llull-meshops` decimation with a vertex-clustering fallback,
  sampled two-sided error, raised for a part that vanished from a tile to `max(size, centre distance + size / 2)` (RV-M56-FU),
  deterministic; 1M triangles in ~4.5 s release, +5 % over the one-sided error) and `llull-meshcodec` (`draco-core` =2.3.3,
  `meshopt-pure` =1.3.0 without SIMD); host ports `server/src/native/meshTilePort.ts`, `meshCodecPort.ts`; route `GET /assets/mesh-tiles/<key>/<file>`; CLI
  `file=` fills `fileKey` (mesh asset store) for `link_document` / `refresh_link` when neither `fileKey` nor `text` is given.
- Viewport (`src/ui/viewport/3d/links/`, `panels/LinkedDocumentsSection.tsx`): overrides (visible, appearance, hidden members); tiled links
  stream by screen-space error (refine above 2 px), frustum-culled, 6 concurrent fetches, 256 MiB LRU per tile set, parents kept until all
  in-frustum children are loaded; appearance over tiles replaces vertex colours (tiles have no UVs). `ScalarChannel.channel` is honoured
  by the viewport (shader swizzle) and the path tracer (`*Channel` fields, §5b).
- VIS-HUMAN (real GPU, not run here): link a model above 200k triangles — streams coarse to fine with no holes, smooth orbit / zoom, a click
  selects the instance, hide and appearance override work, vertex colours match the source; import a glTF with a packed metal-roughness
  texture and an `r`-channel roughness map and check the shading in the viewport and in `render_realistic`.
- Per-member hiding on tiled links (RV-M56-FU, 2026-11-30). Wire: an optional job file `members.u32` (one u32 member id per input triangle,
  the key hashes it only when present, so a job without members keeps its old key); `MeshTileBuildInput.members`, filled by `link_document` /
  `refresh_link` with the position of the source entity in the main component's `order` (nested instances count as their top-level entry).
  Tiles of such a set are version 2 (`tile.rs`): vertices are split per (position, colour, member) and a u32 member per vertex follows the
  colours; a tile without members is still written as version 1, byte-identical to before, and a reader that finds no channel treats the
  tile as one not-hideable member. An inner tile takes the member of the nearest input triangle for each of its triangles, exactly like its
  colour (a coarse triangle that straddles two members shows as the nearer one; the tile at full resolution is exact), and a triangle no input
  triangle reached carries `0xffffffff` (never hidden). `manifest.json` / `result.json` get `members: true` (absent otherwise), the document's
  `MeshTileSetRef.memberChannel`. Viewport: `links/tileMembers.ts` (pure: hidden entity ids to member ids, triangle compaction) and
  `tileMemberMesh.ts` (writes the compacted index list in place into the tile's one full-capacity index attribute, `needsUpdate` + `drawRange`, so no GPU buffer is replaced per toggle, and rebuilds the BVH over the draw range; only drawn tiles whose applied hidden set differs are touched, at most 2 BVH rebuilds (~23 ms per 65k-triangle tile) per frame, the frame loop stays dirty until all have applied; a tile that has nothing to hide only updates its key. Chosen over a per-vertex flag + shader discard + raycast filter because it keeps the draw cost proportional to what is shown and reuses the BVH raycast; the extra full-index copy kept once a tile is hidden into is not counted in the LRU bytes), driven
  by the same document state as untiled links, `overrides.hiddenEntityIds` via `set_link_override`; the Members list shows its eyes for a tile
  set with the channel. A tile set built before the channel (no `memberChannel`) keeps the read-only hint until `refresh_link` rebuilds it.
  Not built: tint / isolate of a tiled member (the Members list has neither for untiled links either).
- VIS-HUMAN (RV-M56-FU, real GPU, not run here): link a model above 200k triangles made of several named entities (a fresh link or after
  `refresh_link`), open its Members list: every member has an eye; hide one: its triangles vanish from every level of detail while the others
  stay, orbit / zoom to force a refinement and no hidden part reappears; a click through the hidden part hits what is behind it; show it again;
  hide all members (nothing drawn, no error); undo / redo follow; an old link without a refresh shows the read-only hint.
- Built since: exploded views on tiled links (the instance's exploded offset moves the tile group); floating origin on tiled links (the tile group sits under the render-origin group, tile vertices are rebased to their bbox centre in float64, `links/tileTransform.ts`); the panel's
  "Link document…" / "Refresh" upload files above 1 MiB (up to 32 MiB) through `POST /assets/file` and send `fileKey` (smaller files and
  local mode keep `text`); per-member hiding from the panel (RV-M4-FU: a Members list per link with an eye each, `set_link_override
hiddenEntityIds`; not for tiled links), two-sided tile error with a vanished-part bound (native bullet above), USD concave polygons,
  PointInstancer import as instance arrays, `draco-core` licence text (§5e).

### RV-M7 — Digital-twin data (closes G22, G23)

- `bind_data_source` (a local file or a local broker; no cloud), `set_tag_binding`, `colour_by_live_value`, a small local
  time-series store with `replay_time_range`.
- EPSG coordinate reference systems for the site context.

### RV-M8 — Motion (closes G20, G21)

- Keyframes on placement, camera and light properties: `add_keyframe`, `render_animation source=keyframes`.
- `scatter_on_surface` for dressing a site (deterministic from a seed).

### 5g. RV-M7 / RV-M8 wire contract (2026-11-28, fixed before the build)

**RV-M7 time-series port** (core, injected like `ctx.imageAssets`; `geometry/timeSeries.ts`): `ctx.timeSeries: TimeSeriesPort | null` with
`write(samples: SeriesSamples): string` (idempotent content-addressed cache write, key = sha256 of the encoded bytes, so a replay recomputes the
same key and the command stays pure), `read(key): SeriesSamples | null`, `live(sourceId): SeriesSamples | null` (the host's ring buffer of a
broker source; null when not connected). `SeriesSamples = { tags: [{ tag, t: Float64Array (epoch ms, ascending, finite), v: Float64Array (finite) }] }`.
Encoding `lib/seriesCodec.ts`: `"LLTS"`, u32 version 1, u32 tagCount, per tag (ascending by tag) `u32 nameLength, name utf8, u32 n, f64 t[n],
f64 v[n]`, little endian. Host store `<LLULL_SERIES_CACHE, default ~/.llull/cache/series>/<key>.llts`. Without the port every command that
needs samples refuses `TWIN_STORE_UNAVAILABLE`.

**RV-M7 model** (`model/twin.ts`, `CadDocument.twin?`): `{ sources: Record<id, DataSource>, bindings: Record<id, TagBinding>, colourMaps:
Record<id, LiveColourMap>, activeColourMapId?, playback? }`.

- `DataSource { id, name, kind: 'file' | 'broker', format: 'csv' | 'jsonl', columns: { time, tag?, value? } (long format; without `tag` a
wide CSV: every other numeric column is a tag), path? (provenance only), broker?: { host: 'localhost' | '127.0.0.1' | '::1', port, topics[],
payload: 'number' | 'json' }, batches: string[] (series store keys; file sources and frozen broker snapshots), tags: [{ tag, count, fromMs,
toMs, min, max }] }`. Times are ISO-8601 with an explicit offset or epoch milliseconds (`TWIN_TIME_INVALID` otherwise; never the host clock).
- `TagBinding { id, sourceId, tag, entityIds[], scale?, offset? }` (value = raw \* scale + offset).
- `LiveColourMap { id, name, bindingIds? (all when absent), stops: [{ value, colour }] (ascending, 2..16) | preset: 'viridis' | 'thermal' |
'diverging' with min / max, interpolation: 'sample_hold' | 'linear', staleAfterS?, staleColour, noDataColour }`.
- `playback? { fromMs, toMs, atMs, speed }`: replay mode; absent = live mode (latest sample).
- Commands (`commands/twin/`, toolset review): `bind_data_source` (text, or the CLI `file=` reads it; up to 32 MiB / 5,000,000 samples,
  `TWIN_LIMIT`; parse errors `TWIN_PARSE` with line), `refresh_data_source`, `remove_data_source` (`TWIN_IN_USE` when bound unless
  `force`), `set_tag_binding` (explicit `entityIds`, or `byProperty` (default `tag`) matches entity property bags through `ctx.properties`;
  `TWIN_TAG_UNKNOWN`), `remove_tag_binding`, `colour_by_live_value` (adds + activates a map), `clear_live_colours`, `replay_time_range`,
  `clear_replay`, `snapshot_live_data` (freezes a broker source's live buffer into a batch), read-only `list_data_sources`, `query_data`
  (samples + stats, at most `maxPoints` by min / max bucketing), `sample_live_values` (per bound entity: value, sample time, stale flag, colour,
  at `at` or the playback head or the latest sample). Broker host not local = `TWIN_BROKER_NOT_LOCAL` (AF-41: no cloud).
- Render: `render_view` / `render_realistic` / `render_animation` paint the active map (`geometry/liveColours.ts` `documentWithLiveColours`,
  colour override on the bound entities, appearance cleared for them) at `dataTime` (new optional param) or the playback head;
  `render_animation source: { kind: 'replay', from?, to?, duration }` maps video time linearly to data time.
- Host: series store, the broker bridge (MQTT 3.1.1 subscriber, QoS 0 / 1, local hosts only, ring buffer 24 h or 1,000,000 samples per source),
  port install, CLI `file=` → `text`. Viewport: polls `sample_live_values` (1 Hz live, every frame while scrubbing), a Data panel (sources,
  bindings, colour map legend, replay scrubber).

**RV-M7 coordinate reference systems** (`lib/crs/`, pure TS: the command layer needs them synchronously; decision in §5h): bundled offline
subset of EPSG — 4326, 4258, 3857, UTM WGS 84 (32601-32660, 32701-32760), ETRS89 UTM (25828-25838), 2154, 3812, 31370, 27700, 28992, 2056,
3035, 2193, 3006 — with the methods transverse Mercator (Krüger 6th order), Lambert conic conformal 1SP / 2SP (incl. Belgium variant), oblique
stereographic, Swiss oblique Mercator, Lambert azimuthal equal area, Popular Visualisation Pseudo-Mercator, and a 7-parameter Helmert datum
shift (each CRS states its accuracy; WGS 84 and ETRS89 are treated as equal, about 1 m). `SiteContext.crs? { epsg, originGrid [E, N],
originHeight, gridRotationDeg, scaleMode: 'grid' | 'ground' }`. Commands: `set_site_crs` (origin from `origin`, else projected from the site
latitude / longitude; `gridRotationDeg` defaults from the north angle and the meridian convergence; `CRS_UNKNOWN`, `CRS_OUT_OF_AREA`),
`clear_site_crs`, read-only `list_crs`, `convert_coordinates` (`model` | `geographic` | `epsg:<n>` both ways). V: EPSG Guidance Note 7-2 worked
examples and a pinned pyproj fixture, within 1 mm for projections and the stated accuracy for datum shifts; round trips within 1e-6 m.

**RV-M8 keyframes** (`model/keyframes.ts`, `CadDocument.keyframes?: Record<trackId, KeyframeTrack>`): `KeyframeTrack { id, targetId
(entity, group, light or camera entity), property, keys: [{ t (s, >= 0, strictly ascending), value: number | Vec3 | '#rrggbb', interpolation:
'linear' | 'step' | 'ease' }] }`, one track per (target, property). Properties: `position`, `rotation` (Euler XYZ radians, component-wise, so
720 degree spins work), `scale` (instances), `color`; lights `intensity`, `lightColor`, `coneAngle`; cameras `focalLength`, `focusDistance`,
`fStop`. Commands (`commands/keyframes/`, toolset motion): `add_keyframe` (value defaults to the target's current value; same time replaces),
`remove_keyframe`, `clear_keyframes`, read-only `list_keyframes`. Pose `geometry/keyframePose.ts` `documentAtKeyframes(doc, t)` (pure, used by
the viewport player and the renderer); before the first key the first value holds, after the last the last. `render_animation source: {
kind: 'keyframes', duration? (default last key time) }`, and `camera.cameraId` (a camera entity, its animated pose and lens each frame) for
every source. Codes `KEY_TARGET_UNKNOWN`, `KEY_PROPERTY_INVALID`, `KEY_VALUE_INVALID`, `MOV_NO_MOTION` (no track).

**RV-M8 scatter** (`commands/scatter/scatterOnSurface.ts`, toolset assembly): `scatter_on_surface { surfaceIds (meshed 3D entities),
componentId, count | density (per square document unit), seed, minDistance?, scaleRange? [min, max], scaleBuckets? (1..8, default 4 when a
range is given), rotation: 'random_z' | 'align_normal' | 'none', maxSlopeDeg?, layerId? }` → one instance array per scale bucket (the packed
format has one scale per array). Area-weighted triangle sampling in world space from a seeded generator (`lib/seededRandom.ts`, xoshiro128\*\*),
Poisson-disk rejection on a hash grid when `minDistance` is set; same inputs give bit-identical arrays. Limits: `MAX_ARRAY_INSTANCES`;
`SCATTER_NO_SURFACE`, `SCATTER_COMPONENT_UNKNOWN`, `SCATTER_LIMIT`, `SCATTER_UNDERFILLED` (warning: fewer points than asked after rejection).

### 5h. As built: RV-M7 and RV-M8 (2026-11-28)

- Twin data (`commands/twin/`, toolset review; `model/twin.ts`, `geometry/{timeSeries,twinValues,liveColours}.ts`, `lib/{seriesCodec,dataTime}.ts`): the
  13 commands of §5g. `bind_data_source` / `refresh_data_source` take `text` (inline, at most 1 MiB) or `fileKey` (raw bytes in the mesh asset store,
  at most 32 MiB; the CLI `file=` fills it) and record only the stored series key (`batch`) in the feature step, so a replay never re-parses and the
  saved file holds keys and per-tag statistics only; `snapshot_live_data` records the frozen key the same way. Extra codes beyond §5g:
  `TWIN_SOURCE_UNKNOWN`, `TWIN_SOURCE_KIND`, `TWIN_BINDING_UNKNOWN`, `TWIN_ENTITY_UNKNOWN`, `TWIN_NO_MATCH`, `TWIN_NO_LIVE_DATA`, `TWIN_NO_DATA`,
  `TWIN_MAP_INVALID`, `TWIN_MAP_UNKNOWN`, `TWIN_NO_BINDINGS`, `TWIN_ID_INVALID`, `TWIN_ID_EXISTS`, `TWIN_PARAMS_INVALID`, `TWIN_ASSET_UNAVAILABLE`,
  `TWIN_NO_COLOUR_MAP`. Load bounds: 10,000 batches per source, 100,000 entities per binding. In live mode (no read time) "stale" is judged against
  the newest sample of the tags read (no wall clock in a command). `render_view`, `render_realistic` and `render_animation` (every source, new
  `dataTime`) paint the active map; with a map but no series store they draw normal colours and warn `TWIN_STORE_UNAVAILABLE`; a painted
  over-budget `render_view` still routes like an unpainted one. The replay film maps its last frame to `to`.
- Host: `server/src/series/` (store `LLULL_SERIES_CACHE`, MQTT 3.1.1 subscriber over `node:net` with QoS 0 / 1, wildcards, keepalive, reconnect,
  1 MiB packet cap, local hosts only, ring buffer 24 h / 1,000,000 samples; reconciled with the live document after every applied command). The
  one-shot CLI installs the store only (no broker). `live(id)` keeps the buffer while a broker reconnects.
- CRS (`lib/crs/`, `commands/document/{siteCrs,convertCoordinates}.ts`, toolset core): `set_site_crs`, `clear_site_crs`, `list_crs`,
  `convert_coordinates`. `set_site_crs` needs a site context (codes `CRS_NO_SITE`, `CRS_NOT_PROJECTED` for 4326 / 4258, `CRS_NOT_SET`,
  `CRS_POINT_INVALID` beyond §5g); `set_site_context` keeps an existing `crs` (it is not re-projected when latitude / longitude change).
  Geographic points are `[longitude, latitude, height]`. `gridRotationDeg` default = north angle − meridian convergence (checked numerically at
  Vienna, UTM 33N). Validation: GN 7-2 worked examples; pinned pyproj 3.7.1 / PROJ 9.5.1 fixture (`tests/fixtures/crs/`): same-datum projections
  below 0.001 mm, through the EPSG Helmert operations 1314 / 4833 / 15929 / 1676 at most 1.3 mm against pyproj with the same operation; round
  trips at most 5e-9 m. The stated datum accuracies (1 to 2 m) are reported by `list_crs` / `convert_coordinates`.
- Keyframes (`commands/keyframes/`, `geometry/keyframePose.ts`, toolset assembly: no `motion` toolset exists): extra code `KEY_LIMIT` (1,000 keys
  per track, 2,000 tracks). Group `position` / `rotation` are offsets applied after the members' own tracks (rotation about the members' centroid).
  Tracks of a deleted entity are kept, ignored by evaluation and flagged `dangling` (`render_animation` warns `MOV_KEYFRAMES_DANGLING`);
  `create_component` does not retarget tracks of the entities it moves (they go dangling). A keyframes render counts any changing track
  (colour, scale, light, lens) as motion; a still source with an untracked `cameraId` refuses `MOV_NO_MOTION`.
- Scatter (`commands/scatter/`, `lib/seededRandom.ts`): `rotation` default `random_z`; buckets at the middle of each scale slice, empty buckets give
  no array; Poisson rejection capped at 3,000,000 candidate draws (then `SCATTER_UNDERFILLED`); `maxSlopeDeg` 0..90; extra code
  `SCATTER_PARAMS_INVALID`.
- UI: Data sidebar tab (`src/ui/panels/twin/`: sources, bindings, colour map + legend, live / replay with a scrubber whose head is UI state, one
  `replay_time_range` when a scrub ends), live colours as the top tint layer (`src/ui/viewport/3d/twin/LiveColourSync.tsx`, `sample_live_values`
  over the backend at 1 Hz or on scrub, only while connected), keyframe player and timeline strip (Key / Delete key), scatter through the generic
  palette form (surfaces pre-filled from the selection, component suggestions).
- Follow-ups closed (RV-M78-FU, 2026-11-29): the viewport player drives keyed light `intensity` / `lightColor` / `coneAngle` and camera
  `focalLength` (published at 10 Hz while playing, exact on pause / seek; poses every frame); clips compose over keyframes
  (`geometry/motionPose.ts` `documentAtMotion`, used by the viewport rule and by `render_animation` clips / keyframes sources); the Data panel
  uploads files of 1 to 32 MiB through `POST /assets/file` (token, raw octet-stream, 413 above 32 MiB, async atomic write, total budget
  `LLULL_FILE_ASSET_BUDGET_BYTES` default 2 GiB refused 507 `ASSET_BUDGET_EXCEEDED`) and binds by `fileKey`; `create_component` carries a single
  moved entity's position tracks (and its rotation tracks when its pose is the identity) onto the new instance with the same world motion and
  reports the rest as `KEY_TRACKS_DANGLING` (colour, scale, offset-pose rotation, several entities, dissolved groups, rotation tracks of a group
  whose centroid shifts); `SiteCrs.originSource` / `gridRotationSource` let `set_site_context` re-project a site-derived origin and re-derive a
  default rotation, and warn `CRS_SITE_DISAGREES` (distance in metres) when the site moves away from an explicit origin.
- Desktop verification (2026-11-29, Electron under Xvfb with software WebGL, driven by `llull --app`; no crash report): a CSV bound to three tagged
  boxes and a thermal colour map paint the right colours in `render_view` at `dataTime` and in the real viewport at the replay head
  (`capture_viewport`); `render_animation source=keyframes` moves the keyed box and keeps the replay colours; 400 scattered cones draw as instances in
  the viewport; a keyed entity moved into a component keeps its motion through the carried track; a 1.7 MB CSV uploads (401 without the token),
  binds by `fileKey` and the live document stays 2.6 KB (the step records the batch key only); moving the site re-projects a site-derived EPSG:31370
  origin. Viewport captures right after a change can time out under software GL (the GPU process stops working within about 25 s).
- Live broker (2026-11-29, same headless app): an independent broker (amqtt 0.12.2 from PyPI on 127.0.0.1:18830, not llull's test fake),
  `bind_data_source kind=broker topics=["plant/+"] payload=number`, values published with `amqtt_pub` at QoS 0 and 1 reach `sample_live_values` and
  recolour the bound boxes in the real viewport within the 1 Hz poll; `snapshot_live_data` freezes the 4 samples into a batch that `query_data`
  reads back.
- VIS-HUMAN (owner, real GPU; not possible in this environment): the same flows on a real GPU, the visual playback of keyed lights and camera
  lenses, and the Data panel by hand.

Order: M1 → M2 → M3 give the first realistic image; M4 and M6 follow; M5, M7, M8 are independent.

## 6. Owner decision (2026-11-27)

Asked whether a second, photo-realistic renderer is wanted beside the deterministic `render_view`, the owner answered **"Yes, plan
it"**. RV-M3 is therefore in scope as planned work: a new command `render_realistic`, `render_view` unchanged. Spec 09 is amended
to say so. Order stays M1 (appearance data) → M2 (lights, cameras, environment) → M3; nothing is built yet.

## 7. Validation layers

Every milestone ships with its layer-0 to layer-2 tests in the same change; layers 3 to 6 are gates like `npm run quality`.

| Layer                          | What it proves                                                  | How                                                                                                                                                                                     | Pass criterion                                                                                                            |
| ------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| V0 Contract                    | commands are pure, schemas derive, refusals named               | unit + contract suites, coverage gate                                                                                                                                                   | as `npm run check:coverage`                                                                                               |
| V1 Physics                     | the integrator and materials conserve energy and are reciprocal | white furnace test (a closed white box must return radiance 1); BSDF reciprocity and energy checks over sampled directions; a Lambert plane under a uniform sky against the closed form | furnace within 0.5 %; no BSDF sample above 1 in albedo; closed form within 1 %                                            |
| V2 Convergence and determinism | noise falls as it should and results are repeatable             | error against a 65 536-sample reference at 16, 64, 256, 1024 samples; same seed twice on the CPU path                                                                                   | slope of log error against log samples within -0.5 ± 0.05; identical image hash for a fixed seed on CPU                   |
| V3 Reference scenes            | the picture agrees with an independent renderer                 | a pinned corpus (Cornell box with published values, Khronos glTF sample models, one plant scene) rendered by Cycles once, images stored by sha256 like the quality corpus               | per-scene mean relative error and a perceptual metric (FLIP) under thresholds set at first measurement, then only lowered |
| V4 Scale and time              | big scenes stay usable                                          | PERF1 scenarios: 1,000,000 instances, 4 GB of textures refused cleanly, time to first image, memory ceiling                                                                             | budgets in `server/tests/perf/budgets.ts`, lowered only                                                                   |
| V5 Exchange                    | files other tools accept                                        | `usdchecker` on exported USD; glTF validator on exports; import the Khronos sample models and compare material values; round trip keeps instances, hierarchy and appearance             | zero validator errors; round-trip equality on the listed properties                                                       |
| V6 Job                         | an office can issue the deliverable                             | a production scenario: "issue six rendered views and a turntable of the plant model with its appearance library", graded on the files                                                   | new scenario in `tests/production`, ratchet as the others                                                                 |
| V7 Human                       | it looks right on real hardware                                 | checklist on a real GPU: shadows, impostor transitions, environment, a rendered image next to the Cycles reference                                                                      | signed off by a person, recorded in the spec                                                                              |

Negative tests are part of every layer: over-budget textures, a scene with no light, a non-manifold mesh, a missing texture file and
a non-finite camera must each refuse with a named code and leave the document unchanged.

## 8. What this does not buy

- Realism also needs authored content. A path tracer without textures and a good environment gives clean but plain images.
- A rendered picture is never a reference for a measurement; every `render_realistic` output is marked "illustration".
- A live digital twin (M7) is a product line of its own; it is scoped here to local sources only.

## 9. Sources

- Blender manual, Cycles sampling: https://docs.blender.org/manual/en/4.3/render/cycles/render_settings/sampling.html
- Blender 4.2 release notes, EEVEE: https://developer.blender.org/docs/release_notes/4.2/eevee
- Blender manual, Color Management: https://docs.blender.org/manual/en/4.5/render/color_management.html
- Blender manual, Geometry Nodes instances: https://docs.blender.org/manual/en/4.5/modeling/geometry_nodes/instances.html
- Blender issue 113771, per-object overhead in the draw module: https://projects.blender.org/blender/blender/issues/113771
- Blender issue 111459, nested instances and render memory: https://projects.blender.org/blender/blender/issues/111459
- Blender manual, Library Overrides: https://docs.blender.org/manual/en/4.5/files/linked_libraries/library_overrides.html
- Blender manual, Universal Scene Description: https://docs.blender.org/manual/en/5.1/files/import_export/usd.html
- IFC and OpenUSD maturity: https://venturebeat.com/virtual/how-nvidias-omniverse-could-unlock-construction-innovation-with-ifc
- Mesh against B-rep (community, anecdotal): https://www.tripo3d.ai/blog/explore/is-blender-a-cad-program
