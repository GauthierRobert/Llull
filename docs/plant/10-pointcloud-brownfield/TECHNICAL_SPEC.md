# Gap 10 SCN — Point clouds and brownfield revamps: technical specification

Companion of [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md). Laws: `.claude/rules/architecture.md` (L1–L10). Operator model:
`docs/aerospace/AGENT_FIRST.md`. Validation: [validation/README.md](validation/README.md). Status: RS-3 / RS-4 built 2026-10-19
(M1, M2, M4, M5, M6, M7; M3 viewport built 2026-11-03, `render_view` clouds built SCN-M3c, the V1 items not built): see §13 "As built". §1–§12 are the specification as written.

## 1. Current state in llull (2026-10-18)

There is **no point-cloud capability**. `docs/MARKET_READINESS.md` §6 says "no point clouds" for terrain. A search of
`packages/`, `src/` and `server/` for E57 / LAS / LAZ / point cloud / ICP / RANSAC finds only unrelated hits. The pieces
this gap builds on:

| Area                                      | What exists                                                                                                                                                                                                    | Path                                                                                                                                                                                     | Relevance                                                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| External artifact pattern                 | Content-addressed, read-only artifact port in the execution context: `FeArtifactPort.get(hash)`. The host store is `<dir>/<sha256>.json.gz`; a file whose content no longer hashes to its name reads as absent | `packages/core/src/model/analysis.ts` (`FeArtifactPort`), `packages/core/src/commands/types.ts` (`ExecutionContext.feaArtifacts`), `server/src/fea/artifactStore.ts` (`LLULL_FEA_CACHE`) | The model for `PointCloudPort` and the cloud asset store (§2)                                                                        |
| Host transport calling a registry command | `fea_import_field`: the host parses a CSV, stores an `fe_table` artifact, then calls `set_temperature_field` with the hash through the command bus                                                             | `server/src/fea/feaImportField.ts`, `server/src/fea/transports.ts` (`FeaToolsPort`)                                                                                                      | The model for `scan_import` → `attach_point_cloud`                                                                                   |
| Python bridge                             | One short-lived CPython process per request (CadQuery / build123d), allow-listed environment, timeout                                                                                                          | `server/src/pythonExchange.ts`, desktop bundled CPython                                                                                                                                  | Optional fallback for exotic formats (V1), not used by the MVP readers                                                               |
| Survey points                             | `import_survey_points` stores a point group in the document (a marker per point up to 2 000 points), `create_surface` builds a TIN                                                                             | `packages/domain-aec/src/civil/survey/surveyCommands.ts`                                                                                                                                 | Shows why clouds must NOT be document data: survey groups are thousands of points, scans are 10⁶–10⁹                                 |
| CRS / site calibration                    | Grid ↔ local conversion, `coordinates: "grid"` refused without calibration                                                                                                                                     | `packages/domain-aec/src/civil/crs/crs.ts`, `crsCommands.ts`                                                                                                                             | Georeferenced LAS / E57 placed next to a local plant                                                                                 |
| Image underlay                            | Raster stored inline as a data URL (`add_image_underlay`, size-capped)                                                                                                                                         | `packages/core/src/commands/draw2d/underlay.ts`                                                                                                                                          | Precedent for "reference media under the model", but the storage pattern does not scale to clouds                                    |
| Mesh import                               | `import_mesh` triangle soup, capped at `MAX_IMPORT_TRIANGLES` = 2 000 000                                                                                                                                      | `packages/core/src/commands/exchange/importMesh.ts`, `commands/limits.ts`                                                                                                                | Clouds cannot go through mesh entities either                                                                                        |
| Pipes                                     | `add_pipe_run` (3D polyline, `dn` → OD from the EN 10220 / ASME B36.10M table, line number, service, level)                                                                                                    | `packages/domain-aec/src/industrial/equipment/equipment.ts`, `industrial/piping/pipeSizes.ts` (`PIPE_SIZES`, `OUTSIDE_DIAMETER_TOLERANCE_MM` = 1.5)                                      | Target of pipe extraction; the DN snap reuses the table                                                                              |
| Steel                                     | Catalogue (IPE, HEA, HEB, UPN, C, SHS, RHS, CHS, L) and `add_steel_member`                                                                                                                                     | `packages/domain-aec/src/steel/profiles.ts`, `industrial/framing/memberSteelCommands.ts`                                                                                                 | Target of steel fit                                                                                                                  |
| Clash                                     | `check_clashes`: oriented-box separating-axis test between building elements, hard and clearance                                                                                                               | `packages/domain-aec/src/industrial/clash/clash.ts`, `clashBoxes.ts`                                                                                                                     | Design-vs-design only. Design-vs-scan is new (§5.8)                                                                                  |
| Plane fit                                 | Least-squares plane of a point set by cyclic Jacobi on the 3 × 3 covariance, deterministic                                                                                                                     | `packages/domain-cae/src/thermomech/plane.ts`                                                                                                                                            | Same numerical method for PCA normals. Reference only: normals run in `llull-cloud` (§2.A), so no copy or move is needed (Q7 closed) |
| Viewport                                  | Floating render origin (`RenderOriginSyncer.tsx`, `3d/floatingOrigin`), axis-aligned clipping plane (`3d/ClippingPlane.tsx`), instanced rendering, nearest snap (`viewport/nearestSnap.ts`)                    | `src/ui/viewport/**`                                                                                                                                                                     | Cloud rendering plugs into these; LOD streaming is new                                                                               |
| Agent plumbing                            | `CommandResult.error` (`{code, ids, paths, remediation}`), per-step `data` and `aliases` in `build_project`                                                                                                    | `packages/core/src/commands/types.ts`, `commands/project/`                                                                                                                               | Used as is. A data binding between plan steps is new (TR-SCN-03)                                                                     |

Sibling gaps own the size tables (`01-piping-specs-catalog`), routing and tie-in connectors (`02-spec-driven-routing`),
structures (`06-plant-structures-access`), as-built attributes in reports / IFC (`08-plant-data-reports-interop`), and the
renderer budget and review redlines (`09-plant-visualization-review`).

## 2. Target architecture

```
 file (.e57 .las .laz .xyz)                                        document (CadDocument)
   │                                                                 scan?: ScanModel  ← references, registrations, extractions
   ▼                                                                     ▲          (no points)
 server/src/scan/ (host)                                                 │ mutating scan commands (numbers only)
   scanImport.ts ── job ──► llull-compute cloud import                   │
   scanStore.ts             (solver/crates/llull-cloud: e57, las, laz,   packages/domain-aec/src/scan/ (plugin "scan", toolset "scan")
   pointCloudPort.ts        mmap, rayon; octree + asset writer)          │ queries read points and run ops through ctx.pointClouds
     │   └── compute(op) ─► llull-compute cloud <op>  (CPU; GPU = RS-4)  │ (PointCloudPort, read-only, keyed by content)
     ▼                                                                   │
 ~/.llull/cache/pointcloud/<assetKey>/  ◄────────────────────────────────┘
   manifest.json  hierarchy.bin  nodes.bin
 src/ui/viewport/3d/PointClouds.tsx (three.js Points, octree LOD) ── node requests ──► same store
   (server online / OPFS + llull-cloud WASM build offline)
```

Decisions:

1. **A cloud is an external, content-addressed asset (TR-SCN-01).** The asset key is
   `sha256(sourceSha256 ‖ importerVersion ‖ canonicalJson(importOptions))`, so the agent can compute it and re-imports
   are idempotent. The document stores only references (§3). This is the `FeArtifactPort` pattern, extended to a
   paged spatial asset.
2. **Read-only port in the execution context (TR-SCN-02).** `ExecutionContext.pointClouds?: PointCloudPort | null`
   (L9-style injection; core declares only the interface, in `packages/core/src/model/pointCloud.ts`). Hosts install it:
   `server/src/scan/pointCloudPort.ts` (Node: synchronous node reads with an LRU cache; `compute` runs
   `llull-compute cloud <op>`, §2.A) and `src/ui/services/pointCloudStore.ts` (browser offline: OPFS + worker + the
   `llull-cloud` WASM build, preloaded working set, see Q3). A null port makes every query no-op with
   `SCN_ASSET_UNAVAILABLE`.
3. **No mutating command reads points (TR-SCN-04).** Heavy work (fit, trace, registration, deviation, clash) is a
   **query**: `data` only, no document change. The agent then commits the numbers it got (`commit_asbuilt_extraction`,
   `apply_registration`), and those params hold every value needed. So feature-history replay (L8) and undo never need the
   asset, and a document travels without its multi-GB scans. The one exception is `attach_point_cloud`, which checks that the
   key exists when a port is present (§4).
4. **Native readers and numerics in the Rust crate `llull-cloud` (TR-SCN-05, RS-3, §2.A).** E57 (XML + binary
   sections + CRC-32C), LAS / LAZ header and records, ASCII, the octree builder and the asset writer, plus kd-tree,
   normals, RANSAC / LM fits, ICP and distances. It lives in the `solver/` Cargo workspace and runs as
   `llull-compute cloud <job>`. Nothing in `packages/*` imports it (L2): it is reached only through the `scan_import`
   transport and `PointCloudPort`. There is no `packages/pointcloud-io` package and no injected `LazDecoder`.
5. **Domain commands in the `scan` plugin** (`packages/domain-aec/src/scan/`, toolset `scan`, installed in
   `src/app/plugins.ts`; `@mcp/toolsets` gets a `scan` getter). It belongs in AEC because commits compose `add_pipe_run`
   and `add_steel_member` through `execute` (L10). The plugin keeps validation, entity → analytic primitive / triangle
   conversion, the DN snap (`PIPE_SIZES`), extraction hashing and the commits. The numerics run in `llull-cloud` behind
   the port (decision 2).
6. **Host import transport `scan_import`** (CLI `llull scan import`, MCP host tool, REST `POST /scan/import`). It reads the
   file, rejects proprietary formats, runs `llull-compute cloud import <job-folder>` (NDJSON progress, timeout) to parse and
   index it, writes the asset atomically (temp dir + rename), and returns `{ sourceSha256, assetKey, manifest }`. The command bus is not involved, because importing does not change the
   document. Desktop: same server. File > Import scan in Electron calls it.
7. **Kernel not required.** Distances to llull solids use the analytic primitive when the entity is one (cylinder, box,
   sphere, pipe run), otherwise the entity's display tessellation with the sagitta bound reported. Exact B-rep distance
   through `ctx.kernel` is V1 (OCC `BRepExtrema_DistShapeShape`), behind `requiresKernel` only in that mode.

Technical requirements:

| Id        | Pri    | Requirement                                                                                                                                                                                                    | VC                     |
| --------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| TR-SCN-01 | MUST   | Content-addressed cloud asset; key = sha256(source ‖ importer version ‖ options); atomic write; per-block CRC                                                                                                  | VC-SCN-10              |
| TR-SCN-02 | MUST   | `PointCloudPort` in `ExecutionContext` (interface in core, implementations in server / ui); null port → `SCN_ASSET_UNAVAILABLE`                                                                                | VC-SCN-50              |
| TR-SCN-03 | MUST   | `build_project` `$fromStep` data binding (core, shared prerequisite)                                                                                                                                           | SC-SCN-02, 03, 05      |
| TR-SCN-04 | MUST   | No mutating command reads points; replay with the port removed gives identical documents and ids (golden test)                                                                                                 | golden                 |
| TR-SCN-05 | MUST   | `llull-cloud` native readers (E57, LAS, LAZ, ASCII) and octree builder, reached only through `scan_import` and `PointCloudPort`; the same crate built to WASM for the browser / no-binary path (≤ 10 M points) | VC-SCN-01..08, 60      |
| TR-SCN-06 | MUST   | Host transport `scan_import` (CLI / MCP / REST) running the `llull-compute cloud import` job, with progress, timeout, proprietary refusal                                                                      | VC-SCN-02, 03, 11      |
| TR-SCN-07 | MUST   | Lossless int32 coordinates at the source quantum relative to grid-snapped node origins                                                                                                                         | VC-SCN-09              |
| TR-SCN-08 | MUST   | Seeded RANSAC, canonical point order, deterministic kd-tree; identical results across runs and OSes (Rust-CPU path, §2.A)                                                                                      | VC-SCN-20, 30, 60      |
| TR-SCN-09 | MUST   | Fit uncertainty (covariance, CRLB at σ̂, coverage) in every fit result                                                                                                                                          | VC-SCN-20              |
| TR-SCN-10 | MUST   | Deviation reports its model error bound; clash reports its sampling bound and named noise threshold                                                                                                            | VC-SCN-42, 43, 52      |
| TR-SCN-11 | SHOULD | Viewport LOD with a hard point budget; parents before children; crop / section as clip planes                                                                                                                  | VC-SCN-10 (query twin) |
| TR-SCN-12 | MUST   | Native vs reference: native and WASM builds give identical `data`; GPU paths (RS-4) never produce recorded numbers on their own (§2.A)                                                                         | VC-SCN-60              |

Laws: L1 (every capability is a command; import is a host transport exactly like `fea_import_field`), L2 (native code
only behind the host transport and the port; I/O in server / ui), L3 (commands return new docs; queries return the input doc), L4 (no entity built outside commands;
as-built entities come from `add_pipe_run` / `add_steel_member` via `execute`), L5 (schemas derived from zod), L6 (server
is a host: store + transport only), L7 (slices commit as ordinary 2D entities), L8 (replay-safe by decision 3), L9
(injected port), L10 (plugin).

### 2.A Stack amendment (RS1, 2026-10-18)

Decided by the owner in [RS1](../../decisions/RS1-native-compute.md) (programme steps **RS-3** and **RS-4**). It
replaces the pure-TS readers, the `packages/pointcloud-io` package and the injected `LazDecoder` (lazrs WASM /
laz-perf) of the first draft.

| Item                                                                   | Before                                                                                                                   | Now                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E57 / LAS / LAZ / ASCII import                                         | pure TS readers in `packages/pointcloud-io` (`@pcio`); LAZ through an injected `LazDecoder`; parsing in `worker_threads` | `llull-compute cloud import` (crate `llull-cloud` in `solver/`): native `e57`, `las` and `laz` (laz-rs) crates, memory-mapped input, rayon over chunks |
| Octree build, asset writer                                             | pure TS over typed arrays                                                                                                | `llull-cloud`, out of core; same asset layout (§3.1)                                                                                                   |
| kd-tree, PCA normals, RANSAC, LM fits, ICP, batch pipe extraction (V1) | pure TS modules in `scan/geometry/`                                                                                      | `llull-cloud`, run by `llull-compute cloud <op>` behind `PointCloudPort.compute`                                                                       |
| Deviation, design-vs-scan clash                                        | pure TS, BVH, parallel                                                                                                   | Rust CPU (`llull-cloud` + `llull-bvh`) gives the recorded numbers; GPU (wgpu) is an optional fast path (RS-4, below)                                   |
| LAZ / COPC writing                                                     | blocked: the laz-perf WASM build decodes only (old Q2)                                                                   | the `laz` crate writes LAZ, so COPC export is possible (V1)                                                                                            |
| Native E57 (old Q4)                                                    | open: libE57Format C++ + Xerces-C as a Node addon                                                                        | closed: Rust `e57` crate; no C++ addon, no Xerces                                                                                                      |
| Browser / no binary                                                    | TS readers, ≤ 10 M points                                                                                                | the same `llull-cloud` compiled to WASM (one thread), ≤ 10 M points per cloud                                                                          |
| Viewport                                                               | three.js `Points` + octree LOD                                                                                           | unchanged                                                                                                                                              |
| Gate                                                                   | Vitest                                                                                                                   | `npm run native:check` (`cargo test` + `cargo clippy -D warnings`) for the crate; Vitest for the plugin and the host                                   |

Seams (names unchanged; L2, L6, L9):

- **`scan_import`** runs `llull-compute cloud import <job-folder>` (RS1 job folder + NDJSON progress). The job writes
  the asset to a temp dir and the host renames it into the store. The command bus is not involved.
- **`PointCloudPort`** gains one method, `compute(assetKey, op)` (§3), for the heavy numerics. The server
  implementation runs `llull-compute cloud <op>` synchronously, like the `llull-kernel` proxy runs `KernelOps`
  (timeout, progress). The browser and the no-binary fallback run the WASM build. Query commands keep their names,
  params and `data` shapes. They still never write the document (decision 3); commits still go through
  `commit_asbuilt_extraction` and `apply_registration`.
- **Missing binary.** Clouds ≤ 10 M points fall back to the WASM build. Above that, `NATIVE_TOOL_MISSING` with an
  install hint (RS1 §2 rule 5).

Determinism (TR-SCN-08, AF-13) is met by the Rust-CPU path:

- seeded xorshift128+ RANSAC, canonical point order (`CloudPoints`), kd-tree with an index tie-break;
- rayon work is cut into fixed chunks and merged by chunk index, never by completion order, so results do not depend
  on the thread count;
- transcendental functions come from the pure-Rust `libm` crate, not the platform C library; no FMA contraction and no
  `target-cpu=native`. The native builds on each OS and the WASM build therefore give identical bits (VC-SCN-60).

GPU (RS-4, milestone M7, after the MVP):

- `cloud_to_model_deviation` and `check_asbuilt_clash` take `device?: 'cpu' | 'gpu'` (default `'cpu'`). The GPU path
  is a wgpu compute kernel (`llull-gpu`): analytic primitives (cylinder, box, sphere, pipe-run segments) are evaluated
  in the shader; tessellated entities go through the `llull-bvh` triangle BVH. Coordinates are sent in f32, relative
  to each entity's local frame.
- **Clash.** The GPU pass is a conservative prune: a point is dropped only when its f32 distance exceeds the clearance
  by more than a bound ε_gpu, derived from the f32 unit roundoff (2⁻²⁴) × the local extent × the operation count and
  fixed at M7. The kept points are re-evaluated on the CPU in f64, so clusters, gaps and statuses equal the CPU-only
  result (`deterministic: true`).
- **Deviation.** The GPU result (per-point colours, quick statistics) carries `device` and `deterministic: false` in
  provenance (RS1 §2 rule 3). Numbers that a report, a commit or a VC uses come from the Rust-CPU path.
- Every GPU kernel has a CPU twin, so VC-SCN-40..43 and 60 run in CI without a GPU adapter.

Native vs reference: VC-SCN-60 (validation README). The references are the pack's independent readers, pye57 /
laspy and `reference_check.py`; their tolerances do not change.

## 3. Data model

```ts
// packages/core/src/model/pointCloud.ts  (core: interface + document slice types only)
export type CloudFormat = 'e57' | 'las' | 'laz' | 'ply' | 'xyz' | 'pts' | 'csv' | 'copc';
export type CloudAttribute =
  | 'intensity'
  | 'rgb'
  | 'classification'
  | 'returnNumber'
  | 'numberOfReturns'
  | 'gpsTime'
  | 'normal'
  | 'rowColumn';

export interface CloudManifest {
  // written by the importer, immutable, part of the asset
  readonly assetKey: string; // sha256 hex (decision 1)
  readonly sourceSha256: string;
  readonly sourceName: string;
  readonly format: CloudFormat;
  readonly importerVersion: string;
  readonly unit: 'm'; // assets are always metres; documents convert
  readonly pointCount: number;
  readonly scans: readonly {
    // E57 data3D / one per LAS file
    readonly guid: string | null;
    readonly pointCount: number;
    readonly pose: { readonly rotationWXYZ: readonly [number, number, number, number]; readonly translation: Vec3 };
    readonly stationOrigin: Vec3 | null; // pose translation in the file frame
  }[];
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 }; // recomputed from the data, never copied from a header
  readonly headerBounds?: { readonly min: Vec3; readonly max: Vec3 }; // LAS only, when it disagrees (SCN_LAS_HEADER_BOUNDS)
  readonly quantum: Vec3; // coordinate step of the stored ints (source scale, or 1e-5 m)
  readonly attributes: readonly CloudAttribute[];
  readonly crs?: { readonly wkt?: string; readonly epsg?: number }; // from LAS WKT / GeoTIFF VLR or E57 coordinateMetadata
  readonly octree: { readonly depth: number; readonly rootSpacing: number; readonly maxPointsPerNode: number; readonly nodeCount: number };
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}

export interface CloudQuery {
  readonly box?: { readonly min: Vec3; readonly max: Vec3 }; // in asset (file) frame
  readonly slab?: { readonly origin: Vec3; readonly normal: Vec3; readonly thickness: number };
  readonly sphere?: { readonly centre: Vec3; readonly radius: number };
  readonly lod: 'full' | { readonly maxSpacing: number } | { readonly budget: number };
  readonly maxPoints: number; // hard cap, never exceeded
  readonly attributes?: readonly CloudAttribute[];
}

export interface CloudPoints {
  // canonical order: node id ascending, then in-node order (AF-13)
  readonly positions: Float64Array; // xyz in metres, asset frame
  readonly indices: Uint32Array | null; // global record index when lod = 'full'
  readonly attributes: Partial<Record<CloudAttribute, Float32Array | Uint16Array | Uint8Array>>;
  readonly truncated: boolean; // maxPoints reached
  readonly spacing: number; // effective point spacing of the returned set
}

export interface PointCloudPort {
  // ExecutionContext.pointClouds
  manifest(assetKey: string): CloudManifest | null;
  query(assetKey: string, query: CloudQuery): CloudPoints | null;
  nearest(
    assetKey: string,
    point: Vec3,
    maxDistance: number,
  ): { readonly index: number; readonly position: Vec3; readonly distance: number } | null;
  compute(assetKey: string, op: CloudOp): CloudOpResult | null; // heavy numerics in llull-cloud (§2.A)
}
// CloudOp: one variant per heavy query (fit, extract_pipes, slice, register, deviation, clash), params in metres in the
// asset frame; design entities travel as analytic primitives or triangles. CloudOpResult is the query's `data` before
// unit conversion, plus provenance (binary version, device, deterministic).

// document slice (absent until the first scan command), like `civil?`
export interface ScanModel {
  readonly clouds: Readonly<Record<string, CloudReference>>;
  readonly cloudOrder: readonly string[];
  readonly registrations: Readonly<Record<string, RegistrationRecord>>;
  readonly extractions: Readonly<Record<string, ExtractionRecord>>;
  readonly crops: Readonly<Record<string, CropBox>>;
}

export interface CloudReference {
  readonly id: string; // step-scoped id `cloud-<step>.<k>` (L8)
  readonly name: string;
  readonly assetKey: string;
  readonly sourceSha256: string;
  readonly placement: 'local' | 'grid'; // grid → via civil site calibration
  readonly transform: Mat4; // asset frame → document frame (registration applied), metres → doc unit applied at use
  readonly registrationId: string | null;
  readonly display: {
    readonly visible: boolean;
    readonly colorBy: 'rgb' | 'intensity' | 'elevation' | 'classification' | 'single';
    readonly pointSize: number;
  };
}

export interface RegistrationRecord {
  readonly id: string;
  readonly fixed: string;
  readonly moving: string; // cloud ids (or 'document' for scan-to-model)
  readonly method: 'targets' | 'icp_point_to_point' | 'icp_point_to_plane' | 'targets+icp' | 'supplied';
  readonly transform: Mat4; // moving → fixed
  readonly quality: {
    readonly targetResiduals?: readonly { readonly name: string; readonly residual: number }[];
    readonly rms: number;
    readonly overlap?: number;
    readonly iterations?: number;
    readonly converged: boolean;
  } | null; // null for 'supplied' → unverified
  readonly status: 'computed' | 'accepted' | 'unverified';
  readonly acceptedBy?: { readonly signer: string; readonly signatureId: string }; // human gate (AF-34a)
  readonly provenance: Provenance;
}

export interface ExtractionRecord {
  readonly id: string;
  readonly kind: 'pipe' | 'pipe_path' | 'steel_member';
  readonly cloudId: string;
  readonly assetKey: string;
  readonly region: RegionSpec;
  readonly fit: CylinderFit | PipePathFit | SteelFit; // numbers only (axis, radius, covariance, inliers, rms, coverageDeg, …)
  readonly snapped?: {
    readonly table: 'en10220';
    readonly dn: number | null;
    readonly odMm: number;
    readonly toleranceMm: number;
    readonly defaulted: boolean;
  };
  readonly createdEntityIds: readonly string[];
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
  readonly status: 'computed' | 'accepted';
  readonly extractionHash: string; // sha256 of the canonical fit + region + assetKey (tamper check on commit)
  readonly provenance: Provenance; // method, algorithm version, seed, thresholds (AF-35)
}
```

As-built entities: `add_pipe_run` and `add_steel_member` gain an optional `asBuilt: { extractionId }` field on the building
element (owned with 02 RTE / 06 STA). `check_clashes` and the line list then show "as-built". Persistence: `scan` is a new
optional slice. The document version is bumped and the migration is a no-op (absent = no clouds). Validation goes in
`scan/validate.ts` (plugin `DocumentExtension.validate`). The asset is never saved in the `.llull` file. **Pack and go**
(`llull pack --with-scans`) zips the document with the assets it references (built, §13.9).

### 3.1 Asset layout (MVP)

```
<LLULL_SCAN_CACHE or ~/.llull/cache/pointcloud>/<assetKey>/
  manifest.json            CloudManifest (canonical JSON)
  hierarchy.bin            node table: id (octree key: level + xyz), bbox, pointCount, byteOffset, byteSize, childMask
  nodes.bin                concatenated node blocks: int32 x/y/z relative to the node's grid origin at `quantum`,
                           then attribute columns (uint16 intensity, uint8×3 rgb, uint8 class, …)
  source.sha256            the source hash (cross-check)
```

Lossless coordinates: the node origin is snapped to the source grid (`offset + k·quantum`), and positions are stored as
int32 multiples of `quantum`. A LAS source is therefore exact, and any source is within quantum/2 (VC-SCN-09).
Absolute float32 would lose up to 0.0625 m at x ≈ 1.7e6 m (measured 0.062 m on `test1_4.las`). The cache keeps this own
format, so the synchronous port reads it without a LAZ decoder (Q2, settled); COPC is an export written by `llull-cloud`.

## 4. Commands (toolset `scan`)

Units: params are in **document units** (AF-04) unless named `…Deg`; assets are metres and every command converts. All
queries are bounded (AF-12) and deterministic (AF-13: canonical point order, seeded RNG with `seed` default 1). Codes are
in §7. The heavy queries (fits, extraction, slice, registration, deviation, clash) run their numerics through
`PointCloudPort.compute` (§2.A); the plugin converts units and shapes `data`.

### 4.1 Mutating (numbers only, replay-safe)

| Command                             | Params sketch                                                                                                                                                  | Tags                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attach_point_cloud`                | `{ sourceSha256?: string, assetKey?: string, name?, placement?: 'local'\|'grid', transform?: Mat4, applyStationPoses?: boolean = true }` (one of the two keys) | @affects adds 1 `CloudReference` to `doc.scan` (no entities). @invariant no points are copied into the document; the id is step-scoped. @failure key unknown to an installed port → `SCN_ASSET_MISSING`; `grid` without a site calibration → `SCN_CRS_NO_CALIBRATION`; duplicate asset already attached → `SCN_CLOUD_DUPLICATE`                                                    |
| `update_point_cloud`                | `{ cloudId, name?, visible?, colorBy?, pointSize?, transform? }`                                                                                               | @affects 1 reference. @invariant a changed `transform` marks the extractions of that cloud stale (seen by `check_point_clouds`). @failure unknown id → `SCN_CLOUD_NOT_FOUND`                                                                                                                                                                                                       |
| `detach_point_cloud`                | `{ cloudId }`                                                                                                                                                  | @affects removes the reference; the asset stays in the cache. @invariant committed as-built entities remain, with provenance kept                                                                                                                                                                                                                                                  |
| `set_scan_crop` / `clear_scan_crop` | `{ cloudIds?: string[], name, box: { min, max }, keep: 'inside'\|'outside' }`                                                                                  | @affects 1 crop. @failure min ≥ max on any axis → `SCN_CROP_INVALID`                                                                                                                                                                                                                                                                                                               |
| `apply_registration`                | `{ record: RegistrationRecord-shaped }` (from `compute_registration`)                                                                                          | @affects sets `moving.transform` and `registrationId`; stores the record (status `computed`). @invariant moving ≠ fixed; transform is rigid (det = 1, orthonormal within 1e-9). @failure non-rigid → `SCN_REG_NOT_RIGID`; unknown clouds → `SCN_CLOUD_NOT_FOUND`                                                                                                                   |
| `mark_registration_supplied`        | `{ cloudId, reportRef? }`                                                                                                                                      | @affects records method `supplied`, status `unverified` (pre-registered contractor data)                                                                                                                                                                                                                                                                                           |
| `accept_registration`               | `{ registrationId, confirmation }`                                                                                                                             | **Human gate** (AF-34a, uses `ctx.humanSignature`). @failure no verifier / agent caller → `SCN_HUMAN_GATE`                                                                                                                                                                                                                                                                         |
| `commit_asbuilt_extraction`         | `{ extraction: ExtractionRecord-shaped, line?, service?, levelId?, insulationThickness? }`                                                                     | @affects 1 extraction record + N entities created by `add_pipe_run` / `add_steel_member` through `execute`, flagged `asBuilt`. @invariant `extractionHash` matches the canonical content, else refused; `unverified` is copied from the cloud's registration status and the fit quality. @failure hash mismatch → `SCN_EXTRACTION_TAMPERED`; unknown cloud → `SCN_CLOUD_NOT_FOUND` |
| `accept_asbuilt_extraction`         | `{ extractionId, confirmation }`                                                                                                                               | **Human gate**: clears `reviewRequired` for fabrication use                                                                                                                                                                                                                                                                                                                        |
| `commit_slice_geometry` (SHOULD)    | `{ slice: SliceResult-shaped, as: 'polyline'\|'circles', workPlane? }`                                                                                         | @affects 2D entities through `draw_polyline` / `draw_circle` (L7)                                                                                                                                                                                                                                                                                                                  |

### 4.2 Queries (read-only, `data` only)

| Command                      | Params sketch                                                                                                                                                                                       | `data` (AF-10, units in names)                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe_point_cloud`       | `{ cloudId }`                                                                                                                                                                                       | manifest summary in document units: `pointCount`, `scans[]` (pose, count), `bounds`, `centroid`, `attributes`, `quantum`, `crs`, `registration` (status + RMS), `warnings[]` |
| `query_cloud_points`         | `{ cloudId, box?, slab?, sphere?, lod: 'full'\|'budget'\|{maxSpacing}, maxPoints ≤ 200 000, attributes? }`                                                                                          | `points` (flat array), `indices?`, `truncated`, `spacing`, `totalPoints`, `maxQuantisationError`                                                                             |
| `nearest_cloud_point`        | `{ cloudId, point, maxDistance }`                                                                                                                                                                   | `recordIndex`, `point`, `distance`, `secondNearestDistance` (ambiguity check)                                                                                                |
| `measure_cloud`              | `{ cloudId, from: Vec3\|{nearest}, to: Vec3\|{nearest}\|{entityId} }`                                                                                                                               | `distance`, `delta`, snapped points                                                                                                                                          |
| `slice_cloud`                | `{ cloudId, origin, normal, thickness, fit?: 'none'\|'circle'\|'lines', maxPoints? }`                                                                                                               | section points in plane coordinates (`u,v`), fitted `circles[]` (centre, radius, rms, n), `lines[]`                                                                          |
| `fit_primitive`              | `{ cloudId, kind: 'plane'\|'cylinder'\|'sphere'\|'circle', region: RegionSpec, noiseSigma?, distanceThreshold?, normalThresholdDeg = 20, seed = 1 }`                                                | parameters, `covariance`, `inliers`, `rms`, `coverageDeg` (cylinder / sphere), `crlb`, `extraction` (ready to commit)                                                        |
| `extract_pipes`              | `{ cloudId, region, sizeTable: 'en10220'\|'none', minRadius?, maxRadius?, insulationThickness?, maxPipes = 1 (MVP), seed = 1 }`                                                                     | `extractions[]` (cylinder fit + DN snap + ends from the inlier extent), `rejected[]` with reasons                                                                            |
| `trace_pipe_centreline` (V1) | `{ cloudId, seed: Vec3, sizeTable?, stepLength?, maxLength?, bendDetectionDeg = 3 }`                                                                                                                | `straights[]`, `bends[]` (radius, angleDeg, centre), `reducers[]`, `intersectionPoints[]`, `extractions[]`                                                                   |
| `fit_steel_member` (V1)      | `{ cloudId, region, families?: string[], maxCandidates = 5 }`                                                                                                                                       | `axis`, `measured` (hMm, bMm, twMm, tfMm, rollDeg), `candidates[]` (profile, score, residualRms), `extractions[]`                                                            |
| `compute_registration`       | `{ fixed, moving, method, targets?: [{ name, fixedSeed\|fixedPoint, movingSeed\|movingPoint, kind: 'sphere'\|'point', radius? }], initial?: Mat4, maxIterations = 100, trimRatio = 0.9, seed = 1 }` | `record` (ready for `apply_registration`), `quality` (per-target residuals, RMS, overlap, iterations, converged)                                                             |
| `cloud_to_model_deviation`   | `{ cloudId, entityIds, model: 'analytic'\|'tessellated', segments?, maxDistance, threshold, signed = true, histogramBins = 20 }`                                                                    | per entity: `min/max/mean/rms`, `fractionBeyondThreshold`, `histogram`, `modelErrorBound`, `pointsUsed`; pipes add `fittedAxisOffset`, `radiusDelta`; `reviewRequired`       |
| `check_asbuilt_clash`        | `{ cloudId, entityIds, clearance, minPointsInVolume?, excludeExtractionsOf? }`                                                                                                                      | `results[]`: entity, status `hard`/`clearance`/`clear`, `minGap`, `points`, `location`, `cluster bbox`; `minPointsInVolume {value, source, defaulted}`; `reviewRequired`     |
| `check_point_clouds`         | `{ cloudIds? }`                                                                                                                                                                                     | AF-20 list `{ severity, code, ids, message, remediation }`                                                                                                                   |

`RegionSpec = { kind: 'all' } | { kind: 'box', min, max } | { kind: 'seed', point, radius } | { kind: 'crop', cropId }`.

**Plan data binding (TR-SCN-03, core prerequisite shared with other packs).** A `build_project` param value
`{ "$fromStep": "<alias>", "path": "a.b.0" }` resolves to the `data` of an earlier query step, read at the given path.
`--validate` checks that the alias is bound by an earlier step. This lets one plan go fit → commit. Built (§13.14).

## 5. Algorithms

### 5.1 E57 reader (`llull-cloud`, on the `e57` crate)

The behaviour below is the contract. `llull-cloud` adds what the crate does not expose (checksum policy, `SCN_*`
codes); this is checked at M1.

- **Physical layer.** A 48-byte header: `ASTM-E57`, `versionMajor`, `versionMinor` (u32), `filePhysicalLength`,
  `xmlPhysicalOffset`, `xmlLogicalLength`, `pageSize` (u64, little-endian). Pages of `pageSize` (1024) bytes each end in
  a 4-byte big-endian CRC-32C (Castagnoli, polynomial 0x82F63B78 reflected) over the 1020 payload bytes. A logical offset
  maps to a physical one by skipping the CRC tails. Checksum policy: all pages by default, `sparse` on request, never
  `none` unless asked. A mismatch gives `SCN_E57_CHECKSUM` with the page number. Proven by `bad-crc.e57`.
- **XML.** A streaming SAX parse (no DOM), namespace `http://www.astm.org/COMMIT/E57/2010-e57-v1.0`. It reads
  `/data3D[i]`: guid, pose (rotation w,x,y,z + translation), `points` CompressedVector (`fileOffset`, `recordCount`,
  prototype), `cartesianBounds`, `intensityLimits`, `colorLimits`. `/images2D` is listed but ignored (V2). The 10 test files
  cover Cartesian float / double / ScaledInteger, intensity, colour, return index / count, normals extension, invalid states.
- **Binary section.** A CompressedVector section header followed by data packets (packet header, per-field bytestream
  buffers). Each prototype field is decoded by type:
  - Float: raw IEEE.
  - Integer: bit-packed with width ⌈log2(max − min + 1)⌉, value = min + raw.
  - ScaledInteger: bit-packed raw, value = raw·scale + offset.
    Streams are consumed in lock step per record. Spherical scans are converted:
    x = r cos(el) cos(az), y = r cos(el) sin(az), z = r sin(el).
- **Poses.** p_file = R(q)·p_local + t, with R from the unit quaternion (w, x, y, z). A non-unit quaternion (|‖q‖ − 1| > 1e-6)
  gives `SCN_E57_POSE_INVALID`. With `applyStationPoses: false`, local coordinates are kept and the pose is stored.
- **Invalid points.** `cartesianInvalidState` 2 (no data) is dropped. 1 (direction only) is dropped and counted in the manifest.
- Cross-check in CI: pye57 (VC-SCN-01..05) and our minimal Python reader (`validation/data/tools/e57_own_reader.py`).

### 5.2 LAS / LAZ reader (`llull-cloud`, on the `las` and `laz` crates)

- Public header 1.0–1.4 (offsets in `validation/data/tools/las_own_header.py`). The point count comes from the 64-bit
  field for 1.4, else the legacy 32-bit field. PDRF 0–10 record layouts. Extra bytes (VLR 4) are kept as named attributes.
  EVLRs are read for WKT. X = Xrec·scale_x + offset_x.
- **LAZ.** PDRF with bit 7 set (LASzip convention). The point data are decoded chunk by chunk by the native `laz`
  crate (laz-rs, the code behind lazrs). The chunk table allows parallel decoding with rayon. VC-SCN-07 proves bit
  equality with the LAS twin.
- **Bounds.** Always recomputed from the decoded records. A header that disagrees by more than one quantum gives the
  warning `SCN_LAS_HEADER_BOUNDS`. `simple1_3.las` stores its bounds unscaled.

### 5.3 Octree index and LOD (Potree-2 style, COPC-compatible ordering)

- Cubic root = bounds expanded to a cube. A node at level l has spacing s_l = s_0 / 2^l, with s_0 = rootEdge / 128 by
  default. Points are assigned by a counting-sort pass on Morton codes. Each node keeps ≤ `maxPointsPerNode` (default
  20 000) points chosen by grid / Poisson-disk sampling at s_l. The rest go to the children. Leaves keep all their points,
  so the full set is the union of all nodes (VC-SCN-10). Sampling is deterministic (no RNG; ties by Morton code, then
  record index).
- Out of core: a first pass counts per cell at a coarse level, then a chunked distribution. Memory stays bounded at about
  1 GB for any input size (Schütz 2020 [R7]). Input is memory-mapped; chunks run in parallel (rayon) and are merged in
  Morton order, so the asset bytes do not depend on the thread count.
- **LOD selection** (viewport and `lod: budget` queries): a priority queue on the projected node size
  w = (node diagonal / distance to the camera) · (screen height / (2 tan(fov/2))). Refine while
  Σ points ≤ budget and w > minimum pixel size. Frustum and crop culling apply. A coarser level is never skipped, so
  parents always load before children. `query_cloud_points` with `budget` uses the same rule with a virtual "camera" at the
  region centre, so it is deterministic.

### 5.4 Normals and kd-tree

- A static kd-tree over the query result (median split, deterministic tie-break by index).
- Normals by PCA on k = 20 neighbours: the eigenvector of the smallest eigenvalue of the 3 × 3 covariance (cyclic
  Jacobi, the method of `domain-cae/thermomech/plane.ts`, written again in `llull-cloud`). They are oriented toward the scan station when known, otherwise toward
  the region centroid. Curvature λ_min / Σλ is used as a planarity filter.

### 5.5 Primitive fitting (FR-SCN-12)

- **RANSAC** [R8]. The minimal oriented sample is: plane 1 point + normal (or 3 points); cylinder 2 points + normals
  (axis a = n1 × n2; the centre is the intersection of the two normal lines projected onto the plane ⊥ a; r = distance);
  sphere 2 points + normals; circle (2D) 3 points. An inlier has |d| < ε (default 3σ when `noiseSigma` is given, else
  2.5 × the median spacing) and a normal angle < α (20°). The iteration count is N = ⌈log(1 − p) / log(1 − wᵐ)⌉ with
  p = 0.999 and w the running inlier ratio, capped at 10 000. The PRNG is seeded (xorshift128+).
- **Refinement.** Levenberg–Marquardt on the orthogonal residual (cylinder: d_i = ‖(x_i − c) × a‖ − r [R12]) with a
  minimal parameterisation: 2 axis-point offsets in the plane ⊥ a, 2 axis tilts, r. Two passes of inlier re-selection.
- **Uncertainty.** cov ≈ σ̂²(JᵀJ)⁻¹ with σ̂² = Σd²/(n − 5). This is reported as `covariance` and as standard deviations
  (radius, axis angle, axis position) next to the CRLB at σ̂. These are the same formulas that produce the validation
  tolerances (validation README; reference run all pass).
- **Coverage.** The angular span of the inliers around the axis. Below 60° the radius is ill-conditioned:
  `SCN_FIT_LOW_COVERAGE` (warn) and `unverified`.
- **Circle in a slice.** Kasa algebraic fit, then LM (geometric).

### 5.6 Pipe extraction, DN snap, centreline (FR-SCN-13, 14)

- `extract_pipes` runs RANSAC cylinders in the region, accepts radii in [minRadius, maxRadius], and takes the ends from
  the extreme axial projections of the inliers (5th / 95th percentile + the 2.5 % tail as a margin).
- **DN snap.** OD = 2(r − t_ins), with t_ins the insulation thickness, default 0 and named. Choose the size table row with
  |OD − OD_table| ≤ tol. tol = `OUTSIDE_DIAMETER_TOLERANCE_MM` (1.5 mm, existing llull constant) by default, reported with
  `defaulted: true`. No match gives `SCN_FIT_NO_STANDARD_SIZE` and the measured OD is kept. Two matches cannot happen
  with the current table (adjacent ODs differ by ≥ 5.6 mm, more than twice the tolerance).
- **Centreline tracing** (V1). From the seed: fit a local cylinder in a sphere of radius 3r, then step along ±a by
  `stepLength` (default 2r). Re-fit in the new window, predicting the next window from the current axis. Stop when the
  inliers drop below 30 % or the radius changes by more than 15 % (reducer / flange candidate, reported). When the axis
  direction turns by more than `bendDetectionDeg` between windows, switch to a torus fit over the turning windows
  (parameters: centre, plane normal, bend radius R, tube radius r). This gives R, the angle and the tangent points. The
  intersection point (PI) of the two straight axes is the closest point between them (both straights must be within 1 mm
  of each other, else `SCN_TRACE_SKEW`).
- **Commit.** Straights and PIs become `add_pipe_run` points (bends at the interior points, as `add_pipe_run` does today).
  The measured bend radius is stored in the extraction for 02 RTE's fitting resolver.

### 5.7 Steel member fit (FR-SCN-15, V1)

The axis comes from the PCA of the region: the largest-variance direction, refined by fitting planes to the flange and
web faces and taking their common direction. Points are projected onto the section plane (2D). Each catalogue profile p
and roll θ ∈ {0°, 90°, 180°, 270°} ± 5° (searched by golden section) is scored by the one-sided chamfer distance of the
section points to the profile outline, aligned by its bounding-box centre on the visible extents:
score = RMS(min-distance). Candidates are ranked, and h and b are measured from the plane fits (top-to-bottom flange
faces, tip-to-tip). tw and tf are reported only when ≥ 10σ, otherwise `null` with a reason (STL-A: they are not gated).

### 5.8 Registration (FR-SCN-08..10)

- **Targets.** Each sphere is segmented within 2r of its seed and fitted algebraically (‖x‖² = 2c·x + k) then by LM. Pick
  points are used directly. With n ≥ 3 non-collinear pairs, the closed form [R11] is: centroids, H = Σ(p_i − p̄)(q_i − q̄)ᵀ,
  SVD H = UΣVᵀ, R = V diag(1, 1, det(VUᵀ)) Uᵀ, t = q̄ − R p̄. Degeneracy test: the second singular value of the centred
  target matrix must be > 1e-3 × the first. Otherwise `SCN_REG_DEGENERATE`; n < 3 gives `SCN_REG_TARGETS_INSUFFICIENT`.
  Residuals are reported per target, with RMS.
- **ICP** [R9, R10]. The moving points are a deterministic subsample (voxel 2 × spacing). Each iteration:
  1. nearest neighbours in the fixed kd-tree;
  2. rejection: d > 3 × median, and trimming to `trimRatio` [Chetverikov 2002];
  3. a closed-form update (point-to-point, Horn / SVD) or one linearised Gauss–Newton step (point-to-plane: minimise
     Σ((R p + t − q)·n_q)² with small-angle R).
     It stops when |ΔRMS| < 1e-9 m or after `maxIterations`. It reports `converged`, the RMS, and the overlap (the fraction
     of points kept). Overlap < 0.1 or no convergence gives `SCN_REG_NOT_CONVERGED`, and the record is returned with
     `converged: false`, never applied by default.
- **Quality gates** (named defaults, AF-31): target RMS ≤ 3 mm, ICP RMS ≤ 2 × the median spacing. Above them, `warn` +
  `unverified`. The thresholds are company-configurable later.

### 5.9 Cloud-to-model deviation (FR-SCN-17, 18)

- **Analytic primitives.** Cylinder (pipe run segments): signed d = ‖(x − c) × a‖ − r for points whose axial projection
  falls inside the segment, else the distance to the end cap. Box: the signed box distance. Sphere: ‖x − c‖ − r. This is
  exact (VC-SCN-41 to 1e-6 with µm-rounded input).
- **Tessellated.** A BVH over the display triangles (`llull-bvh`), point-to-triangle by Voronoi regions [Ericson §5.1.5],
  signed by the pseudo-normal. The reported `modelErrorBound` = max over curved faces of the sagitta r(1 − cos(π/n)) (VC-SCN-42).
- Only points within `maxDistance` of the entity's bounding box (inflated) are used. Each point is assigned to its nearest
  entity among those selected. Statistics: min, max, mean, RMS, histogram, fraction beyond the threshold.
- **Pipes.** Re-fit a cylinder to the assigned points and report the axis offset to the design axis (at mid-length) and
  Δr. DEV-A gives an offset of 25 mm.
- **GPU (RS-4).** `device: 'gpu'` gives per-point colours and quick statistics, marked `deterministic: false`; the
  recorded numbers come from the CPU path (§2.A).
- **V2.** M3C2 [R13] for rough surfaces.

### 5.10 Design-vs-scan clash (FR-SCN-19)

For each design entity, a query box = its AABB inflated by the clearance. Each point is classified by the analytic or
tessellated signed distance: d < 0 → hard, 0 ≤ d < clearance → clearance. Points within 3 × spacing of the entity's own
as-built source extraction (`excludeExtractionsOf`), or of the cloud the entity was extracted from at its region, are
excluded. A result is reported only when the connected cluster (voxel 2 × spacing, 26-connectivity) has ≥
`minPointsInVolume` points (default 10, named `defaulted`, AF-31). This avoids noise and stray points (people, rain).
The minimum gap is min d over the cluster, with sampling bound ≤ spacing/2 reported. Status per entity: worst of its
clusters. With `device: 'gpu'` the point classification starts with the conservative GPU prune of §2.A; the result is
the same. `reviewRequired: true` always, because a "clear" result from a scan is not proof of absence (occlusion), and the
summary says so.

## 6. Interop and persistence

| Format                                                | Direction                           | Notes                                                                                                                                                                                                                 |
| ----------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E57 1.0 (ASTM E2807)                                  | import MVP; export V1               | Native reader in `llull-cloud` (§5.1); export through the `e57` crate's writer. Export writes one `data3D` per cloud, ScaledInteger at `quantum`, pose identity (registration baked) or the original pose + transform |
| LAS 1.0–1.4 / LAZ                                     | import MVP                          | LAZ via the native `laz` crate; WKT / GeoTIFF CRS kept in the manifest; classification kept                                                                                                                           |
| COPC 1.0                                              | import / export V1                  | LAZ 1.4 PDRF 6/7/8 + `info` and `hierarchy` VLRs [R6]; written by `llull-compute cloud` with the `laz` encoder; readable by PDAL, QGIS and potree-core. Not the cache format (Q2)                                     |
| XYZ / PTS / CSV                                       | import MVP                          | Declared column order and unit; PTS first line = count (checked)                                                                                                                                                      |
| RCP / RCS (ReCap), FLS (Faro), native Leica / Trimble | refused                             | `SCN_FORMAT_PROPRIETARY`                                                                                                                                                                                              |
| PLY (binary / ascii)                                  | import (built, §13.8)               | Common from photogrammetry / CloudCompare                                                                                                                                                                             |
| Document `.llull`                                     | `scan` slice (references + records) | Assets are never embedded; `pack --with-scans` (built, §13.9)                                                                                                                                                         |
| IFC 4.3                                               | via 08 DAT                          | As-built pipes and members export like any element, with property `Pset_llullAsBuilt` (extractionId, fit RMS, source)                                                                                                 |

## 7. CLI / MCP / UI surfaces and error codes

- **CLI.** `llull scan import FILE [format=xyz|pts|csv] [sourceUnit=m] [columns=xyz] [applyStationPoses=true]
[checksum=all|sparse] --json --progress`. `llull scan list` (cache), `llull scan gc` (unreferenced assets), and every
  command of §4 as usual. `render_view` draws clouds at a deterministic LOD (budget param) for AF-22.
- **MCP.** Toolset `scan` (all commands). Host tool `scan_import` (path inside `LLULL_EXCHANGE_DIR`, or an upload).
  Queries respect the existing output cap and page with `maxPoints`.
- **UI.** `src/ui/viewport/3d/PointClouds.tsx` (one `THREE.Points` per resident node, attribute buffers, size attenuation,
  EDL shading optional), `src/ui/panels/ScanPanel.tsx` (clouds, registrations, extractions, runs). The snap source is
  "scan point" (worker kd-tree per resident node). The section plane and crop boxes are shader clip planes. All edits
  dispatch commands (L1).

### 7.1 Requirements → AF mapping

| TR / FR                                            | AF                                                                                                                                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-SCN-01..07, 11, TR-SCN-05/06 (import transport) | AF-01 (`llull search scan`), AF-02 (descriptions), AF-40 (`--progress`, cached by asset key), AF-41 (`llull-compute` bundled per RS1 §2 rule 5, WASM fallback, offline)                                                               |
| All commands, TR-SCN-03                            | AF-04 (units in schema), AF-05 (one plan; `$fromStep`), AF-14 (step `data`)                                                                                                                                                           |
| Queries                                            | AF-10 (`data` with units), AF-12 (bounded, `--save` for CSV / PNG), AF-13 (seeded, canonical order)                                                                                                                                   |
| FR-SCN-20 `check_point_clouds`                     | AF-20                                                                                                                                                                                                                                 |
| Deviation / clash / fit numbers                    | AF-21 (numbers instead of colour maps), AF-22 (`render_view`)                                                                                                                                                                         |
| FR-SCN-21                                          | AF-11 (table below)                                                                                                                                                                                                                   |
| FR-SCN-10, 13, 19, 22                              | AF-31 (named defaults: DN tolerance, clash noise threshold, registration RMS gates), AF-32 (`unverified` propagation), AF-33 (`reviewRequired`), AF-34 / 34a (`accept_registration`, `accept_asbuilt_extraction`), AF-35 (provenance) |

### 7.2 Error and warning codes (stable)

| Code                               | Sev         | Raised by         | Meaning                                                                                  | Remediation                                                             |
| ---------------------------------- | ----------- | ----------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `SCN_FORMAT_UNSUPPORTED`           | fail        | import            | Unknown extension / signature                                                            | "Convert to E57, LAS or LAZ"                                            |
| `SCN_FORMAT_PROPRIETARY`           | fail        | import            | RCP / RCS / FLS / native                                                                 | "Export E57 (or LAS) from the vendor tool, e.g. ReCap → Export → E57"   |
| `SCN_E57_CHECKSUM`                 | fail        | import            | Page CRC-32C mismatch (page n)                                                           | "The file is corrupt; re-export or re-copy it"                          |
| `SCN_E57_STRUCTURE`                | fail        | import            | XML or binary section invalid (path)                                                     | "Re-export from the scanner software; report the path"                  |
| `SCN_E57_POSE_INVALID`             | fail        | import            | Non-unit quaternion                                                                      | "Fix the pose in the source, or import with applyStationPoses=false"    |
| `SCN_LAS_HEADER`                   | fail        | import            | Bad signature / version / record length                                                  | "The file is not LAS 1.0–1.4"                                           |
| `SCN_LAS_HEADER_BOUNDS`            | warn        | import            | Header bounds disagree with the data                                                     | "Bounds were recomputed; no action"                                     |
| `NATIVE_TOOL_MISSING`              | fail        | import / queries  | `llull-compute` not installed and the cloud is above the WASM fallback cap (10 M points) | "Install the desktop app (it bundles llull-compute), or crop at export" |
| `SCN_CLOUD_EMPTY`                  | fail        | import / attach   | 0 valid points                                                                           | "Check the export settings (invalid points removed?)"                   |
| `SCN_IMPORT_TOO_LARGE`             | fail        | import            | Over the host limit (browser 10 M)                                                       | "Use the desktop app or crop at export"                                 |
| `SCN_ASSET_MISSING`                | fail / warn | attach / check    | Key not in the store                                                                     | "Run `llull scan import <file>` on this machine"                        |
| `SCN_ASSET_UNAVAILABLE`            | fail        | queries           | No point-cloud port in this host                                                         | "Run on the desktop app or the server"                                  |
| `SCN_CLOUD_NOT_FOUND`              | fail        | all               | Unknown cloud id                                                                         | "List clouds with `describe_point_cloud` / Scan panel"                  |
| `SCN_CLOUD_DUPLICATE`              | fail        | attach            | Asset already attached                                                                   | "Use the existing cloud id"                                             |
| `SCN_CRS_NO_CALIBRATION`           | fail        | attach            | `grid` without a site calibration                                                        | "Call set_site_calibration first"                                       |
| `SCN_CROP_INVALID`                 | fail        | crop / region     | min ≥ max on an axis                                                                     | "Give min < max on every axis"                                          |
| `SCN_QUERY_LIMIT`                  | warn        | queries           | `maxPoints` reached (`truncated`)                                                        | "Narrow the region or page"                                             |
| `SCN_FIT_TOO_FEW_POINTS`           | fail        | fits              | < 30 points (cylinder), < 10 (plane / circle) in the region                              | "Enlarge the region or lower the LOD spacing"                           |
| `SCN_FIT_NO_MODEL`                 | fail        | fits              | RANSAC found no model with ≥ 20 % inliers                                                | "Tighten the region around one object"                                  |
| `SCN_FIT_LOW_COVERAGE`             | warn        | cylinder / sphere | Angular coverage < 60°                                                                   | "Add a scan from another side; result unverified"                       |
| `SCN_FIT_HIGH_RMS`                 | warn        | fits              | RMS > 3σ (given) or > 2 × spacing                                                        | "Check for insulation, clamps or two objects in the region"             |
| `SCN_FIT_NO_STANDARD_SIZE`         | warn        | extract           | No size-table OD within tolerance                                                        | "Kept the measured OD; check insulation thickness or the table"         |
| `SCN_TRACE_SKEW`                   | warn        | trace             | Straights do not meet within 1 mm                                                        | "Possible offset or 2-plane bend; split the trace"                      |
| `SCN_TRACE_BEND_RADIUS_UNMEASURED` | warn        | trace             | A bend radius sits on the search bound or has < 20 arc points                            | "Field-measure the bend radius"                                         |
| `SCN_PLY_HEADER`                   | fail        | import            | PLY header unreadable, over a limit or without x y z                                     | "Re-export the PLY with x y z vertex properties"                        |
| `SCN_PLY_TRUNCATED`                | fail        | import            | The file holds fewer records than the header declares                                    | "The file is cut: re-export it"                                         |
| `SCN_PLY_PARSE`                    | fail        | import            | ASCII PLY row not numeric / too short / too long                                         | "Re-export the PLY (binary if possible)"                                |
| `SCN_PLY_DROPPED`                  | warn        | import            | Vertices with non-finite or out-of-range coordinates were dropped                        | "Check the export; the dropped count is in the manifest"                |
| `SCN_PACK_DOCUMENT_UNREADABLE`     | fail        | pack              | The document file is missing or not a llull document                                     | "Pass --doc FILE (a saved .llull)"                                      |
| `SCN_PACK_ASSET_MISSING`           | fail        | pack              | A referenced asset is not in this machine's store                                        | "Run `llull scan import <file>` for each, or pack without --with-scans" |
| `SCN_PACK_ASSET_CORRUPT`           | fail        | pack              | A node block fails its CRC-32                                                            | "Re-import the source"                                                  |
| `SCN_PACK_TOO_LARGE`               | fail        | pack / unpack     | Over --max-bytes (default 1 GiB)                                                         | "Pack without --with-scans or raise --max-bytes"                        |
| `SCN_PACK_INVALID`                 | fail        | unpack            | Not a pack: bad zip, entry name, manifest or missing file                                | "Use an archive written by `llull pack`"                                |
| `SCN_PACK_CHECKSUM`                | fail        | unpack            | A file does not match its sha256 / the asset does not read back                          | "The archive is damaged: copy it again"                                 |
| `SCN_PACK_EXISTS`                  | fail        | unpack            | The target document exists                                                               | "Pass --force or --to another file"                                     |
| `SCN_STEEL_NO_MATCH`               | warn        | steel fit         | Best score > 3σ                                                                          | "Non-catalogue or built-up section; model manually"                     |
| `SCN_REG_TARGETS_INSUFFICIENT`     | fail        | registration      | < 3 target pairs                                                                         | "Add targets or use ICP with an initial transform"                      |
| `SCN_REG_DEGENERATE`               | fail        | registration      | Collinear / coincident targets                                                           | "Use targets that span a plane"                                         |
| `SCN_REG_TARGET_NOT_FOUND`         | fail        | registration      | No sphere within 2r of a seed                                                            | "Move the seed onto the target"                                         |
| `SCN_REG_GLOBAL_NO_MATCH`          | fail        | registration      | Too few distinctive matches / no consistent alignment                                    | "Register with targets, or give ICP an initial transform"               |
| `SCN_REG_GLOBAL_AMBIGUOUS`         | fail        | registration      | A distinct alignment explains the clouds as well (symmetric)                             | "Register with targets; never accept the coarse result"                 |
| `SCN_REG_GLOBAL_TOO_FEW_POINTS`    | fail        | registration      | Fewer than 100 points in a cloud / region                                                | "Enlarge the region or attach denser scans"                             |
| `SCN_REG_BUNDLE_GRAPH`             | fail        | bundle            | Bad edge (index, self / repeated pair, bad initial) or fixed not a station               | "Give each pair of distinct attached stations once"                     |
| `SCN_REG_BUNDLE_DISCONNECTED`      | fail        | bundle            | A station is not linked to the fixed station by the edges                                | "Add the missing overlapping pairs"                                     |
| `SCN_REG_BUNDLE_LIMIT`             | fail        | bundle            | More than 64 stations / 256 edges, or the points-per-station cap                         | "Split the project, drop weak edges or raise voxelSize"                 |
| `SCN_REG_BUNDLE_TOO_FEW_POINTS`    | fail        | bundle            | A station keeps fewer than 30 points at the voxel                                        | "Lower voxelSize or attach a denser scan"                               |
| `SCN_REG_BUNDLE_NO_OVERLAP`        | fail        | bundle            | An edge matches fewer than 30 pairs at its initial transform                             | "Give the edge a better initial (global / targets) or drop it"          |
| `SCN_REG_NOT_CONVERGED`            | fail        | ICP               | Not converged / overlap < 10 %                                                           | "Give an initial transform (targets) or a larger overlap region"        |
| `SCN_REG_NOT_RIGID`                | fail        | apply             | Transform not orthonormal / det ≠ 1                                                      | "Pass the record from compute_registration unchanged"                   |
| `SCN_REGISTRATION_UNVERIFIED`      | warn        | check             | Supplied / computed but not accepted, or gates exceeded                                  | "Ask a reviewer to accept_registration"                                 |
| `SCN_EXTRACTION_TAMPERED`          | fail        | commit            | `extractionHash` mismatch                                                                | "Commit the extraction exactly as returned by the query"                |
| `SCN_EXTRACTION_STALE`             | warn        | check             | Cloud transform changed after the fit                                                    | "Re-run the fit and commit again"                                       |
| `SCN_CLASH_FOUND`                  | fail        | clash             | Hard clash cluster                                                                       | "Re-route or field-verify"                                              |
| `SCN_CLEARANCE_VIOLATION`          | warn        | clash             | Clearance cluster                                                                        | "Re-route or accept with a reviewer"                                    |
| `SCN_HUMAN_GATE`                   | fail        | accept\_\*        | Agent caller / no signature                                                              | "A qualified reviewer must sign"                                        |

## 8. Performance and robustness budgets

| Item                                                | Budget (desktop, 8 cores, NVMe, `llull-compute`)                                                                              | Browser offline / no binary (WASM build)  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Import + index LAS / E57 uncompressed               | ≥ 2 M points/s (100 M in < 60 s parse + < 60 s index)                                                                         | ≥ 0.5 M points/s, ≤ 10 M points per cloud |
| Import LAZ                                          | ≥ 1 M points/s (parallel chunks)                                                                                              | ≥ 0.3 M points/s                          |
| Peak memory during import                           | ≤ 1.5 GB regardless of size                                                                                                   | ≤ 600 MB                                  |
| Asset size                                          | ≤ 14 bytes/point + attributes (int32 xyz + 2 B intensity)                                                                     | same                                      |
| Viewport                                            | ≥ 30 fps at a 3 M budget; ≤ 150 ms node fetch p95                                                                             | ≥ 30 fps at a 1 M budget                  |
| `fit_primitive` cylinder, 50 k points in the region | < 300 ms                                                                                                                      | < 1 s                                     |
| ICP 100 k × 100 k, 50 iterations                    | < 3 s                                                                                                                         | < 10 s                                    |
| Deviation 10 M points × 500 entities                | < 20 s on the Rust-CPU path (BVH, rayon); GPU path (M7) TBD — measure                                                         | n/a (desktop only above 2 M)              |
| Design-vs-scan clash 10 M points × 500 entities     | CPU TBD — measure; GPU prune + CPU exact (M7) TBD — measure                                                                   | n/a                                       |
| Determinism                                         | Same asset key and same results on every run and OS (integer coding, seeded RNG, canonical order, `libm`, fixed-order merges) | same bits as native (VC-SCN-60)           |

Robustness: every import writes to a temp dir and renames it atomically. A crash leaves no partial asset. The store
verifies `manifest.assetKey`. Node blocks carry a CRC32 that is checked on read (a corrupt block reads as missing →
`SCN_ASSET_MISSING`). Timeouts and progress follow AF-40.

## 9. Test strategy (mapped to VCs)

| Layer                                                   | Tests                                                                                                                                                                                                                                                                                                                           | VCs                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `llull-cloud` (`cargo test`, in `npm run native:check`) | `tests/e57.rs` (10 files vs `e57_reference.json`, CRC, empty, encodings, pose), `tests/las.rs` (10 files vs `las_reference.json`, LAZ = LAS, bounds warning), `tests/octree.rs` (lossless quantisation on `test1_4.las`, invariants and determinism on `autzen_trim.laz`); fits, ICP, deviation and clash on the synthetic CSVs | VC-SCN-01..10, 20..43 (native side)       |
| `scan` plugin unit (`tests/unit/scan/`)                 | `nearest`, `cylinderFit`, `centreline`, `steelFit`, `slice`, `icp`, `targets`, `deviation`, `asbuiltClash`, `agentCodes`, `checkPointClouds`; a `PointCloudPort` fixture backed by the `llull-cloud` WASM build over the CSV / E57 files (no binary needed); each command has happy + failure + `is pure` tests (NN-1)          | VC-SCN-12, 20..24, 30..32, 40..43, 50..52 |
| Contract                                                | `toToolSchemas()` snapshot gains the `scan` toolset; `scan` document slice validation and migration; the `$fromStep` binding in `build_project`                                                                                                                                                                                 | TR-SCN-03                                 |
| Server                                                  | `server/tests/scanImport.test.ts` (transport: proprietary refusal, CRC, empty, atomic write, idempotent key); `server/tests/packReplay10scn.test.ts` runs `validation/plans/*.json`                                                                                                                                             | VC-SCN-02, 03, 11, SC-SCN-01..05          |
| Golden                                                  | one plan per regression: attach + commit extraction replays to identical ids **with the port removed** (proves decision 3)                                                                                                                                                                                                      | TR-SCN-04                                 |
| Native vs reference                                     | the algorithm VCs on the native binary and on the WASM build, `data` compared bit for bit; GPU vs CPU on CLH-A / DEV-A where an adapter exists (CPU twin otherwise)                                                                                                                                                             | VC-SCN-60                                 |
| Coverage                                                | `packages/domain-aec/src/scan/**` under the 90/85/90/90 gate; `llull-cloud` gated by `npm run native:check`                                                                                                                                                                                                                     | —                                         |
| Reference cross-check (CI, optional job)                | `validation/data/tools/reference_check.py` + pye57 / laspy in a venv; fails if the pack's references drift                                                                                                                                                                                                                      | all A-grade VCs                           |
| Production gate                                         | SC-SCN-04 on a real customer tie-in scan with field-measured references (Q6)                                                                                                                                                                                                                                                    | —                                         |

## 10. Delivery plan

| Milestone             | Content                                                                                                                                                                | Depends on                         | Effort |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------ |
| M1 Readers            | `llull-cloud` E57 + LAS + LAZ + ASCII readers, `llull-compute cloud import`, WASM build, VC-SCN-01..08, 11                                                             | RS-0 (`solver/` workspace)         | 3 wk   |
| M2 Asset + port       | Native octree builder, asset store, `PointCloudPort` (Node, `compute` proxy), `scan_import` transport + CLI, `attach / describe / query / nearest`, VC-SCN-09, 10, 12  | M1                                 | 3 wk   |
| M3 Viewport           | `PointClouds.tsx` LOD streaming, colour modes, crop / section clip, scan-point snap, Scan panel (read-only) — **built (desktop viewport; §13.6)**                      | M2, 09 VIS budgets                 | 3 wk   |
| M4 Fit + pipes        | RANSAC / LM fits in `llull-cloud`, slice, `extract_pipes`, DN snap, `commit_asbuilt_extraction`, `$fromStep` binding (core), VC-SCN-20, 21, 24                         | M2, 01 PSC table API               | 3 wk   |
| M5 Registration       | targets, ICP (`llull-cloud`), records, human gates, VC-SCN-30..32                                                                                                      | M2                                 | 2 wk   |
| M6 Compare            | deviation, design-vs-scan clash (Rust CPU), `check_point_clouds`, AF flags, VC-SCN-40..43, 50..52, 60 (native vs WASM)                                                 | M4                                 | 2 wk   |
| M7 GPU compare (RS-4) | wgpu deviation and clash prune, `device` param, VC-SCN-60 GPU rows                                                                                                     | M6, RS-0 `llull-gpu` / `llull-bvh` | 2 wk   |
| V1                    | centreline tracing, steel fit, batch extraction (native, parallel), COPC / E57 export (native writers), global registration, OCC exact distance, browser offline store | M4–M6, 02 RTE, 06 STA              | 8 wk   |

MVP (M1–M6) is about 16 engineer-weeks. RS1's RS-3 (≈ 6 wk) is the native part of M1, M2, M4 and M5, not extra work; RS-4
is M7 (2 wk, after the MVP).

## 11. Open questions / decisions needed

1. **Q1 — Plan data binding. Settled (TR-SCN-03, §13.14).** Adopted: `{ "$fromStep", "path" }` in core `build_project`. It is needed by every
   pack that has a query-then-commit split (FEA, scan, routing). Owner: core.
2. **Q2 — Cache format. Settled (RS1).** The cache stays the own `nodes.bin` (lossless int32, read by the synchronous
   port without a decoder). The native `laz` crate can encode, so COPC import / export is no longer blocked; it ships
   in V1.
3. **Q3 — Synchronous port in the browser.** Commands are synchronous. The browser store must therefore preload the region
   a query touches (the store's `dispatch` awaits `prefetch(region)` before running the command), or offline mode is
   limited to clouds resident in memory (≤ 10 M points). The numerics run in the `llull-cloud` WASM build either way.
   Decide the UX.
4. **Q4 — Native E57 reader. Settled (RS1).** The Rust `e57` crate in `llull-cloud`; no libE57Format / Xerces-C Node
   addon. The browser uses the WASM build of the same crate.
5. **Q5 — Insulation.** Is the insulation thickness per line (from 08 DAT line list) or given per extraction? It affects
   the DN snap.
6. **Q6 — Real-scan validation set.** No public plant scan with surveyed pipe truth under 5 MB was reachable. The owner
   should supply one anonymised tie-in scan + field measurements for the production gate.
7. **Q7 — Shared numerics. Closed (RS1).** Scan normals run in `llull-cloud`, so the TS solver in
   `domain-cae/thermomech/plane.ts` stays where it is.
8. **Q8 — Scan-to-model registration.** Register a cloud to the _design model_ (ICP against the tessellated design) for
   plants whose design model is trusted. Useful but risky: it hides real deviations. V1 behind a reviewer gate?

## 13. As built (RS-3 / RS-4, 2026-10-19)

### 13.1 Layout

| Layer        | Path                                                                     | Content                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native crate | `solver/crates/llull-cloud`                                              | readers (`read/{e57,las,ascii}.rs`), octree + asset (`octree.rs`, `asset.rs`, `manifest.rs`, `store.rs`), `kdtree.rs` (+ seeded xorshift128+), `linalg.rs` (cyclic Jacobi, LU), `lm.rs`, `normals.rs`, `fit/{cylinder,plane,sphere,circle}.rs`, `slice.rs`, `register.rs`, `distance.rs`, `compare.rs`, `compare_op.rs`, `gpu.rs` (feature `gpu`), `job.rs` / `ops.rs` |
| Job binary   | `llull-compute cloud import <folder>`, `llull-compute cloud op <folder>` | job contracts in the module docs of `job.rs` and `ops.rs`; NDJSON events of `llull-protocol`                                                                                                                                                                                                                                                                           |
| Core         | `packages/core/src/model/pointCloud.ts`                                  | `PointCloudPort`, `CloudManifest`, `CloudOp`, the `ScanModel` slice (`CadDocument.scan`); `ExecutionContext.pointClouds`                                                                                                                                                                                                                                               |
| Plugin       | `packages/domain-aec/src/scan/` (plugin `scan`, toolset `scan`)          | 24 commands (below), `document.ts` (slice validation)                                                                                                                                                                                                                                                                                                                  |
| Host         | `server/src/scan/`                                                       | `scanStore.ts` (store, asset key), `assetReader.ts` (synchronous TS reader of the asset), `pointCloudPort.ts` (Node port: reads in TS, `compute` = `spawnSync llull-compute cloud op`), `scanImport.ts` + `scanTools.ts` (`scan_import`, `scan_list`; CLI `llull scan import FILE`, `llull scan list`); installed by `server/src/fea/context.ts` `serverContext()`     |

Commands: mutating `attach_point_cloud`, `update_point_cloud`, `detach_point_cloud`, `set_scan_crop`, `clear_scan_crop`,
`apply_registration`, `mark_registration_supplied`, `accept_registration` (human gate), `commit_asbuilt_extraction`,
`accept_asbuilt_extraction` (human gate); queries `describe_point_cloud`, `query_cloud_points`, `nearest_cloud_point`,
`measure_cloud`, `slice_cloud`, `fit_primitive`, `extract_pipes`, `compute_registration`, `cloud_to_model_deviation`,
`check_asbuilt_clash`, `check_point_clouds`. `add_pipe_run` gained the optional `asBuilt { extractionId, unverified }`.

### 13.2 Decisions and deviations from §1–§11

1. **No WASM build (owner directive LC1, CLAUDE.md "PRODUCT DIRECTIVE").** TR-SCN-05's browser / no-binary WASM path, the
   `src/ui/services/pointCloudStore.ts` port and Q3 are dropped: llull runs only in the desktop app and the CLI. Without
   `llull-compute`, `scan_import` and every heavy query answer `NATIVE_TOOL_MISSING` with the install hint; the reads that the Node
   port does in TypeScript (`describe_point_cloud`, `query_cloud_points`, `nearest_cloud_point`, `measure_cloud`) work on any asset
   already in the store. VC-SCN-60 (a) "native vs WASM" becomes "native reproducibility": identical asset bytes, fits, ICP
   transforms and deviation sums for any thread count (`tests/octree.rs`, `fits.rs`, `registration.rs`, `compare.rs`).
2. **M3 (viewport) built in the desktop viewport (§13.6)**; `render_view` draws clouds (`clouds` param, SCN-M3c).
3. **Asset key** (decision 1): `sha256("<sourceSha256>\n<importerVersion>\n<canonicalJson(importOptions with defaults)>")`,
   `importerVersion = "llull-cloud@<crate version>/asset-1"`. Options in the key: `format`, `sourceUnit`, `columns`,
   `applyStationPoses`, `checksum`, `maxPointsPerNode`.
4. **Asset layout v1** (§3.1): node offsets are **u32** from the node's grid origin (not i32: the root node's samples span the whole cube),
   then a u32 record-index column, then the attribute columns. LAS / LAZ keep the raw record integers (bit-exact, VC-SCN-09). Float
   sources (E57, ASCII) use quantum **1e-7 m**, ×10 until the extent is below 2^30 codes (finer than §3.1's 1e-5 m, which could not
   meet VC-SCN-12's ±1e-6 m). `sourceUnit` now also scales LAS / LAZ grids (quantum and offset × the unit, the codes stay exact);
   a CRS declaring feet with `sourceUnit=m` warns `SCN_LAS_UNIT_FEET` (`autzen_trim.laz` is in US feet).
5. **In-core octree build.** Counting-sort on 96-bit Morton codes, grid sampling of 128³ cells per node (first point per cell in
   Morton order, no RNG), deterministic for any thread count. Not out of core and no memory map (the workspace forbids `unsafe`, which
   `memmap2` needs): ≈ 60 B/point during import, so §8's 1.5 GB peak is not met above ~25 M points (follow-up).
6. **Fit refinement**: inliers are re-selected until the set is stable (2 to 10 passes) rather than exactly twice: with the adaptive
   RANSAC count, two passes left CYL-B at a fixed point of a mediocre model (axis error 0.076°, 4 500 of 6 000 inliers); iterating
   (local optimisation, Chum, Matas & Kittler, DAGM 2003) gives 0.004° for every seed. `fit_primitive` fits plane / cylinder / sphere;
   circles are fitted in `slice_cloud` (`fit: "circle"`).
7. **Registration frames.** `RegistrationRecord.transform` maps the moving asset frame to the fixed asset frame; `apply_registration`
   sets `moving.transform = fixed.transform · record.transform`. Target seeds are in the document frame. ICP: rejection
   d > max(3 × median, 1e-4 m), trimming to `trimRatio`, overlap = fraction of moving points within 3 × the fixed spacing at the end.
8. **Replay without the asset (TR-SCN-04)**: `attach_point_cloud` takes `assetKey` (sourceSha256 is an optional cross-check) and stores
   nothing derived from the port (name default `scan <key prefix>`, colour mode `rgb`), so a replay with no port gives the same document
   (unit test and server test). A `grid` placement is the site calibration's 2D Helmert (scale included): `CloudReference.transform`
   is affine; registration records are rigid.
9. **Extraction records** keep the native fit in metres in the document frame; `extractionHash` = sha256 of canonical
   `{ kind, cloudId, assetKey, region, fit, snapped, cloudTransform, unverified, unverifiedReasons, provenance }`.
   Unverified = the cloud's registration is `unverified`, or the fit warned `SCN_FIT_LOW_COVERAGE` / `SCN_FIT_HIGH_RMS`.
10. **DN snap (01 PSC not built)**: `packages/domain-aec/src/industrial/piping/pipeSizes.ts` `PIPE_SIZES` (DN 15–600) and
    `OUTSIDE_DIAMETER_TOLERANCE_MM`; insulation thickness per extraction (Q5: a parameter, named default 0). When 01 PSC's table API
    lands, `snapDn` (`scan/extraction.ts`) is the one place to switch.
11. **Distances**: a pipe segment is an open tube (radial distance while the axial projection is inside, distance to the end disk
    beyond); an entity is the union of its primitives (minimum); a mesh is signed by the normal of its nearest triangle (per mesh part;
    no angle-weighted pseudo-normal). Tessellated mode facets pipes / cylinders at `segments` (bound r(1 − cos(π/n)), VC-SCN-42);
    spheres and general solids use display triangles with `modelErrorBound: null` and a reason.
12. **Clash**: the gap of a clear entity is the minimum over points within `searchDistance` (named default 1 m) — required for the
    exact GPU prune; an as-built run committed from the same cloud ignores points within 3 × its fit's median spacing of itself.
13. **GPU (RS-4, M7)**: one WGSL kernel (`gpu.rs`) gives per-point signed distances in f32 relative to the entities' centre; triangles
    are brute force per entity (GPU BVH traversal is RS-6). ε_gpu = 64 · 2⁻²⁴ · L (L the largest local coordinate). Measured on an
    NVIDIA GeForce RTX 4080 Laptop GPU (Vulkan): DEV-A analytic max |d_gpu − d_cpu| = 1.5e-8 m, 64-facet mesh 1.4e-8 m, ε_gpu ≈ 4e-6 m;
    the CLH-A clash with the GPU prune equals the CPU result byte for byte. Ericson's barycentric closest point lost 3.8e-4 m in f32 on
    the 2 m × 1 cm facets, so the shader projects on the plane (edge-side tests) else takes the nearest edge segment. `llull-compute`
    supports `device: "gpu"` only when built with `--features gpu` (else `SCN_GPU_FALLBACK`, CPU numbers unchanged).
14. **Built later**: the `$fromStep` plan binding (TR-SCN-03, §13.14),
    `fit_steel_member` (VC-SCN-23), `commit_slice_geometry`, COPC / E57 export, `llull scan gc`,
    `server/tests/packReplay10scn.test.ts`; left: see §13.10. (`render_view` clouds: built, SCN-M3c.)

### 13.3 Validation status

| VC                                                                | Status                                                                                    | Test                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 01–05 E57 inventory, CRC, empty, encodings, pose                  | pass                                                                                      | `solver/crates/llull-cloud/tests/e57.rs`; 02, 03 also `server/tests/scanImport.test.ts` |
| 06–08 LAS / LAZ inventory, LAZ ≡ LAS, header bounds               | pass                                                                                      | `tests/las.rs`                                                                          |
| 09 large coordinates (bit-exact through the asset)                | pass                                                                                      | `tests/octree.rs`, `server/tests/scanImport.test.ts` (TS reader)                        |
| 10 octree / LOD invariants, identical bytes                       | pass                                                                                      | `tests/octree.rs`, `server/tests/scanImport.test.ts`                                    |
| 11 proprietary refusal                                            | pass                                                                                      | `server/tests/scanImport.test.ts`, `tests/e57.rs`                                       |
| 12 nearest on the coloured cube                                   | pass                                                                                      | `tests/octree.rs`, `server/tests/scanImport.test.ts` (registry command)                 |
| 20a–c cylinders within the CRLB tolerances                        | pass                                                                                      | `tests/fits.rs`, `server/tests/scanNative.test.ts`                                      |
| 21 DN snap                                                        | pass                                                                                      | `tests/unit/scan/extraction.test.ts`, `server/tests/scanNative.test.ts`                 |
| 22 ELB-A centreline trace (2 straights, bend R / angle / PI, r)   | pass                                                                                      | `tests/trace.rs`, `server/tests/scanNative.test.ts`                                     |
| 23 STL-A steel section (IPE 300 first, h / b ±3 mm, axis, centre) | pass                                                                                      | `tests/steel.rs` (pack file), `tests/unit/scan/steelFit.test.ts`                        |
| 24 slice circle                                                   | pass                                                                                      | `tests/fits.rs`, `server/tests/scanNative.test.ts`                                      |
| 30 ICP-A                                                          | pass (own seeded 70 % / σ 0.2 mm draw; the pack's numpy draw is not reproducible in Rust) | `tests/registration.rs`                                                                 |
| 31 TGT-A                                                          | pass                                                                                      | `tests/registration.rs`, `server/tests/scanNative.test.ts`                              |
| 32 degenerate registrations                                       | pass                                                                                      | `tests/registration.rs`, `tests/unit/scan/registration.test.ts`                         |
| 40–43 C2M-A, DEV-A, 64-facet bound, CLH-A                         | pass                                                                                      | `tests/compare.rs`, `server/tests/scanNative.test.ts`                                   |
| 50–52 codes, unverified propagation, review flags                 | pass                                                                                      | `tests/unit/scan/*.test.ts`                                                             |
| 60 (a) reproducibility, (b) GPU clash, (c) GPU deviation          | pass (a re-scoped, decision 1)                                                            | `tests/*.rs`, `tests/gpu_parity.rs`, `server/tests/scanNative.test.ts`                  |

### 13.4 Open questions (§11) decided

Q1 deferred (core). Q2 settled (own cache, u32 offsets). Q3 dropped (no browser, LC1). Q4 settled (`e57` crate). Q5 decided: a
parameter per extraction (`insulationThickness`, named default 0). Q6 open (owner). Q7 closed. Q8 deferred to V1.

### 13.5 Crates and licences (RS1 §2 rule 7)

`e57` 0.11.13 (MIT), `las` 0.11.1 (MIT) with `laz` 0.13.0 (Apache-2.0), `libm` 0.2 (MIT / Apache-2.0), `chrono` (via `las`,
MIT / Apache-2.0), `wgpu` 25 (MIT / Apache-2.0, feature `gpu`). Nothing GPL. Test data: the pack's files (licences in
`validation/data/licenses/`) and clouds generated in the tests.

### 13.6 Viewport (M3, 2026-11-03)

| Piece          | Path                                                                                                | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Streaming      | `src/ui/viewport/3d/scan/useCloudStreaming.ts`                                                      | one hook per cloud: describe → tile grid → budgeted box queries → drawn tiles; re-plans 200 ms after the camera settles (09 VIS "refine after idle")                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Transport      | `scan/cloudClient.ts`                                                                               | the existing read-only commands over the command bus (`POST /command`): `describe_point_cloud`, `query_cloud_points` (`region: box`, `lod: budget`); no new route. No backend (`liveStatus` not connected) → panel says "No backend", nothing drawn                                                                                                                                                                                                                                                                                                                                  |
| LOD            | `scan/tileGrid.ts`, `scan/lodSelect.ts` (pure)                                                      | ≤ 32 near-cubic tiles per cloud; a tile is one query whose budget is its level (2 k, 8 k, 32 k, 128 k points). Every visible tile gets level 0 first (parents before children), then levels rise one step at a time, biggest projected size first, while Σ budgets ≤ the point budget (500 k – 3 M, default 1 M; §8 targets 30 fps at 3 M). Wanted level = projected area / (3 px)²; tiles outside the frustum or under 4 px are not drawn                                                                                                                                           |
| Colour         | `scan/colourModes.ts` (pure)                                                                        | elevation (viridis), flat, and rgb / intensity / classification (ASPRS palette) when a tile carries the column; a missing column falls back to elevation and the panel lists the mode as "(no data)"                                                                                                                                                                                                                                                                                                                                                                                 |
| Crop / section | `scan/cropFilter.ts`, `ClippingPlane.tsx`                                                           | document crop boxes (`set_scan_crop`, keep inside / outside, per cloud) are applied on the CPU when the tile buffers are built (UI toggle). The section plane is the renderer clipping plane, which already cuts the points. Deviation from §7 ("shader clip planes"): CPU filtering handles any number of crops and both senses without per-material plane juggling                                                                                                                                                                                                                 |
| Render         | `PointClouds.tsx`                                                                                   | one `THREE.Points` per resident tile, positions float32 relative to the tile origin, mounted in the floating-origin group                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Snap           | `scan/pointSnap.ts` (pure), `scan/scanSnap.ts`, `snap3d.ts` type `scan-point`, `TransformGizmo.tsx` | during a gizmo translate drag the cloud point nearest on screen to the handle within 12 px wins over the grid (never over an object snap). Tiles near the pointer are culled by bounding sphere; a tile of ≥ 1 000 points is searched through a kd-tree built in a Web Worker (SCN-M3d, `scan/kdTree.ts`, `kdTree.worker.ts`, `kdTreeCache.ts`), with the linear scan while the tree builds or when no worker exists. Nodes are pruned by the screen rectangle of their projected box (1 px slack), so the answer equals the linear scan (equality test on random tiles and cameras) |
| Panel          | `src/ui/panels/scan/ScanPanel.tsx`, store `scanViewStore.ts`                                        | read-only: clouds with status, drawn / total points, registration status; colour mode, point budget, crop and snap toggles (UI state, not the document). Tab `scan` joins the rail once a cloud is attached                                                                                                                                                                                                                                                                                                                                                                          |

Gaps: **(1) per-point attributes — closed (SCN-M3b)**: `query_cloud_points` takes `attributes` (subset of `rgb`, `intensity`, `classification`) and returns one
column per requested attribute the asset has, one entry per returned point in point order (`rgb` = flat `[r, g, b, …]` 0–255, `intensity` = u16 as stored: LAS raw, E57 / ASCII
scaled to 0–65535 at import, `classification` = ASPRS code); absent ones are listed in `data.missingAttributes`. The columns were always written to `nodes.bin` by `llull-cloud`;
only the TypeScript `AssetReader` dropped them (it read positions and record indices). `cloudClient.parseTileAnswer` already reads these keys. Budgets / caps unchanged; rgb adds
about 4 bytes per point to the JSON. **(2)** the answer is JSON (≈ 1 MB per 30 k points), adequate for
≤ 3 M resident points; a binary route is the follow-up if the 150 ms p95 fetch of §8 is missed. **(3)** a refined tile replaces its coarser answer (no
shared parents), so the budget counts the finest answer per tile. **(4)** EDL — closed (SCN-M3d), below; the shader section-box clip is not built; **`render_view` clouds — closed (SCN-M3c)**, below.

**EDL, kd-tree snap, benchmark (SCN-M3d).** _EDL_ (`scan/edlShading.ts`, `EdlPass.tsx`; Scan panel toggle "Eye-dome lighting", on by default, UI store `edl`): no postprocessing dependency was added. Before each frame `EdlPass` draws only the cloud layer (tiles join three.js layer 3; camera layer mask switched for the pass) with a depth override material into a float render target (view depth, honours the renderer clipping planes), and the cloud `PointsMaterial` multiplies its colour by `exp(-Σ max(0, log2 z − log2 zₙ) / 4 · 300 · strength)` over four neighbours 1.4 px away (Boucheron and Rosenlicht 2006; Potree constants, strength 0.4). Only the cloud material samples the target, so solids are unchanged. Cost: one extra draw of the resident tiles per frame; the pre-pass uses the last cloud's point size. _Snap_: see the Snap row. _Benchmark_: opt-in `LLULL_SCAN_BENCH=1 npx vitest run tests/unit/scanViewport/scanBench.test.ts`, CPU only (synthetic uniform tiles, 24 visible tiles, one machine, median):

| Drawn points | LOD plan | tile buffers (all) | kd build (all, in worker) | snap linear | snap kd-tree |
| ------------ | -------- | ------------------ | ------------------------- | ----------- | ------------ |
| 0.96 M       | 0.03 ms  | 51 ms              | 392 ms                    | 18.4 ms     | 0.9 ms       |
| 1.92 M       | 0.02 ms  | 70 ms              | 841 ms                    | 27.1 ms     | 1.6 ms       |
| 2.98 M       | 0.02 ms  | 105 ms             | 1 225 ms                  | 36.9 ms     | 0.6 ms       |

Not measurable headless: GPU draw cost and frame time (30 fps at 3 M, EDL pre-pass cost) and the 150 ms p95 tile fetch (needs the backend); both still need a desktop measurement. Not verified in the desktop app in this task (EDL shader and the module worker load are untested on a real GPU / packaged `file://`; the worker failing falls back to the linear scan, EDL failing is visual only).

**`render_view` clouds (SCN-M3c).** Usage: `overlay: 'clouds', overlayOptions: { clouds: { maxPoints?, colour?: elevation | rgb | intensity | classification, pointSizePx? } }` (budget 100–200 000, default 20 000, about 0.3 MB of SVG at 20 k and 2.8 MB at 200 k; size 1–8 px, default 2). Core knows no cloud: `RenderOverlay.paramsSchema` (zod, per kind) validates the kind's entry of the generic `overlayOptions` at run time (unknown kind, a kind without options, an unrequested kind or invalid options: `CMD_INVALID_PARAMS` with path `overlayOptions.<kind>.<field>`); the tool schema stays static, so per-kind options are documented in the plugin tool docs (`query_cloud_points`). The drawing is the scan plugin overlay `clouds` (`packages/domain-aec/src/scan/cloudOverlay.ts`); core hands the overlay narrow `ports.pointClouds` (from `ctx`), its validated `options`, `cutKeep` (section box and `cut` without `entityIds`), `dim` (review shading with a selection) and `size`. Each visible attached cloud is read with `lod: budget` (share = maxPoints / clouds; 4× when a crop or cut applies, so a region keeping under 25 % is under-sampled), moved by its transform exactly as `query_cloud_points` does, cropped by `set_scan_crop` boxes (per cloud) and the cut, thinned to the share by evenly spaced picks in canonical order (deterministic), projected with the solids' projector and drawn as zero-length round-capped SVG paths, one per quantised colour (viridis 32 steps, grey intensity, ASPRS classes, rgb at 4 bits per channel). A cloud without the requested column falls back to elevation (named in the summary). Same overlay layer for `raster` and `vector` modes (SVG over the PNG). Dimmed (opacity 0.3) under `shading: 'review'` with a selection. With `isolate` a cloud is drawn only when the isolate list names its cloud id. The report is `data.overlays.clouds.detail` = `{ maxPoints, colour, pointSizePx, drawn, clouds: [{ cloudId, colour, queried, cropped, sampled, offscreen, drawn, truncated, note? }], skipped?, note }`, and `note` is appended to the summary. Without a port, with no cloud attached, all hidden or an unreadable asset: nothing is drawn and the note says why (kernel-optional). Limits: orthographic views only (perspective and turntable say so), marks are drawn over the picture (not occluded by solids), and the view is framed by the document entities, not by the clouds.

### 13.7 Centreline trace (SCN-V1a, 2026-11-04)

`trace_pipe_centreline` (read-only, toolset `scan`; plugin `scan/traceCommand.ts`) runs the native op `trace` of `llull-cloud` (`fit/trace.rs`,
`fit/bend.rs`, `normals.rs pca_normals_within`) behind the existing job contract (`llull-compute cloud op`, `kind: "trace"`; the host lifecycle is the
`PointCloudPort` one: timeout kills the process tree, the job folder is removed, a failed op commits nothing). There is no TypeScript fallback (§13.2
decision 1): without the binary the command answers `NATIVE_TOOL_MISSING`. Params: §4.2 plus `region` (default: a sphere of `maxLength` around the seed, default
50 m), `insulationThickness` / `toleranceMm` / `sizeTable` (the DN snap of `extract_pipes`), `seedRadius` (0.5 m), `skewTolerance`, `minRadius` / `maxRadius`,
`noiseSigma` / `distanceThreshold` / `normalThresholdDeg`, and `rngSeed` (the RANSAC seed: the point `seed` takes the spec's name, so the number is renamed;
the job params are `seedPoint` and `seed`).

Algorithm as built (deviations from §5.6 in bold):

1. **Seed cylinder.** Seeded RANSAC cylinder (`fit::cylinder`) on the points within `seedRadius` of the seed; if the dominant cylinder is not the one the seed lies
   on (axis distance > 1.6 r + band), the window is halved (three times) before refusing (`SCN_FIT_NO_MODEL`; the first failure is reported).
2. **March.** Windows of half-length `step` (default 2 r) every `step` along the axis. Each is a **fixed-radius** least-squares axis fit (2 offsets, 2 tilts, LM)
   on the points on the predicted surface (wide band 0.25 r on the first pass, then the inlier band), both directions from the seed. A leg ends on a turn above
   `bendDetectionDeg` against the leg's running direction (or a lateral shift above r / 2), on fewer than 30 window points, or on a radius step above 15 % (free-radius
   LM on a window that sees at least 120 degrees). **When the windows run out, a probe past the last window looks for a coaxial pipe of another radius** (at least 90
   points, radial MAD below 5 %): that is the reducer; without it the end is `no_points`.
3. **Leg refit.** Free-radius LM on every surface point of the leg's range (re-selected twice on 3 rms), ends from the 0.2 % / 99.8 % axial quantiles.
4. **Next straight.** **Not the cylinder RANSAC of `fit_primitive`** (its PCA normals use k = 20 neighbours, which at 5 000 to 10 000 points / m² span most of the
   tube and fail): a radius-constrained RANSAC (±15 % of r) on the points within 25 r of the leg end that the leg does not explain, with normals from the neighbours
   within 0.6 r (the scale follows the pipe, not the density). The candidate is oriented away from the end, marched and refitted as a leg of its own, and accepted
   only if it is at least 2 steps long (a shorter one is the chord of the bend), its turn is in (bendDetectionDeg, 170] degrees, the **refitted** axes meet ahead of the end
   within `skewTolerance` (**default max(1 mm, r / 10), not the spec's flat 1 mm: a 1 mm gap is below the axis uncertainty of a one-sided scan**; else
   `SCN_TRACE_SKEW`, the trace stops) and the PI is at most 15 r ahead.
5. **Bend = torus.** The plane normal d₁ × d₂ and the PI (closest approach of the axes) are fixed by the two straights; the bend radius R is the one free parameter: a log
   grid over [0.5 r, min(12 r, 15 r / tan(θ / 2))], then golden section, on the truncated cost Σ min(e², (3 band)²), e = distance to the whole path (ray, arc, ray) − r over
   the points near the PI. Reported: R, angle, PI, centre, tangent points, tube radius, arc inliers and rms; `radiusMeasured` is false (warning
   `SCN_TRACE_BEND_RADIUS_UNMEASURED`) on a search bound or below 20 arc points. If two neighbouring straights are parallel (no intersection point) the trace ends after the first of them (`SCN_TRACE_SKEW`, end reason `bend_not_continued`) rather than shifting later bends onto the wrong straight. Both chains (before and behind the seed) are traced; the result runs from the
   lexicographically smaller end, so it does not depend on the orientation RANSAC gave the first axis.
6. **Output.** `centreline` (start, PIs, end, document units), `straights[]`, `bends[]`, `intersectionPoints[]`, `reducers[]`, `diameter` (length-weighted mean
   of the straights' radii, 2 x; spread, or rms / sqrt(n) for one straight), `rms` (all inliers), `ends` (why each end stopped: `no_points`, `radius_change`,
   `bend_not_continued`, `max_length`, `max_legs`), the DN snap, warnings, and `extractions[0].extraction`. **The command creates nothing**: a query stays read-only
   (TR-SCN-04); `commit_asbuilt_extraction` takes the extraction and, when `fit.centreline` is present, routes ONE `add_pipe_run` through every PI (bends at the
   interior points, the measured bend radii stay in the stored `fit.bends` for 02 RTE). The hash covers the centreline (tamper check).

Oracle (VC-SCN-22, ELB-A, sigma 1 mm, 6 500 points; pack tolerances r +-1 mm, R +-10 mm, angle +-1 degree, PI +-5 mm), release build: R 152.40 mm (truth 152.4),
angle 89.991 degrees, PI error 0.03 mm, straight radii 57.17 / 57.12 mm (truth 57.15), lengths 1.497 / 0.999 m, rms 0.98 mm, 1 493 arc inliers, 80 ms.
Further seeded synthetic oracles (`tests/trace.rs`): a one-sided 200 degree scan of a DN200 S bend (two 60 degree bends R 0.4 m: angle +-1 degree, R +-40 mm, PI +-6 mm),
a vertical-to-horizontal elbow traced from the middle of the pipe (R 0.2 m +-20 mm, PI +-5 mm, ends +-20 mm), a reducer (reported with the radius before / after),
a parallel pipe plus uniform clutter, a skewed second leg (`SCN_TRACE_SKEW`, the trace stops), the failure codes, bit-identical results for any thread count, and the op job
(including `SCN_QUERY_LIMIT` and `NATIVE_JOB_INPUT`). Limits: the next straight needs at least 15 % of the points around the end to belong to it (heavy clutter: seed the
trace again on the next straight); legs shorter than 2 steps are not found; a 3D bend where the two straights are not coplanar with the arc stops with `SCN_TRACE_SKEW`.

### 13.8 PLY import (SCN-V1b, 2026-11-04)

`llull-cloud/src/read/ply.rs`: `ascii`, `binary_little_endian` and `binary_big_endian` PLY 1.0, detected by the `ply\n` signature (any extension; a `.ply` without the
signature is `SCN_FORMAT_UNSUPPORTED`). `llull scan import FILE.ply [sourceUnit=mm]` (PLY carries no unit: `sourceUnit` as for XYZ, default m). Vertex properties:
`x y z` of any numeric type (char / uchar / short / ushort / int / uint / float / double and the int8 … float64 spellings), optional colour (`red green blue`, else
`r g b`, else `diffuse_*`: uchar as is, ushort / 257, float 0..1, other integers clamped to 0..255), `intensity` (or `scalar_intensity`; uchar x 257, ushort as is, others
scaled from the observed range to 16 bits as the ASCII reader does) and `nx ny nz` (stored as float32 normals). Every other property (`alpha`, `confidence`, vendor
fields) and every other element (faces, edges) is skipped, in elements declared before the vertices too (rows with lists are walked one by one). `record_index` is the
vertex index. A list property inside the vertex element is refused. Throughput (release, parse only): 20 Mpoints/s binary, 4.3 Mpoints/s ascii (2 M points, xyz + rgb).

Untrusted-input table (limits are named constants of `ply.rs`, every row has a case in `tests/ply.rs`; each refusal is a stable code, never a panic, under 2 s):

| Input                                                                                                                                                                                                                  | Behaviour                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header above 64 KiB, a line above 4 KiB, more than 1 024 header lines                                                                                                                                                  | `SCN_PLY_HEADER`; the header is read through a bounded reader, never whole                                                                                 |
| More than 64 elements, more than 64 properties in one element                                                                                                                                                          | `SCN_PLY_HEADER`                                                                                                                                           |
| Unknown format / version / property type, a count that is not an unsigned integer, a property before an element, garbage line, no `end_header`, no vertex element, no x y z, **a list property in the vertex element** | `SCN_PLY_HEADER`                                                                                                                                           |
| A vertex count that the file cannot hold (4 billion in 100 bytes)                                                                                                                                                      | `SCN_PLY_TRUNCATED` before anything is allocated: binary compares count x row size with the bytes left, ASCII needs one byte per row; reserves cap at 2^20 |
| A vertex count above 2^32 (the record index is u32)                                                                                                                                                                    | `SCN_IMPORT_TOO_LARGE`                                                                                                                                     |
| A list whose count claims billions of items, a file cut inside a record                                                                                                                                                | `SCN_PLY_TRUNCATED` (every skip is checked against the bytes left)                                                                                         |
| ASCII row above 64 KiB, a token that is not a number, fewer values than declared                                                                                                                                       | `SCN_PLY_PARSE`                                                                                                                                            |
| NaN, infinite or beyond 1e7 m (after the unit scale) coordinates                                                                                                                                                       | the vertex is dropped and counted (`dropped`, warning `SCN_PLY_DROPPED`); all dropped: `SCN_CLOUD_EMPTY`                                                   |

Host: `scan_import` runs the same `llull-compute cloud import` job (atomic store, timeout, no asset left on failure: `server/tests/scanImport.test.ts`); the document
type `CloudFormat` (`@core/model/pointCloud`) gained `'ply'`. New codes (§7.2): `SCN_PLY_HEADER`, `SCN_PLY_TRUNCATED`, `SCN_PLY_PARSE` (fail), `SCN_PLY_DROPPED` (warn).

### 13.9 Pack and go (SCN-V1c, 2026-11-04)

`llull pack OUT.zip [--doc FILE] [--with-scans] [--store DIR] [--max-bytes N]` and `llull unpack ARCHIVE.zip [--to FILE] [--store DIR] [--force]`
(`server/src/cli/pack.ts`, `server/src/scan/scanPack.ts`; file based: a document open in the desktop app is saved first, `--app` / `--server` are a usage error).
Without `--with-scans` the archive carries the document and lists the asset keys it references; with it, the assets of the local store too.

Archive: `pack.json` (canonical JSON: version 1, the document's sha256, the referenced keys, and per packed asset its source name, point count and every file with size and
sha256), `document.llull` (the saved file byte for byte) and `scans/<assetKey>/{manifest.json, hierarchy.bin, nodes.bin[, source.sha256]}`. Entries are STORED with fixed
timestamps, so the same document and assets give the same archive bytes (tested). Points are never copied into the document; the archive is only the transport.

- **Pack refusals** (nothing is written): unreadable or non-llull document `SCN_PACK_DOCUMENT_UNREADABLE`; with scans, a referenced asset absent from the store or not
  readable `SCN_PACK_ASSET_MISSING` (every key named, with "run `llull scan import`"); an asset whose node block fails its CRC-32 `SCN_PACK_ASSET_CORRUPT`; more than
  `--max-bytes` (default 1 GiB: the zip is built in memory without ZIP64) `SCN_PACK_TOO_LARGE`.
- **Unpack = untrusted archive.** The zip is read with a byte cap (and ratio 1: only STORED data is accepted), only the entry names `pack.json`, `document.llull` and
  `scans/<64 hex>/<one of the four file names>` are accepted (anything else, including `..` and absolute paths, is `SCN_PACK_INVALID`), `pack.json` is validated field by
  field and every listed path must belong to its own asset key, then every file is checked against its size and sha256 (`SCN_PACK_CHECKSUM`) and each new asset is staged in
  a `.tmp-` folder of the store and must read back through `AssetReader` as that key before ANY rename (a failure installs nothing and writes no document). Assets
  already in the store are kept (content addressed); an existing target document is `SCN_PACK_EXISTS` unless `--force`. Assets referenced but not packed are reported
  (`notIncluded`) with the import hint.
- The archive is checked structurally BEFORE anything is read (`scanPackZip.ts`): entries must be STORED (no deflate), have unique names, no symlink attribute, equal central and local sizes and names, and `document.llull` must parse as a llull document. The archive and the document are `stat`ed against `--max-bytes` before they are read (`SCN_PACK_TOO_LARGE`). A table of zip-level mutations of a valid pack (deflate, size lie central / local, name mismatch, symlink, offset into the void, duplicate name, not-a-document) is a clean `SCN_PACK_INVALID` that leaves the store and the target untouched.
- Tests (`server/tests/scanPack.test.ts`): refusals, name traversal, malformed manifests, tampered document / file, byte cap, invalid asset content with a right hash, CLI
  usage, byte-reproducible packing of two real clouds (CYL-A, CLH-A), unpack into an empty store with the files equal to the source store's, re-unpack ("already there"),
  a bit flip inside the archive, a corrupted block at pack time.

### 13.11 Steel member fit (SCN-V1d, 2026-11-21)

`fit_steel_member` (read-only, toolset `scan`; `scan/steelFitCommand.ts`) runs the native op `steel` (`llull-cloud/src/fit/steel.rs`). The catalogue stays in
TypeScript: the command sends the outer outline of every profile of `families` (default IPE, HEA, HEB, UPN, C, SHS, RHS, CHS, L; FL / RD only when named) in
metres, and Rust does the numerics. Axis: the largest-variance direction of the region (sign fixed), or `axisHint` (a finite vector, norm > 1e-9). No face-plane
refinement of the axis is built: PCA only, so WITHOUT a hint the fit refuses `SCN_STEEL_AXIS_AMBIGUOUS` when the two largest variances are within 2x or the axial extent
is under 3 x the larger in-plane extent (a stub: IPE 300 at 0.4 h, 1.3 h, HEA 300 at 1.1 h in `tests/steel.rs`). Section points are projected onto the plane through the centroid (stride subsample to 1 500
points) and every outline is scored by RMS(min distance point to outline) with the outline centred on the 0.5 % / 99.5 % percentile box of the rotated points,
over a roll search (coarse 5° on 300 points, golden section ±5° on all) for BOTH viewing directions (the unequal angle is chiral: the second direction reverses
the axis, so every candidate carries `axisDirection`, `depthDirection`, `widthDirection` with width x depth = axis). A roll is tried only when the rotated extents are
within 30 % of the outline's. h and b are the rotated extents of the best orientation. The command derives the `add_steel_member` roll from the depth direction with
the sweep-frame convention (`shared/mesh.ts`) and returns `addSteelMember = { profile, start, end, roll, levelId? }`: `add_steel_member` reads z relative to its level, so the command takes `levelId` (default the active level,
else the first; unknown: `SCN_PARAM_INVALID`) and subtracts that level's elevation (`axis` / `member` stay absolute; the test creates the member on a level at 3.6 m and compares position and frame). `tw` / `tf` are measured for I sections and `null` with a reason otherwise (§13.12). Refusals: < 30 points `SCN_FIT_TOO_FEW_POINTS`, section under 1 cm `SCN_FIT_NO_MODEL`, no outline within the
extent gate `SCN_STEEL_NO_CANDIDATE`; warnings: `SCN_STEEL_NO_MATCH` (best score above the inlier band: built-up section) and `SCN_STEEL_LOW_COVERAGE` (under 80 % of the best
outline's perimeter has scan points within the band: occluded / one-sided, h, b and centre are of the visible part, the fit is unverified; no translation refinement per roll is
built). Job caps (`NATIVE_JOB_INPUT` naming the field): 512 outlines, 3 to 256 finite vertices per loop with a non-zero box, names of 64 characters, `maxCandidates` 1 to 100. The commit of a steel extraction and the `$fromStep` path of SC-SCN-05 are §13.12. VC-SCN-23 on the pack file STL-A: IPE 300 first, h / b within 3 mm, axis within 0.26° (asserted), centre within 3 mm.

### 13.12 Steel as-built commit, face-plane axis, tw / tf (SCN-V2, 2026-11-21)

**1. `commit_asbuilt_extraction` for steel members** (`scan/steelCommit.ts`, called from `extractionCommands.ts` after the common hash / cloud / stale / duplicate checks, so
the pipe semantics and the human gate are unchanged). `fit_steel_member` now returns `data.extractions[0] = { profile, unverified, extraction }`; `extraction` is a hashed
record of kind `steel_member` (`ExtractionRecord.kind: 'pipe' | 'steel_member'`) whose `fit` holds `profile, start, end, direction, length` (metres, document frame), `roll`
(the `add_steel_member` roll), `depthDirection, widthDirection, hMm, bMm, twMm, tfMm, scoreMm`. The commit writes the extraction record into the document FIRST and then runs `add_steel_member` through `execute` with `asBuilt: { extractionId,
unverified }`; `add_steel_member` refuses an `asBuilt.extractionId` that is not in `doc.scan.extractions` (the flag cannot be forged by hand; the record's `createdElementIds` are filled after). `add_pipe_run` keeps its unchecked `asBuilt` (Left) (new optional field on `add_steel_member` and `SteelMemberElement`, validated like the pipe's), z relative to `levelId` (default active level). New param `role`
(default `column` when the axis is within 15 degrees of vertical, else `beam`). The record keeps `createdElementIds`; `accept_asbuilt_extraction` is unchanged (same ledger, same
`SCN_HUMAN_GATE` for agents), and replay re-creates the member from the stored numbers without the cloud (TR-SCN-04).
Designation rule (`normaliseDesignation`, also used by `findProfile`): upper-case, whitespace, hyphens and underscores removed, so "IPE 300", "ipe-300", "IPE_300" all map to
`IPE300`. A designation that is still not in the catalogue is refused `SCN_STEEL_PROFILE_UNKNOWN` naming it, document unchanged. `$fromStep` of SC-SCN-05 resolves
as `extractions.0.extraction` (the plan JSON is corrected from `extractions.0`; `tests/unit/scan/steelCommit.test.ts` walks that exact path). The `$fromStep` binding itself
(TR-SCN-03, `build_project`) is §13.14: SC-SCN-05 runs as one plan.

**2. Face-plane axis refinement and tw / tf** (native, `llull-cloud/src/fit/steel_faces.rs`; release build only, like the rest of `steel`). After the best placement the points are
assigned to the faces (edges of the best outline longer than 20 mm) by nearest edge within a band of 5 % of the smaller section dimension (a band at the noise level truncates the points
on the response of the plane being fitted: the axis then freezes short of the truth; the wide band keeps the passes contracting, asserted: 0.6 degree hint error -> within 0.2 degree). A plane is fitted
per face (smallest eigenvector of its scatter, at least 30 points) and the axis is the direction least aligned with the plane normals (smallest eigenvector of the point-weighted sum of n nᵀ);
at least two non-parallel faces are required. The section is re-projected on the refined axis and re-ranked, up to 8 passes, until the move is under 0.005 degree; a pass whose best
profile changes or whose score is more than 2 % worse than the PRINCIPAL-axis fit (pass 0, not the previous pass) stops the loop. The 5 degree limit is on the TOTAL move from the principal (or hinted) axis and is checked BEFORE a pass is kept: past it the whole refinement is dropped, the principal axis and its candidates are returned and `axisRefinement` is `applied: false` with "... in total, over the 5 deg limit: kept the principal axis" (tests/steel.rs: a 0.45 m member with hints 2 to 5 degrees off is refined to within 0.3 degree of the truth, hints 6 and 8 degrees off keep the hint axis exactly, a 12 degree hint on a long member is SCN_STEEL_NO_CANDIDATE). Observed limit of the method: a 12 degree hint on the SHORT member still converges to a nearby local fit 2 degrees from the hint, inside the limit; the hint is the caller's responsibility. Result `axisRefinement { applied, deltaDeg (total), faces,
facePoints, residual, reason }` (residual = RMS point-to-own-plane distance, metres). It also repairs a tilted `axisHint` (hint 0.6 degree off -> axis within 0.2 degree of the truth, `tests/steel.rs`); a hint
so far off (12 degrees) that the section is not found is refused / not refined, never silently bent.
tw / tf (I sections only: IPE, HEA, HEB outlines carry catalogue `tw`, `tf` into the job, which only place the sampling windows): the web faces are the medians of the points near x = +/- tw/2 over the
central 70 % of the clear height, the flange faces the medians of the points near the outer and inner y of each flange over the middle 70 % of the outstand (fillets excluded). `measured` carries
`twMm, tfMm, twResidualMm, tfResidualMm` (RMS scatter of the plate's points about its two face positions), `twCatalogueMm, tfCatalogueMm`. A plate is reported only when its two faces are at least 5 residuals apart and
each has 20 points: otherwise `null` with `twTfReason` ("one-sided", "not separately resolved"). This matters: on the pack's STL-A (faces seen from +x / +z) the web is a single face, the naive gap of its two noise halves
is 1.9 mm, and the guard refuses it; the flange (both faces seen) is measured 10.66 mm against 10.7 mm. Comparison with the catalogue: `SCN_STEEL_THICKNESS_MISMATCH` warns by profile and plate when
|measured - catalogue| exceeds the fit's own inlier band (3 x noiseSigma, else 2.5 x median spacing; `threshold.value`). Justification: below that band the difference cannot be told from the face-position noise and the window
truncation of the estimate, and it is the same band that already decides inliers and `SCN_STEEL_NO_MATCH`; no mill-tolerance table (EN 10034) is used, because the offline source set holds none (sources.md S16 lists only the nominal dimensions).
The warning makes the extraction unverified (`fit quality: SCN_STEEL_THICKNESS_MISMATCH`), like `SCN_STEEL_LOW_COVERAGE`. Algorithm version string `<binary>/steel-2`.

**3. End to end through the real binary** (`server/tests/scanNative.test.ts`, describe "scan steel member on llull-compute"; skipped by tool without `llull-compute`, found at `solver/target/{compute,release}`
or `LLULL_COMPUTE`; build `cargo build --release -p llull-compute` in `solver/`; the `llull-cloud` crate is its library): (a) STL-A with the SC-SCN-05 region: IPE300 first, h / b within 3 mm, axis within 0.2 degree,
refinement applied on >= 4 faces, web unresolved with its reason, flange 10.7 +/- 1.5 mm, no mismatch warning, then `commit_asbuilt_extraction` -> beam IPE300 with the section centre within 3 mm, replay-equal; (b) a generated two-sided IPE300
with an 11 mm web (12 000 points, sigma 0.4 mm): tw 11 +/- 0.5 mm, tf 10.7 +/- 0.5 mm, exactly one `SCN_STEEL_THICKNESS_MISMATCH` naming "IPE300 web thickness tw".

Tests: `llull-cloud/tests/steel.rs` (17: thickness with residual, thicker web, no tw/tf outline and bad pair refused, sparse web, tilted hint pulled back, far hint not refined, PCA axis within 0.1 degree, STL-A one-sided),
`tests/unit/scan/steelCommit.test.ts` (thickness / refinement data, mismatch warning, non-I null, `$fromStep` path, "IPE 300" -> IPE300, level elevation, column / role, unknown profile by name, tamper, unverified, human gate, replay, purity).
Native replies are validated by the command: a missing / non-positive / non-finite `threshold.value` is `NATIVE_PROTOCOL`; `tw` / `tf` need finite > 0 values, residual >= 0 and an integer sample count, else null with a "malformed" reason; `axisRefinement` is picked field by field (null when mistyped). `ExtractionRecord.fit` documents which steel fields are millimetres (`hMm, bMm, twMm, tfMm, scoreMm`) and which metres. `BY_NAME` of the catalogue is keyed by `normaliseDesignation` (a test pins that the normalised names are unique).
Left: the same record-before-element guard for `add_pipe_run`; for UPN / C / hollow / angle sections tw / tf are `null` (the plate model is I only); batch extraction; COPC / E57 export (needs an independent reader, see §13.10); `llull pack --with-scans`; global registration.

### 13.13 Global registration without targets (SCN-V2, 2026-11-30)

Audit first (2026-11-30, code + tests): already built and green: `llull pack --with-scans` (`server/src/scan/scanPack.ts`, `cli/pack.ts`, `server/tests/scanPack.test.ts`),
steel `commit_asbuilt_extraction`, the designation normaliser ("IPE 300" = `IPE300`, `SC-SCN-05` resolves as `extractions.0.extraction`), face-plane axis refinement, tw / tf, and
the native steel end to end (`server/tests/scanNative.test.ts` "scan steel member on llull-compute", run against a freshly built `llull-compute`). So §13.12 "Left" is stale for those.

**FR-SCN-24 built**: `compute_registration` methods `global` and `global+icp` (op `register_global`, `llull-cloud/src/global.rs`, `tests/global.rs`). Pipeline: both clouds in the
document frame -> voxel downsample (voxel = scene diagonal / 60, at least twice the median spacing, grown x1.3 until each cloud has <= 6000 cells; `voxelSize` overrides, document units) -> PCA normals
(2 voxel radius) -> sign-invariant FPFH-style features (Rusu 2009 structure: SPFH of the 5 voxel neighbourhood + distance-weighted neighbour SPFH; per pair the three UNSIGNED
angles |n_s.d|, |n_t.d| sorted, |n_s.n_t|, 8 bins each: 24 values; unsigned because normal orientation is not reproducible across partial scans) -> mutual nearest feature matches that also pass a 0.9 ratio test ->
seeded RANSAC (`ransacIterations` 1 to 1,000,000, default 20000; seed 0 to 2^32 - 1, default 1; triples with edges >= 3 bands, edge ratio >= 0.9, sine >= 0.2; Horn 1987; inlier band 1.5 voxel) -> the alignment is CHOSEN by geometric overlap, not by match count.
Candidates: while sampling, a hypothesis with >= 15 % of the running best's matches is kept in at most 512 slots, one per loosely distinct pose (a noisy copy of a stored pose replaces it only when stronger, so near-copies of the best cannot fill the slots;
the weakest is evicted); memory is bounded by the slots, not by the iteration count. Candidates are refit on their inliers, tight duplicates dropped (<= 64 kept), polished by 6 closest-point steps on the feature points (noisy copies converge onto one pose), and scored by `overlap` (the
fraction of the moving feature points within the band of the fixed cloud). Acceptance: best support >= 6 matches and >= 10 % of the matches, else `SCN_REG_GLOBAL_NO_MATCH` (a sphere, two lone pipes); fewer than 100 points in a cloud is `SCN_REG_GLOBAL_TOO_FEW_POINTS`.
Chosen alignment: the candidate with the best overlap on the DISTINCTIVE moving points (not on a flat patch: the share of neighbour pairs with nearly parallel normals under 85 %, so edges, corners, curved surfaces), then overall overlap, then match count. A flat floor or wall
slides onto itself, so overall overlap alone barely discriminates (1.000 in every probe scene); a pose that misplaces the pillars scores low on the distinctive points.
Ambiguity: a symmetric scene gives each copy of the moving cloud's geometry the same features, and the strict (mutual + ratio) matching assigns it to one twin, so the rival never appears among the strict matches. A second pass therefore takes the two nearest fixed
features of every moving feature WITHOUT the ratio / mutual filter, drops the pairs the chosen alignment already explains, runs the same RANSAC on the rest and scores its candidates the same way. A rival is an alignment that, after the same polish, (1) is more than 1 band (1.5 voxels) or 3 degrees from the chosen one,
(2) keeps >= 90 % of the chosen distinctive overlap and (3) has a BARRIER: five poses interpolated between the two (rotation slerped about the relative axis, translation linear) are scored on the distinctive points at half the band, and one of them falls below 90 % of the lower endpoint. A one-bay shift along repeated pillars crosses
such a dip; a noisy near-copy of the chosen pose does not (an earlier RMS and fixed 8 degree / 2 band test refused 6 of 10 asymmetric rooms at sigma = 0.3 voxel, and a larger voxel made it worse). Then `ambiguous` is true and the command refuses `SCN_REG_GLOBAL_AMBIGUOUS` with the evidence in `data.global.strongestAlternative { overlap, rotationDeg, translationM }` (overlap on the distinctive points). `strongestAlternative` is `{ overlap, rotationDeg, translationM }`: `translationM` is the distance between where the chosen and the rival alignment put the moving feature centroid (13.17).
Tested: the room next to a 180 degree copy of itself (`two_copies_of_the_room_are_ambiguous`), two identical pillars 1.0 m apart (`a_pure_shift_along_two_identical_pillars_is_ambiguous`), the noisy (sigma 0.045 m = 0.3 voxel) asymmetric room not refused (`a_noisy_asymmetric_room_is_not_ambiguous`), and end to end through the binary (`global+icp` refused `SCN_REG_GLOBAL_AMBIGUOUS`).
`tests/global.rs` has two tiers. The default tier (5000 samples, seed 7 plus one more) takes about 11 s in the dev profile (what `npm run native:check` runs). The slow tier (13 seeds of the asymmetric room at 20000 samples, the noisy room for seeds 1 to 5, pillars at periods 1.0 and 1.2 for seeds 1 to 3, about 60 s in release) is `#[ignore]`d:
run it with `cargo test -p llull-cloud --release -- --ignored`. Probe matrix (release, 20000 samples, seeds 1 to 20 unless noted; not all asserted): asymmetric room clean 20 of 20 unflagged, at sigma 0.045 m 10 of 10 (also with voxelSize 0.3 and with every third point kept); twin, far twin, 90 degree symmetric hall and 4-pillar bays: every seed flagged; two pillars 1.0 to 2.0 m apart: 80 of 80 flagged;
halls with 2 to 4 m bays: every run flagged or refused `SCN_REG_GLOBAL_NO_MATCH`. Limits (also in the tool description): a rival closer than 1.5 voxels and 3 degrees to the chosen pose is read as one pose (at the default voxel, about 2.5 % of the scene diagonal); noise above about 0.3 voxel on narrow repeats can hide the rival (pillars 0.3 m wide at sigma 0.045 m with half the points: 4 of 40 pair runs unflagged, the chosen pose itself correct),
and at sigma 0.08 m the matching mostly fails (`SCN_REG_GLOBAL_NO_MATCH`): judge such pairs with targets. `SCN_REG_GLOBAL_NO_MATCH` recall depends on the seed at small voxels: the message and its remediation say to retry with more `ransacIterations` or another seed.
`global` alone is a COARSE answer (accuracy of the order of the voxel): the record is `unverified` with the warning "coarse global alignment only"; `global+icp` runs the existing trimmed ICP from it (record status by the ICP gates). `converged` also needs overlap >= 10 % (`SCN_REG_NOT_CONVERGED`).
Deterministic (record `deterministic: true`; two runs give equal transforms, other seeds give the same pose within the tolerance below). `data.global` carries the native numbers with the metre fields suffixed `M` (`voxelM`, `inlierBandM`, `rmsM`, `fixedSpacingM`).
Limits: the op reads the whole region (the `maxLoadPoints` cap applies: crop a larger cloud first); the feature stage is brute-force (<= 6000 points per cloud, parallel); a synthetic room, PARTIAL (the moving cloud is cropped to x < 4.5 before the 60-degree-class rotation), is recovered within 2 degrees / 0.15 m by the coarse result for 4 seeds and within
0.5 degree / 5 cm after ICP end to end through the real binary (`server/tests/scanNative.test.ts` "global registration on llull-compute", CSV import); real scans are not measured.
Record methods `global` / `global+icp` added to `RegistrationRecord` and `apply_registration`; codes in section 7.2.
Still left: COPC / E57 export (no independent reader offline: PDAL, copc-lib, QGIS, libE57 tools are not installed, and a writer checked only by our own reader could ship files others reject, see 13.10);
`$fromStep` in `build_project` (built, 13.14); multi-station bundle adjustment (built, 13.15; automatic edges, 13.16); the same record-before-element guard for `add_pipe_run`.

### 13.15 Multi-station bundle adjustment (SCN-V2, 2026-12-01)

**FR-SCN-25 built**: `compute_bundle_registration` (query; op `register_bundle`, `llull-cloud/src/{bundle.rs, bundle/{graph,pairs,normal}.rs, bundle_op.rs}`, `tests/bundle.rs`, `server/tests/scanNativeBundle.test.ts`). Registering scans pairwise and chaining the transforms accumulates drift, so a loop `1 -> 2 -> ... -> N -> 1` does not close; the bundle adjusts all stations jointly.
Input: `edges` = `[{ fixed, moving, initial? }]` (cloud ids; each unordered pair once; `initial` = a record transform moving asset -> fixed asset in metres, e.g. from `compute_registration` `global` / `targets`; omitted = as placed; in the op it is `E_ab = F . initial . M^-1` in the document frame), `fixed` (the gauge station, default the first edge's `fixed`: it never moves, pick the model-registered one), optional `voxelSize` (document units), `maxPointsPerStation` (30 to 200000), `maxIterations` (1 to 200). Counts, indices, duplicate pairs, a non-rigid `initial` (orthonormal within 1e-6, det +1), connectivity and the settings are all refused (`SCN_REG_BUNDLE_GRAPH` / `_LIMIT` / `_DISCONNECTED`) before any point is read.
Model: station `i` has a pose `T_i` (document frame as placed -> corrected document frame, `T_fixed = I`), initialised by chaining `T_b = T_a . E_ab` along the BFS spanning tree from the gauge (edges in input order). The centroid of the INITIALLY POSED downsampled points (`T_i p`) is shifted to the origin so rotations stay well conditioned far from it; the loop misclosure below is computed in that frame (`S E U`, `S T U`), so its translation is the displacement at the scene centroid and does not depend on where the coordinates start (a 4.6e6 m UTM offset gives the same 1.61314 degrees / 0.1268 m, tested).
Residual of a correspondence on edge `(a, b)`: `r = n_w . (T_b p - T_a q)` with `p` a point of `b`, `q` its nearest neighbour in `a`, `n_w = R_a n` the PCA normal (20 neighbours) of `q`. Memory: ONE station at a time is read (document frame), its RAW median nearest-neighbour distance measured (kd-tree of the raw points, as `icp` does) and voxel-downsampled, then the raw points are dropped; the automatic voxel is the largest station diagonal from the asset manifest bounds (through `toDocument`) / 150; a station still above `maxPointsPerStation` (default 30000, cap 200000) has its centroids re-downsampled at x1.3 (never re-read). The only raw cap left is `maxLoadPoints` (5,000,000 per station, one station in memory at a time): a larger station is refused `SCN_REG_BUNDLE_LIMIT` with the advice to crop it (`set_scan_crop`). Correspondences: stations as downsampled (centroids), nearest neighbour in `a`'s kd-tree, rejection `d > max(3 x median d, 1e-4 m)` and `d > 20 voxels`, trimming to the closest 90 %. Cost: `sum_edges sum_pairs rho(r)`, Huber `rho(r) = r^2 / 2` for `|r| <= k`, `k (|r| - k / 2)` beyond, `k = 1.345 x 1.4826 x median |r|` of the edge (at least 1e-6 m).
Solver: left-multiplied increment `T_i <- exp(xi_i) T_i`, `xi = (omega, v)`; with `x = T_b p`, `y = T_a q` and `n_w` held fixed `dr/domega_b = x x n_w`, `dr/dv_b = n_w`, `dr/domega_a = -(x x n_w)`, `dr/dv_a = -n_w` (`y` replaced by `x`, equal at the solution, so `J_a = -J_b` and the cost is invariant to a common rigid motion: the result does not depend on the gauge choice, tested to 1e-3 degree / 0.1 mm); Gauss-Newton with IRLS weights `w = rho'(r) / r`, Levenberg-Marquardt damping (Marquardt scaling by the diagonal of `J^T W J`, start 1e-3, x0.3 on success, x10 on failure, 12 tries; a step is accepted only when the robust cost over the SAME pairs does not rise) as the inner step of an outer ICP-style loop that re-finds the correspondences (<= `maxIterations`, default 30). Stops when the accepted increment moves a point by < 1e-6 m or the cost falls by < 1e-6 relative; `converged` is true only when it stopped on the tolerance after at least one accepted step: the iteration cap gives false, and a first step that no damping could make accepted gives `stalled: true` (and `converged: false`). Per station the smallest eigenvalue of its 6 x 6 block of `J^T W J` scaled to unit diagonal is reported (`stationConditioning`, 1 = every direction constrained); under 1e-3 the station is in `weakStations` (a planar-only link leaves sliding / turning about its normal free) and its record is `unverified`. Assembly is sequential in a fixed order and the nearest-neighbour search is per-point, so the result is bit-identical for any thread count (tested with 1, 3 and 4).
Output (`data`): `records` (one `RegistrationRecord` per non-gauge station, `method: "bundle"`, `moving` = the station, `fixed` = the gauge, transform `F^-1 . T_i . M` in asset frames, quality RMS = RMS over the station's edges after, overlap = the smallest edge overlap, status `unverified` when the RMS exceeds 2 x the station's RAW point spacing (`stationSpacing`: the median nearest-neighbour distance of the full-resolution station, about 23 mm in the tested room, so the 79.9 mm pre-adjustment edge would be flagged) or the station is weak; apply each with `apply_registration`), `edges` (pairs, overlap, point-to-plane RMS before / after), `cycles` (one per independent loop = non-tree edge: stations, misclosure `T_b^-1 T_a E` of the SUPPLIED transforms in degrees and document units, and the closing edge's RMS before / after), overall `rms`, `iterations`, `converged`, `voxel`. The loop closure AFTER is not a separate number: the poses are one consistent set, so any cycle of pose-derived transforms closes exactly (to rounding); the honest after-measure is the closing edge's RMS against the data.
Refusals: `SCN_REG_BUNDLE_GRAPH`, `SCN_REG_BUNDLE_DISCONNECTED` (checked before any point is read), `SCN_REG_BUNDLE_LIMIT` (2 to 64 stations, 1 to 256 edges, point cap, iteration cap, a station over the raw load cap), `SCN_REG_BUNDLE_TOO_FEW_POINTS`, `SCN_REG_BUNDLE_NO_OVERLAP` (an edge with < 30 pairs at its initial transform: a start further off than 20 voxels needs `global` first), `SCN_REG_NOT_CONVERGED` (not converged or an edge overlap < 10 %, records in `data`, never applied).
Tested (synthetic closed 8 x 6 x 3 m room with a cabinet, ramp and column, 4 mm noise, four stations at the corners, visibility radius 5.2 m, each in its own tilted and yawed frame; loop edges 0-1, 1-2, 2-3, 3-0 whose true transforms are perturbed by about 0.4 degree / 3 cm each): in `llull-cloud` `tests/bundle.rs` the supplied loop misses by 1.613 degrees / 0.127 m (at the scene centroid); chaining the supplied edges 0 -> 1 -> 2 -> 3 puts station 3 off by 1.403 degrees / 0.134 m; the bundle (7 iterations, voxel 0.0785 m) returns poses within 0.0010 degree / 0.09 mm of truth, the closing edge's RMS falls from 79.9 mm to 1.82 mm and the overall RMS from 42.6 mm to 2.11 mm. Through the binary (`server/tests/scanNativeBundle.test.ts`, CSV import with the 5-decimal rounding, other perturbations): misclosure 0.964 degree / 59 mm, chained station 3 off by 0.826 degree / 49 mm, bundle poses within 0.0002 degree / 0.04 mm. Also: the gauge stays the identity and another gauge only changes the frame, a tree without loop and a graph with a chord (2 independent loops) adjust, the misclosure at a 4.6e6 m offset, a station scaled by 4 % (no rigid fit: its edges end above 2 x raw spacing) against the clean scene (none does), a floor-only pair (weak station 1), the iteration cap (not converged), a non-rigid `initial`, settings refused before any read, determinism across thread counts, every refusal above, the op job over assets, and the plugin command with a scripted port (`tests/unit/scan/bundleRegistration.test.ts`).
Limits: the poses are rigid (no scale / drift model inside a station); a station pair that only shares planar geometry leaves the sliding directions to the damping and to the other edges of the loop (a tree edge has no other); `initial` must be within 20 voxels (the global registration of 13.13 provides it); real scans are not measured.

### 13.16 Automatic bundle edges as built (SCN-V2, 2026-12-01)

**FR-SCN-25 extension built**: `compute_bundle_registration` with `stations: [cloudIds]` and `edges: "auto"` (or `edges` omitted) discovers the pairs itself (op `register_bundle` with `params.edges = "auto"`; `llull-cloud/src/{bundle_auto.rs, bundle_auto/consistency.rs, bundle_op.rs}`, `tests/bundle_auto.rs`, `server/tests/scanNativeBundleAuto.test.ts`, `tests/unit/scan/bundleAuto.test.ts`). Before this the agent ran `compute_registration method:"global"` pair by pair and typed the edges.
Algorithm, in order:

1. Settings and cost are checked before any point is read: 2 to 64 stations, `maxCandidatePairs` 1 to 190 (default 45), `ransacIterations` 1 to 1,000,000 (default 10000), `minOverlap` in (0, 1] (default 0.15), `seed` (default 1), optional `globalVoxelSize`; tested pairs x samples <= 5,000,000, else `SCN_REG_BUNDLE_LIMIT`.
2. Candidate ranking: every pair `a < b` of stations, scored by the bounding-box overlap AS PLACED (document frame, from the asset manifests through `toDocument`: product over x, y, z of shared extent / the smaller box's extent; a flat box counts as 1 on its flat axis), best first, ties by nearer box centres, then by index. The first `maxCandidatePairs` are tested; `discovery.truncated` says when lower-ranked pairs were not. Stations far from truth are still tested (the cap, not an overlap threshold, bounds the cost): the global step, not the placement, finds the overlap.
3. Each tested pair: both stations voxel-downsampled as the bundle does (one raw station in memory at a time, kept in memory reduced, <= `maxPointsPerStation` each), then `register_global(fixed = a, moving = b)` of 13.13 with the same seed per pair (FPFH + RANSAC + barrier ambiguity). Its transform (moving b -> fixed a) is the edge's `initial`. Verdicts: `kept`; `ambiguous` (a rival alignment: dropped even with a good overlap, the rival is reported); `low_overlap` (overlap of the moving feature points below `minOverlap`); `no_match` (`SCN_REG_GLOBAL_NO_MATCH`: featureless / too little shared geometry / unlucky sampling); `too_few_points` (a reduced station under 100 points).
4. Loop consistency (`consistency.rs`), added because the global tests have no ground truth: on an earlier probe a flat-wall alignment 90 degrees off passed overlap 0.64, distinctive overlap 0.63 and had no rival. Every triangle `i < j < k` of kept edges must close: `C = E_ik^-1 E_ij E_jk` maps station k's frame onto itself, and is measured WHERE THE DATA IS: rotation <= 30 degrees (the kept edges are each good to about 5 to 8 degrees on weakly featured rooms and a closure sums three) and the largest displacement `|C c - c|` over the corners of station k's bounding box <= 10 % of the largest bounding-box diagonal of the triangle's three stations (never the displacement of the document origin: a rotation theta would read theta x D metres at distance D from it, so every triangle fails far from the origin; a unit test pins it). Each triangle votes consistent / inconsistent on its three edges; the edge with the most net inconsistent votes is dropped `inconsistent` and the votes are recounted. Ties (an isolated bad triangle gives all three edges the same count) are broken by the lower RANSAC inlier ratio, then the lower distinctive overlap, then the higher index; such a drop is a guess, so it is reported in `data.discovery.unresolved { dropped, surviving[] }`, warned (`SCN_REG_BUNDLE_EDGE_DROPPED`) and the stations of every pair involved get `unverified` records. An edge on no triangle is not judged (the bundle's own `cycles` measure longer loops).
   Far from the origin the global registration itself is centred (13.17): discovery no longer shifts the stations, every pair is solved about each cloud's own centre.
5. Kept edges sorted by (a, b); disconnected result -> `SCN_REG_BUNDLE_DISCONNECTED` with the groups (`[[0], [1, 2, 3]]`), the number kept of tested and the dropped pairs with verdicts in the message (nothing is ever used silently); then the usual bundle (13.15) over the discovered graph. `fixed` defaults to the first station.
   Output: `data.discovery { candidates, tested, truncated, maxCandidatePairs, minOverlap, loopToleranceDeg, loopToleranceFraction, seed, ransacIterations, unresolved[], edges[], dropped[] }`, each pair `{ fixed, moving (cloud ids), verdict, boundsOverlap, inlierRatio, overlap, coreOverlap, rms, alternatives, strongestAlternative { overlap, rotationDeg, translationM }, detail }` (`translationM` is in document units, measured at the moving feature centroid, 13.17; `coreOverlap` = the new `core_overlap` of `GlobalResult`: the overlap on the distinctive points); `data.warnings` gets `SCN_REG_BUNDLE_EDGE_DROPPED` for each ambiguous / inconsistent / tie-broken drop; each record carries `provenance.algorithmVersion` `<binary>/bundle-auto-3`, `seed` and `thresholds { minOverlap, ransacIterations, maxCandidatePairs }` (the poses depend on them); `data.edges`, `records`, `cycles`, `rms` are the bundle's, and the summary names the kept / tested counts and the dropped pairs. Explicit edges with `stations` or any discovery setting are refused `SCN_PARAM_INVALID` (not silently ignored).
   Refusal data: `SCN_REG_BUNDLE_DISCONNECTED` names the groups (positions in `stations`), the kept pairs and the dropped pairs with verdicts in its message; the kept transforms are NOT returned (auto and explicit edges cannot be mixed): the remediation says to raise `ransacIterations` / `maxCandidatePairs`, lower `minOverlap`, add an overlapping station, or register the pairs with `compute_registration` and run explicit edges.
   Tested (`tests/bundle_auto.rs`, a 6 x 4 x 2.5 m asymmetric corner room (box, ramp, column, slab, 2 mm noise) seen from 5 stations, each a window of at least half the room in its own frame rotated by 20 to 70 degrees and shifted up to 4 m, 6000 samples per pair): 10 pairs tested, 8 kept, `1-2` and `2-4` dropped ambiguous; the kept edges are within 0.86 degree of the truth (coarse; seeds 2 and 3 and 1500 / 1000 samples: 1.2 to 5.6 degrees); the bundle returns poses within 0.0057 degree / 0.5 mm of truth (worst station; the others 0.0012 degree / 0.16 mm), and within 0.0001 degree / 0.01 mm of the explicit mode started from the TRUE transforms on the same edges. The same scene shifted by (1e5, -1e5, 0) m gives the same verdicts. The wrong-alignment cases (a 90 degree edge shared by two triangles drops exactly that edge; an isolated triangle is a reported tie; inverted or turned closures vote inconsistent) are unit tests of `consistency.rs` with synthetic rigid transforms, because with the origin shift the probe room no longer produces a wrong kept edge. A twin station (the room next to its 180 degree copy) is dropped `ambiguous` / `no_match` against every other and the refusal is `SCN_REG_BUNDLE_DISCONNECTED` `[[0], [1, 2, 3]]`; `minOverlap` 0.9 drops the weaker pairs `low_overlap` and the star that remains still adjusts; caps and budget; bit-identical across 1 and 4 threads; the op over station assets. Through the binary (`scanNativeBundleAuto.test.ts`, CSV import, other room samplings, 4 stations): 6 of 6 pairs kept, worst pose error 0.0011 degree / 0.17 mm, RMS 6.1 mm -> 3.2 mm; repeatable (equal records and discovery on a second run); the cap of one pair and an over-budget sample count are refused by name.
   Cost: about 0.35 s per pair at 3000 samples in release on the probe room (10 pairs 3.5 s), about 1.3 s per pair at 20000; the dev-profile test tier takes about 25 s.
   Limits: the global step needs shared DISTINCTIVE geometry: a room that is mostly flat walls and floor (windows that overlap by a third of it) gave `no_match` / wrong alignments on the probe, and a symmetric room is dropped ambiguous, not resolved; ambiguous detection is as good as 13.13 (the rival is not always found, hence the triangle check); the asymmetric pair 2-3 of the 4-station twin scene is dropped ambiguous (a false ambiguity: the rival test fires on a weakly featured window), so a twin test pins only that station 0 is alone and 0-1, 0-2, 0-3 are ambiguous; a wrong pair on no triangle (a bridge) is kept but verified after the adjustment and flagged when it fails (13.18); the sampling is per pair with one seed, so a pair that needs more samples is `no_match` until `ransacIterations` is raised; stations are re-read once for the bundle after the discovery; real scans are not measured.

### 13.17 Registration far from the document origin (SCN-V2, 2026-12-01)

`register_global` rotated about the document origin: with clouds at 1e5 m a fraction of a degree reads as metres, so the RANSAC / rival scoring (a band of 1.5 voxels) saw every pose as wrong or ambiguous. Failing test first (`tests/global.rs`
`the_pose_is_found_far_from_the_document_origin`): at (1e5,-1e5,0) the pose came back `ambiguous` with 63 alternatives, 1243 m off at the origin.
Fix at the root, in `register_global`: EACH cloud is shifted by the centre of its own box BEFORE the voxel grid is laid, `T'` is solved between the two centred clouds and returned as `translate(c_fixed) T' translate(-c_moving)`. Every rotation of the solve (RANSAC,
`differs` / `is_distinct`, the barrier poses of `has_barrier`) is then about the middle of each cloud, so the pose does not depend on where either frame's origin is or how far apart the two frames sit (a scanner-local station against a georeferenced cloud). A first
version shifted both by the FIXED cloud's centre only; the review reproduced it still ambiguous with the moving cloud at +100 m, at (1e3,-1e3,0), and with the fixed cloud at 4.6e6 and the moving one at 0.
What holds (tested, release): the pose in the scene's own frame (`S_f^-1 F S_m`) equals the offset-0 result to 1e-4 degree / 1e-4 m (measured 1.2e-6 degree: input round-off) with `ambiguous` false and 0 alternatives, for both clouds at (1e5,-1e5,0) and at (4.6e6,4.6e6,0), fixed at 4.6e6 with the moving cloud at 0, moving at +100 m and at (1e3,-1e3,0). What does not: bit identity (the centred inputs differ by the input round-off, 1e-11 m at 1e5, and RANSAC is seeded but chaotic below that), and a rotation error of 0.17 degree still shows as hundreds of metres AT the origin 1e5 m away, which is geometry, not a bug.
Bundle discovery lost its own station shift (13.16): one implementation. Point-to-plane ICP built `p x n` about the origin and diverged (5e9 m at 1e5; `icp_is_as_exact_far_from_the_document_origin`): its small-angle update is now about the fixed cloud's centroid. The iteration works on the already-moved points, which sit on the fixed cloud, so a far-off moving frame needs no extra centring there; point-to-point ICP (Horn on centroids), the bundle (13.15, centres the posed scene) and `register_targets` were origin independent already.
Near the origin results are NOT bit-identical to before (the centre is not 0, so the voxel grid and the round-off move): `algorithmVersion` is `register-2` (global, global+icp, icp, targets: one tag) and `bundle-auto-3`; explicit `bundle-1` is unchanged. Every existing test and golden stays green with two changes in `tests/bundle_auto.rs`: the discovery samples 6000 instead of 3000 (the weak pair 1-2, inlier ratio 0.09, is now dropped instead of kept by luck: 8 of 10 pairs kept, 2-4 and 1-2 dropped ambiguous) and the bundle's RMS gate reads `< 0.6 x` the raw RMS instead of `< 0.5 x` (6.1 mm -> 3.07 mm). One reported value changed meaning: `Rival.translation_m` (`strongestAlternative.translationM`) was `|t|` of the relative pose, which is the displacement of the document ORIGIN (a 180 degree turn about a point 6 m away read 6 m, about the centre 0); it is the distance between where the chosen and the rival alignment put the moving feature centroid (frame independent).
Assets: CSV / PLY / E57 clouds were quantised with offset 0 and a quantum sized from the absolute maximum (1 cm at 4.6e6 m); the offset is now the box minimum and the quantum follows the box extent (1e-7 m for any normal site; `a_float_cloud_4600_km_from_the_origin_keeps_its_quantum`). LAS (source grid) is unchanged. The bytes of `nodes.bin` (and their Output.sha256) of non-LAS imports change; no test pinned them, and assets imported before still read (the offset is in the manifest). The importer version, hence the asset key, is NOT bumped (a bump would break the SCN_ASSET_MISSING "re-import on this machine" path), so `runScanImport` treats a cached float asset with the legacy grid (`hasLegacyGrid`: not LAS / LAZ, offset 0, quantum coarser than the box extent needs) as a miss and rebuilds it under the same key (tested in `scanImport.test.ts`); assets on another machine keep the old bytes until re-imported there.
Through the binary: `scanNative.test.ts` registers the partial room at (1e5,-1e5,0) with `global` and `global+icp` (0.5 degree / 0.05 m in the room frame, as near the origin).
Left: real scans far from the origin are not measured.

### 13.18 Bridge verification after the adjustment (SCN-V2, 2026-12-01)

**Built** (`llull-cloud/src/bundle_auto/bridges.rs`, `bundle/pairs.rs` `supported`, `bundle_op.rs`; `tests/bundle_auto.rs`; `bundleAuto.ts`, `bundleReport.ts`). The triangle gate (13.16 step 4) never judges an edge on no triangle, and the bundle cannot correct a bridge (an edge on no cycle: nothing to pull against). Without this the per-station RMS gate and `data.cycles` were the only guard.

- **Bridges**: `data.discovery.bridges` lists every kept edge on no cycle of the kept graph (Tarjan low-links, iterative; unit-tested on a known graph: two triangles joined by a bridge plus a pendant, a chain, a ring, a forest, a 5000-edge path, parallel edges and a self-loop). Each entry: `{ fixed, moving, verified, reasons[], support, supportBefore, discoveryOverlap, rmsAfter, rmsReference, rmsReferenceKind, discoveryRms, rotationDeg, displacement, behind[] }`; `behind` = the stations cut off from the gauge by that edge (they rest on that single link).
- **Verification at the final poses**, three independent measures, any one fails the bridge: (1) `support` = fraction of station b's downsampled points whose nearest neighbour on station a is within 2 voxels (untrimmed: the bundle's own `overlap` keeps 90 % of the pairs within 3 x the median distance, so a wrong pose still reads high there) below 0.5 x the SAME measure at the start (`supportBefore`, same rule and points; the discovery overlap is on FPFH feature points with another distance rule and is only reported); (2) the edge's point-to-plane RMS above 3 x the median RMS of the OTHER kept edges (`rmsReferenceKind` `other_edges`; a bridge is never its own reference); (3) the adjusted relative pose moved from the discovered one by more than the loop limits (30 degrees, or 10 % of the diagonal, at station b's box corners). A bridge with NO other edge (a two-station job) has no peer: its RMS is held against 3 x the raw point spacing (`point_spacing`, a much weaker floor), and if it passes it is reported `verified: false` with reason `not verifiable`, never as verified. The thresholds are named constants (`SUPPORT_FRACTION`, `RMS_FACTOR`, the 13.16 loop limits), not tuned per scene.
- A failing bridge is FLAGGED, never dropped (dropping disconnects the graph): warning `SCN_REG_BUNDLE_BRIDGE_UNVERIFIED` naming the pair, its reasons and the stations behind it; those stations' records are `unverified`; the summary lists every bridge verified / UNVERIFIED. A verified bridge only informs.
- Poses, kept edges and verdicts are unchanged (bit-identical), but a record can now be `unverified` where it was `computed`, so the tag is `bundle-auto-3`. New: `support` / `supportBefore` per edge (`data` of the op) and `discovery.bridges`.
- **Explicit edges: not verified.** The explicit mode has no discovery overlap to compare with and the agent supplied the edges; the native `support` is computed there too (free) but the command does not report it. Auto discovery only.
- Tested on the five-station corner room (`a_wrong_bridge_is_flagged_and_the_right_bridges_are_not`): the discovered edges form a star around station 0 (4 bridges). Each edge in turn is replaced by its start turned 90 degrees about the vertical axis through its station's centroid and then POLISHED by point-to-plane ICP onto the fixed station, with the report's overlap / RMS measured at that polished pose (as `register_global` returns it; asserted > 20 degrees from the truth). The bundle runs and exactly that bridge is flagged, the other three verify. Clean tree: RMS 2.9 to 3.3 mm (at most 1.5 x the median of the others), moved at most 0.4 degree and 0.04 m. Polished wrong bridge: RMS 14 to 237 mm, 4.7 to 80 x the median of the others (the test asserts at least 4 x). Only the RMS measure fires on a polished wrong optimum: `support` is unchanged against its start (it was already low, 0.4 to 0.57), and the bundle barely moves it (0.05 to 9 degrees, 0.006 to 1.0 m, mostly under the 10 % limit), so the rotation / displacement and support measures catch an UNpolished or drifting edge, not this one. `a_wrong_bridge_in_a_two_and_a_three_station_graph`: a 3-station tree flags the wrong edge by RMS against its one peer (either edge); a 2-station job cannot (wrong edge 39 mm against a 56 mm spacing floor, nothing else moves) and is reported `not verifiable`, right or wrong. The op job on the room reports `bridges: []` (8 of 10 pairs kept: no bridge).
- Limits: a polished wrong optimum is caught by the RMS comparison with the other edges only, so it needs at least one other kept edge, and a wrong edge whose RMS is within 3 x the others' median (a near-symmetric pair that fits as well as the truth) passes. A bridge whose two stations overlap only on a plane can have a low RMS at a wrong pose (sliding along it): such a bridge also leaves the station `weak` (13.15 conditioning), which is already an `unverified` reason. A right bridge between a very noisy pair of stations can be flagged (conservative). Real scans are not measured.

### 13.10 Left (V1 remainder, 2026-11-04)

- **COPC export** (§6): not built. The `laz` crate encodes, but a COPC file needs a LAZ 1.4 writer with one variable-size chunk per octree node, the `copc` info VLR and a
  hierarchy EVLR, and the only reader that would prove it valid (PDAL, copc-lib, QGIS) is not available offline; a writer checked only by our own reader could ship files
  other tools reject. It stays a V1 item for a session with a reference reader. **E57 export**: not built (the `e57` crate has a writer, but there is no host surface yet:
  an export tool, its CLI verb and a round trip through an independent reader are one task).
- batch extraction (VC-SCN-22 / 23 in parallel over many seeds), global registration (several stations), `commit_slice_geometry`,
  `llull scan gc`, ZIP64 / streamed archives for packs above 1 GiB.

### 13.14 `$fromStep` plan binding as built (TR-SCN-03)

- **Form**: a param value `{ "$fromStep": "<alias>", "path": "a.b.0" }` (`path` optional: the whole `data`; dotted, array indices numeric) anywhere inside a step's `params`. `<alias>` is the `as` of an EARLIER step (plain action, or an action inside a loop body); the step's `data` (a query's answer, or a mutating step's data of any size) is kept per alias and a rebound alias takes the newest `data`, one rebound by a step without `data` is no longer readable.
- **Resolved when the target step runs** (`packages/core/src/commands/project/fromStep.ts`), after `$alias` / `=expr` / `{placeholder}` resolution and before the target command's zod validation: a wrong-typed bound value is that command's normal param refusal. Bound values are deep copies and are NOT re-read for `$alias` / `=expr` strings.
- **Refusals** `PLAN_FROM_STEP_UNRESOLVED` (step error, `detail.reason` names alias and path; the plan aborts, document unchanged): unknown or later alias, a step without `data`, a missing path segment, an index that is not numeric on an array, a `__proto__` / `constructor` / `prototype` or empty segment, a path over 200 characters or 16 segments.
- **Frozen value, literal strings**: the bound value is a snapshot taken when the target step runs. `edit_step_params` or a parameter change on the SOURCE step does not reach it (re-run the plan). Strings inside bound data are data: `$alias`, `=expr` and `{placeholder}` text in it is never resolved. Size bound: 65536 JSON characters and 64 levels per bound value; only arrays and plain objects are copied (a Date, Map, typed array or function in `data` is refused with `detail.reason`).
- **Replay (L8)**: the RESOLVED params are recorded in the target step (queries are not history steps), so `replay_history` re-creates the document without running the query. The recorded `FeatureStep.params` are the plain values (no wrapper: every reader of history params, such as material carry, `export_code` or `check_model`, sees the same step as for a literal value) and `FeatureStep.literalPaths` lists the key paths (`size`, `a.b`, `pos[0]`) of the bound subtrees (checked by the persistence validation as a string array). Replay (`resolveStepParams`, `remapIds` through `mapStringLeaves` with a skip set) reads no `=expr` or stale id inside those subtrees. During plan execution a bound value is a `{ "$literal": value }` wrapper that `mapStringLeaves` does not enter and `execStep` unwraps right before the command's zod validation; a plan may write the wrapper itself as an escape for text that looks like `$alias` / `=expr` (validate unwraps it too; recorded as unwrapped params plus a `literalPaths` entry). `edit_step_params` drops `literalPaths` (the new params are the user's); `squash_steps` puts wrappers back at the paths (and around user data shaped like a wrapper) when it turns a step into a plan action. A top-level loop is one recorded `build_project` step whose actions keep wrappers: `$fromStep` references to aliases bound OUTSIDE the loop are frozen into wrappers (like `$alias` ids); references to aliases bound inside the loop stay and re-resolve on replay; an outer alias the body reads and also rebinds is seeded from the recorded `bindData` (`{ alias: { "$literal": data } }` holding only the paths the body reads, missing array indices `null`; refused when a read is over the size bound), so the first iterations read the outer data. `$fromStep` inside the params of `insert_step` / `edit_step_params` is refused.
- **Validation** (`build_project validate`, `llull run --validate`): the alias must be bound by an earlier step, the path must be well formed; the params are not type-checked (the value is only known at run time).
- **Plans**: SC-SCN-05 (`validation/plans/sc-scn-05-steel-section.json`) is runnable with a scan port; `tests/golden/fromStepPlans.test.ts` runs it with a scripted native answer (fit -> `extractions.0.extraction` -> commit -> check) plus a synthetic `measure_bounding_box` -> `add_box` plan, both with replay equality. SC-SCN-01 to 04 stay DRAFT for their unbuilt scan commands, not the binding. Tests: `tests/unit/projectFromStep.test.ts`.

## 12. References

- [R1] ASTM E2807-11(2019)e1, 3D Imaging Data Exchange, Version 1.0 — ASTM — https://www.astm.org/e2807-11r19e01.html (catalogue page, not reachable; accessed 2026-10)
- [R2] libE57Format (BSL-1.0) — https://github.com/asmaloney/libE57Format (sources in the pye57 0.4.19 sdist, accessed 2026-10); test data https://github.com/asmaloney/libE57Format-test-data
- [R3] ASPRS LAS 1.4 R15 — https://github.com/ASPRSorg/LAS, https://lasformat.org (accessed 2026-10)
- [R4] laspy 2.7.0 (BSD-2), lazrs 0.8.2 (MIT) — https://pypi.org/project/laspy/, https://pypi.org/project/lazrs/ ; laz-perf 0.0.7 (Apache-2.0) — https://www.npmjs.com/package/laz-perf (accessed 2026-10; no longer planned, RS1)
- [R5] pye57 0.4.19 (MIT) — https://pypi.org/project/pye57/ (accessed 2026-10)
- [R6] COPC 1.0 — Hobu, Inc. — https://copc.io (accessed 2026-10)
- [R7] Potree / PotreeConverter 2.0 (BSD-2) — https://github.com/potree/PotreeConverter; Schütz, Ohrhallinger, Wimmer, Fast Out-of-Core Octree Generation for Massive Point Clouds, CGF 39(7), 2020
- [R8] Schnabel R., Wahl R., Klein R., Efficient RANSAC for Point-Cloud Shape Detection, CGF 26(2), 2007
- [R9] Besl P. J., McKay N. D., A Method for Registration of 3-D Shapes, IEEE PAMI 14(2), 1992
- [R10] Chen Y., Medioni G., Object modelling by registration of multiple range images, IVC 10(3), 1992; Rusinkiewicz S., Levoy M., Efficient variants of the ICP algorithm, 3DIM 2001; Chetverikov D. et al., The Trimmed ICP algorithm, ICPR 2002
- [R11] Horn B. K. P., Closed-form solution of absolute orientation using unit quaternions, JOSA A 4(4), 1987; Umeyama S., IEEE PAMI 13(4), 1991
- [R12] Lukács G., Martin R., Marshall D., Faithful least-squares fitting of spheres, cylinders, cones and tori, ECCV 1998
- [R13] Lague D., Brodu N., Leroux J., M3C2, ISPRS J. Photogramm. 82, 2013
- [R14] Ericson C., Real-Time Collision Detection, 2005, §5.1.5
- [R15] Kay S. M., Fundamentals of Statistical Signal Processing: Estimation Theory, 1993, ch. 3 (CRLB)
- [R16] Rust crates for `llull-cloud`: `e57` https://crates.io/crates/e57, `las` https://crates.io/crates/las, `laz` (laz-rs) https://crates.io/crates/laz, `rayon`, `memmap2`, `libm`, `wgpu` (versions and licences recorded at M1; RS1 §2 rule 7)
- [R17] RS1 native compute programme — [../../decisions/RS1-native-compute.md](../../decisions/RS1-native-compute.md)
- llull: `.claude/rules/architecture.md`, `docs/aerospace/AGENT_FIRST.md`, paths in §1
