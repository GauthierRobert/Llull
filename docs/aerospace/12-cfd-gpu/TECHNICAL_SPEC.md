# Gap 12 CFD — Local GPU flow simulation: technical specification

Companion of [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md). Laws: `.claude/rules/architecture.md` (L1–L10). Owner directives (CLI only,
local only, GPU first) are in FUNCTIONAL_SPEC, top of file.

## 1. Current state in llull (before this gap)

- **Aerodynamics at formula level** (`packages/domain-aero/src/aerodynamics/`, 10 AER): atmosphere, panel method, lifting line,
  frontal area, drag, skin friction. **Compressible 1D relations** (`packages/domain-aero/src/fluids/`, 11 FLD): isentropic, normal and
  oblique shocks, Prandtl-Meyer. No flow field exists anywhere.
- **The external-solver template exists** in the FEA work (05): the native `llull-mesh` sidecar (Netgen) and CalculiX as tracked children
  (`server/src/fea/{transports,ccxProcess,feaSolve}.ts`); results stored by content hash (`server/src/fea/artifactStore`), then
  written into the document by validated record commands (`record_fe_mesh`, `record_fea_results`, 05 §4.1 trust model). The CLI runs
  these transports (`server/src/cli/exchange.ts`, `usage.ts`).
- **The FEA transport port is declared in `@mcp`** (`packages/mcp/src/feaTools.ts`, `FeaToolsPort`). With MCP being removed, a port
  declared there would disappear with it. This pack therefore declares its transport in a host-neutral place (§2) and lists the FEA
  port move as an open question (§11).
- **Result colours exist only as 2D images**: `@lib/isoBands` (`resultColor`) and `packages/domain-cae/src/results/fieldRaster.ts`
  paint FEA results into SVG/PNG. The 3D viewport has no result overlay.
- **Triangles in world space** come from `@core/geometry/entityTriangles` (instances expanded); units convert through
  `@core/model/units`. Booleans go through `ctx.kernel` (Manifold: watertight output by construction; OCCT: sewing and healing).
- **Convergence tooling** exists: `@lib/convergence` (observed order, Richardson, GCI) and `check_convergence` (PHY-00).
- **Python is bundled** on the desktop (`desktop/scripts/prepare-python.mjs`, CPython 3.12 + CadQuery). No native solver binary is
  bundled yet besides `ccx` (05).

## 2. Target architecture

```
                  CLI (server/src/cli)            desktop (Electron) --app         UI (src/ui) — review surface only
                         │ transports                    │                               │ overlay reads result blobs
                         ▼                               ▼                               ▼
server/src/cfd/   cfdTransports.ts  ── spawns ──►  llull-compute flow (native sidecar, Rust + wgpu)  ◄── GPU (Vulkan / Metal / DX12) or CPU
                  flowProcess.ts                   solver/  (shared Cargo workspace, RS1)
                  surfaceExport.ts  (doc → binary STL in metres, via ctx.kernel union)
                  resultStore.ts    (content-addressed, reuses the FEA artifact store)
                         │ dispatches validated record commands through execute()
                         ▼
packages/domain-aero/src/cfd/   plugin `cfd`: case commands, prepare checks (pure TS), record + report queries
packages/core/src/model/cfd.ts  data types of the `cfd` document slice (AERO3: plugin data types live in core model/)
packages/core/src/commands/types.ts  `CfdResultPort` (read-only result-store check for record commands), like `ctx.feaArtifacts`
```

Placement and laws:

- **Commands (L1, L10).** Everything that changes the document is a command of the plugin `cfd` in `packages/domain-aero/src/cfd/`
  (one more `CadPlugin` of the AERO3 package). The plugin has a palette group "Flow"; it has **no MCP toolset** (owner directive 1).
- **Solving is a host transport (L6),** like `fea_solve`: `server/src/cfd/` runs the sidecar, stores the artifacts, then dispatches the
  validated record command. The transport type `CfdTransport` is declared in `server/src/cfd/types.ts` and wired into the CLI transport
  table, **not** in `packages/mcp`.
- **The solver is a native sidecar,** the `flow` job of the shared `llull-compute` binary, built from the top-level Rust workspace
  `solver/` (sibling of `server/` and `desktop/`, own toolchain, own tests; one workspace for all native compute, decision
  [RS1](../../decisions/RS1-native-compute.md)). It is bundled by `desktop/scripts/prepare-native.mjs` per OS / arch,
  like CPython and `ccx`. It talks to the host through files plus newline-delimited JSON on stdout (§6). Nothing in `packages/*`
  depends on it (L2), and llull stays fully usable without it (`CFD_SOLVER_MISSING`).
- **Why Rust + wgpu.** One code base runs on Vulkan, Metal and D3D12 [R11], i.e. NVIDIA, AMD, Intel and Apple GPUs on the three
  desktop OSes, with no CUDA lock-in. Kernels are written in WGSL; the same algorithms exist as plain Rust (rayon) for the CPU fallback
  and as the reference the GPU path is tested against (VC-CFD-26).
- **Geometry (L9).** The flow surface is built from a `ShapeRecipe` union through `ctx.kernel` when a kernel is installed (watertight
  by construction with Manifold; sewn and healed with OCCT), and from display triangles otherwise, with the watertight check deciding
  whether that is acceptable. Commands that need the union declare `requiresKernel: true`.
- **UI (L1, L4).** `src/ui/viewport/3d/CfdOverlay.tsx` renders result blobs (surface colours, streamlines, slices, legend). It is
  presentation only and never computes flow. Rendering the same overlay to PNG goes through the existing `render_view` path.

```
packages/domain-aero/src/cfd/
  catalog.ts plugin.ts codes.ts          plugin `cfd`, palette group "Flow", CFD_* codes + remediation
  caseCommands.ts                        create_cfd_case, update_cfd_case, delete_cfd_case, set_cfd_boundary
  prepareCommand.ts                      prepare_cfd_case (query): runs the checks below, returns the report
  regime.ts                              free stream -> regime -> solver; refusal ranges
  domainSizing.ts                        COST 732 / AIJ and aero defaults -> domain box; blockage
  watertight.ts                          edge-manifold, orientation, signed volume on indexed triangles
  smallFeatures.ts                       thin-wall / gap / small-hole detection against the target cell size
  memoryEstimate.ts                      cells, bytes per cell per solver, run-time estimate
  recordCommands.ts                      record_cfd_results (validated, §4.1)
  reportCommand.ts                       cfd_report (query): forces, coefficients, peaks, convergence, provenance, stale
  checkCommand.ts                        check_cfd (query): AF-20 pass / warn / fail list over every case
packages/core/src/model/cfd.ts           CfdCase, CfdBoundaryTag, CfdResultSummary, CfdProvenance
server/src/cfd/
  cfdTransports.ts flowProcess.ts surfaceExport.ts resultStore.ts types.ts
solver/                                  shared Rust workspace (RS1; not an npm workspace) — CFD crates:
  crates/llull-flow-core    grid, octree, voxeliser, cut cells, boundary conditions, forces, probes, streamlines (CPU reference)
  crates/llull-flow-lbm     D3Q19 / D3Q27 LBM (CPU + WGSL kernels)
  crates/llull-flow-euler   cut-cell finite-volume Euler (CPU + WGSL kernels)
  crates/llull-gpu          (shared) wgpu device selection, buffers, chunking, deterministic reductions
  crates/llull-protocol     (shared) case.json in, NDJSON progress out, result bundle
  bins/llull-compute        `llull-compute flow <job-folder>`
src/ui/viewport/3d/CfdOverlay.tsx, src/ui/panels/flow/FlowPanel.tsx
```

## 3. Data model

A new document slice `cfd`, owned by the plugin through `DocumentExtension` (validated on load, carried on replay). No core field;
no document version bump (absent until used, like `analysis`).

```ts
// packages/core/src/model/cfd.ts
export type CfdRegime = 'auto' | 'low_speed' | 'compressible';
export type CfdSolver = 'lbm' | 'euler';
export type CfdBoundaryKind = 'wall' | 'inlet' | 'outlet' | 'symmetry' | 'ground';
export type CfdQuality = 'draft' | 'standard' | 'fine';
export type CfdDomainRule = 'external_aero' | 'buildings' | 'custom';

export interface CfdFreestream {
  readonly mach?: number; // compressible cases
  readonly speedMS?: number; // low-speed cases (one of mach / speedMS)
  readonly altitudeM?: number; // -> 10 AER standard_atmosphere (or explicit air state)
  readonly air?: { readonly densityKgM3: number; readonly temperatureK: number; readonly viscosityPaS: number };
  readonly alphaDeg: number; // angle of attack, rotation about the case lateral axis
  readonly betaDeg: number; // sideslip
}

export interface CfdBoundaryTag {
  readonly kind: CfdBoundaryKind;
  readonly entityId: string;
  readonly faceRefs?: readonly string[]; // stable face refs (01 KRN FaceQueryPort) when available; whole entity otherwise
}

export interface CfdCase {
  readonly id: string;
  readonly entityIds: readonly string[]; // bodies in the flow (unioned)
  readonly excludedEntityIds: readonly string[];
  readonly regime: CfdRegime;
  readonly freestream: CfdFreestream;
  readonly flowAxis: Vec3; // body axis aligned with the free stream at alpha = beta = 0 (default +X)
  readonly upAxis: Vec3; // default +Z
  readonly reference: { readonly areaM2: number; readonly lengthM: number; readonly momentPointM: Vec3 };
  readonly domain: {
    readonly rule: CfdDomainRule;
    readonly box?: { readonly min: Vec3; readonly max: Vec3 };
    readonly symmetryPlane?: 'xz' | null;
  };
  readonly ground: { readonly enabled: boolean; readonly moving: boolean };
  readonly boundaries: readonly CfdBoundaryTag[];
  readonly quality: CfdQuality;
  readonly cellsPerReferenceLength?: number; // overrides quality
  readonly solver?: CfdSolver; // forced; refused outside its range
  readonly outputs: { readonly surfaceFields: readonly string[]; readonly slices: readonly CfdSlice[]; readonly probes: readonly Vec3[] };
}

export interface CfdResultSummary {
  readonly caseId: string;
  readonly resultsHash: string; // sha256 of the result bundle in the store
  readonly caseHash: string; // canonical JSON hash of the case
  readonly geometryHash: string; // hash of the exported flow surface
  readonly solver: CfdSolver;
  readonly converged: boolean;
  readonly forces: {
    readonly totalN: Vec3;
    readonly momentNm: Vec3;
    readonly cd: number;
    readonly cl: number;
    readonly cs: number;
    readonly cm: Vec3;
    readonly cdAM2: number;
  };
  readonly perBody: readonly { readonly entityId: string; readonly forceN: Vec3 }[];
  readonly peaks: readonly {
    readonly field: string;
    readonly min: number;
    readonly max: number;
    readonly minAt: Vec3;
    readonly maxAt: Vec3;
    readonly unit: string;
  }[];
  readonly grid: { readonly cells: number; readonly finestCellM: number; readonly levels: number };
  readonly provenance: CfdProvenance;
  readonly verified: boolean; // false when replayed without the artifact (05 TR-FEA-05 rule)
}

export interface CfdProvenance {
  readonly solverVersion: string; // llull-compute semver + git hash
  readonly device: { readonly backend: 'vulkan' | 'metal' | 'dx12' | 'cpu'; readonly name: string; readonly driver: string };
  readonly wallTimeS: number;
  readonly steps: number;
  readonly notModelled: readonly string[]; // e.g. ['viscosity'] for Euler, ['wall-resolved boundary layer'] for LBM
  readonly defaults: readonly { readonly path: string; readonly value: unknown; readonly source: string }[]; // AF-31
}

export interface CfdDocumentSlice {
  readonly cases: Readonly<Record<string, CfdCase>>;
  readonly results: Readonly<Record<string, CfdResultSummary>>;
}
```

Heavy data (surface fields, streamlines, slices, residual histories) lives only in the result store, never in the document.
A result is **stale** when the current `caseHash` or `geometryHash` differs from the recorded one; `cfd_report` and `check_cfd` say so.

## 4. Commands (plugin `cfd`, palette group "Flow")

| Name                 | Kind                    | Params (sketch)                                                                                                | data                                                                                                           | Failure codes                                                                                                                              |
| -------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `create_cfd_case`    | mutating                | `id`, `entityIds[]`, `regime`, `freestream`, `reference`, `domain`, `ground`, `quality`, `solver?`, `outputs?` | case, defaults named                                                                                           | `CFD_PARAM_INVALID`, `CFD_ENTITY_NOT_FOUND`, `CFD_CASE_EXISTS`, `CFD_REGIME_MISMATCH`                                                      |
| `update_cfd_case`    | mutating                | `caseId` + any case field                                                                                      | case, results now stale                                                                                        | as above + `CFD_CASE_NOT_FOUND`                                                                                                            |
| `delete_cfd_case`    | mutating                | `caseId`                                                                                                       | —                                                                                                              | `CFD_CASE_NOT_FOUND`                                                                                                                       |
| `set_cfd_boundary`   | mutating                | `caseId`, `kind`, `entityId`, `faceRefs?`                                                                      | boundary list                                                                                                  | `CFD_ENTITY_NOT_FOUND`, `CFD_BOUNDARY_CONFLICT`                                                                                            |
| `prepare_cfd_case`   | query, `requiresKernel` | `caseId`, `quality?`                                                                                           | §5.1 report: checks[], surface stats, small features[], domain, blockage, cells, memory, time estimate, solver | `CFD_GEOMETRY_NOT_WATERTIGHT`, `CFD_GEOMETRY_SELF_INTERSECTING`, `CFD_BLOCKAGE_TOO_HIGH`, `CFD_NO_GEOMETRY` (as check rows, not a refusal) |
| `record_cfd_results` | mutating, validated     | `caseId`, `summary`                                                                                            | —                                                                                                              | `CFD_RESULT_MISSING`, `CFD_RESULT_HASH_MISMATCH`, `CFD_INPUT_STALE` (no-op with reason)                                                    |
| `cfd_report`         | query                   | `caseId`, `include?: ('forces'\|'peaks'\|'convergence'\|'probes'\|'provenance')[]`                             | summary, stale, warnings, `reviewRequired`                                                                     | `CFD_CASE_NOT_FOUND`, `CFD_NO_RESULT`, `CFD_RESULT_STALE` (warning)                                                                        |
| `check_cfd`          | query                   | `caseIds?`                                                                                                     | pass / warn / fail per case (AF-20)                                                                            | —                                                                                                                                          |

Host transports (CLI, desktop; not registry commands):

| Name              | Params                                                                             | What it does                                                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cfd_solve`       | `caseId`, `timeoutS?=3600`, `device?: 'auto'\|'gpu'\|'cpu'`, `gridStudy?: boolean` | runs `prepare_cfd_case`; refuses on any fail row; exports the surface; runs `llull-compute flow`; streams progress; stores the bundle; dispatches `record_cfd_results`. `gridStudy` runs three resolutions (ratio 2) and records the GCI |
| `cfd_streamlines` | `caseId`, `rake` (`line` \| `plane` \| `sphere`), `count`, `field?`, `maxLengthM?` | traces on the stored field (no re-solve), adds a streamline set to the bundle under a new hash, re-records                                                                                                                               |
| `cfd_slice`       | `caseId`, `plane: { origin, normal }`, `field`                                     | samples a plane, stores it, re-records                                                                                                                                                                                                   |
| `cfd_probe`       | `caseId`, `points[]`, `heightAboveGroundM?`                                        | values at points; speed-up ratio U/U_ref when the case has a ground                                                                                                                                                                      |
| `cfd_stop`        | `caseId`                                                                           | stops a running solve (the partial result is recorded `converged: false`)                                                                                                                                                                |

Every command carries `@affects / @invariant / @failure` tags (C2). `cfd_report` sets `reviewRequired: true` with the reason whenever
the case is tagged `designLoad: true` (AF-33).

## 5. Algorithms

### 5.1 Geometry preparation (TR-CFD-01..06): `prepare_cfd_case`

Preparation is the step that turns any llull model into a valid flow body. The owner asked for advice here, and the choice of
Cartesian solvers is driven by it: an immersed or cut-cell grid needs only a closed surface, while a body-fitted mesh needs a clean,
sewn B-rep with no slivers. The steps:

1. **Collect the bodies.** `entityIds` minus `excludedEntityIds`; instances expanded; 2D entities refused (`CFD_NO_GEOMETRY`).
2. **Union to one surface.** Kernel boolean union of the recipes (`ctx.kernel`), so overlapping parts (a wing through a fuselage, a
   rider on a bike) lose their internal faces. Without a kernel: display triangles of each body, unioned only if they do not overlap
   (checked by a BVH triangle-triangle test); otherwise `CFD_KERNEL_REQUIRED`.
3. **Weld and index.** Vertices welded at `1e-6 × body length`; triangles indexed; degenerate triangles (area < 1e-12 L²) dropped
   and counted.
4. **Watertight check.** Every undirected edge must be used by exactly two triangles with opposite orientations. Open edges
   (used once) and non-manifold edges (used more than twice) are reported with counts and up to 20 midpoints. Fail row
   `CFD_GEOMETRY_NOT_WATERTIGHT`.
5. **Orientation and volume.** Signed volume (divergence theorem) must be positive; if negative, the surface is flipped and a warning
   is reported. Self-intersections: BVH triangle-pair test; fail row `CFD_GEOMETRY_SELF_INTERSECTING` with pairs.
6. **Target cell size.** h = L_ref / N, with N from `quality` (draft 64, standard 128, fine 256 cells per reference length) or
   `cellsPerReferenceLength`. For the Euler octree, h is the finest level near the surface.
7. **Small features (warning rows).** Measured on the welded surface:
   - thin walls: inward ray from each triangle centroid; local thickness < 2h;
   - gaps: outward ray hitting another part of the surface within 2h;
   - small closed loops of feature edges (holes, bosses) with diameter < 2h.
     Each row gives entity id, size, position and the remedy: exclude the entity, raise the resolution, or (V1) defeature through 07 FTR
     `recognize_features`. Features below h vanish or close on the grid; the report makes that visible instead of silent.
8. **Openings.** Faces tagged `inlet` / `outlet` become boundary patches; an untagged open nozzle or intake fails the watertight check
   and the remediation names `set_cfd_boundary`.
9. **Symmetry.** If `domain.symmetryPlane` is set, the body is checked mirror-symmetric within 1e-4 L (Hausdorff on vertices); the
   domain and cells are halved.
10. **Domain sizing** (`domainSizing.ts`), in the free-stream frame:
    - `buildings` (COST 732 / AIJ [R1][R2]): 5H upstream, 5H on each side, 5H above the tallest building, 15H downstream, ground
      plane at the lowest point. Blockage = frontal area / domain cross-section must be ≤ 3 % (fail row `CFD_BLOCKAGE_TOO_HIGH`).
    - `external_aero`, subsonic: 5L upstream, 5L to the sides and above / below, 15L downstream. These are **named llull defaults**
      (reported in `provenance.defaults`, AF-31), checked by a domain-sensitivity case (VC-CFD-13) rather than claimed from a source.
    - `external_aero`, supersonic: 0.5L upstream (no upstream influence in supersonic flow), lateral extent such that the Mach cone
      from the nose, half-angle μ = asin(1/M), plus 0.5L margin, stays inside at the outlet; 2L downstream.
11. **Memory and time estimate** (§8) against the selected device; fail row `CFD_MEMORY_EXCEEDED` with the largest N that fits.
12. **Solver choice** (`regime.ts`): M < 0.3 → `lbm`; 0.3 ≤ M ≤ 5 → `euler`; else `CFD_REGIME_MISMATCH`. A forced solver outside its
    range is refused.

The report is deterministic for a given document and kernel (AF-13); its canonical hash is the `geometryHash` the result records.

### 5.2 Grid and voxelisation (TR-CFD-10)

- **LBM:** uniform cubes of size h, plus up to 3 nested refinement boxes (factor 2 each) around the body (MVP: boxes from the body
  bounds; V1: adaptive). Cell flags from a GPU voxeliser: parity ray casting along +X per cell row against the surface triangles,
  then wall cells are cells with a fluid neighbour.
- **Euler:** an octree of cubes, balanced 2:1, refined to the finest level on cells cut by the surface and on cells whose flow
  indicator (density gradient × h) exceeds a threshold, re-adapted every N iterations (default 2 adaptations). Cut cells store their
  fluid volume fraction, face apertures, and the wall normal and area (exact polygon clipping of the surface triangles against the
  cube) [R5]. Cells with volume fraction < 0.5 are merged with their largest fluid neighbour (small-cell problem).
- Volume error of the voxelised body is bounded by A_surface × (√3/2) h (VC-CFD-10).

### 5.3 Low-speed solver: lattice Boltzmann (TR-CFD-11)

- **Lattice:** D3Q19 (default), D3Q27 (with cumulant collision, V1) [R7][R8].
- **Collision:** BGK with Smagorinsky LES (C_s = 0.1, named default) in the MVP; cumulant collision V1.
- **Streaming:** single-buffer in-place scheme (AA pattern), so one copy of the distributions is stored (§8).
- **Units:** lattice Mach of the inflow ≤ 0.1 (named default) sets the time step; physical viscosity sets τ; a case whose τ falls
  below 0.5 + 1e-3 without LES refuses `CFD_UNSTABLE_PARAMS`.
- **Boundaries:** half-way bounce-back on wall cells (MVP), interpolated bounce-back with cut distances (Bouzidi [R10], V1);
  velocity inlet by equilibrium distributions; pressure outlet with zero-gradient extrapolation; free-slip side walls and symmetry
  by specular reflection; ground as no-slip, or moving at the free-stream speed when `ground.moving` (cars). The atmospheric
  boundary-layer inlet uses the log law u(z) = (u\*/κ) ln((z + z0)/z0) [R3] (V1).
- **Forces:** momentum exchange on wall links, summed per body with a deterministic fixed-order tree reduction.
- **Steady state:** time averaging starts when the running mean of the drag over one flow-through time changes by < 0.5 %
  (named default); the run stops when it changes by < 0.1 % over two flow-throughs, or at the step limit (`converged: false`).
- **Outputs:** time-averaged velocity and pressure on the grid; surface fields interpolated to the surface vertices (trilinear from
  the nearest fluid cells along the normal).

### 5.4 Compressible solver: Euler on cut cells (TR-CFD-12)

- **Equations:** 3D compressible Euler, ideal gas γ = 1.4, conservative variables (ρ, ρu, ρv, ρw, E).
- **Space:** cell-centred finite volume on the octree; MUSCL reconstruction of primitive variables with a van Albada limiter; HLLC
  flux [R9]; wall faces by a reflecting ghost state on the cut-cell wall polygon.
- **Time:** explicit SSP-RK3 with local time stepping (CFL 0.8, named default) for steady states; global time stepping for the
  Sod verification and for V1 time-accurate runs.
- **Far field:** characteristic (Riemann-invariant) boundary on all outer faces; supersonic outflow extrapolated.
- **Convergence:** density residual L2 falls by 4 orders, or forces change by < 0.1 % over 500 iterations (named defaults).
- **Outputs:** p, Cp, Mach, ρ, entropy deviation s − s∞ (zero in exact smooth inviscid flow: a built-in error indicator reported in
  `peaks`, VC-CFD-35).
- **Drag split:** the Euler drag is pressure drag only; `cfd_report` lists `notModelled: ['viscosity']` and (V1) adds a separate
  flat-plate skin-friction estimate from 10 AER `skinFriction.ts`, never summed silently.

### 5.5 Streamlines, slices, probes (TR-CFD-20..23)

- **Seeds** from rakes: a line (n points), a plane grid (nu × nv), or a sphere around a point (Fibonacci points). Capped at 4096 seeds.
- **Integration** on the GPU, one thread per seed: Dormand-Prince RK45 with error control (relative 1e-5, step ≤ h), trilinear
  velocity interpolation (cell location is O(1) on a Cartesian grid, O(depth) on the octree). Both directions from the seed.
- **Stop reasons:** left the domain, hit a wall cell, speed < 1e-4 U∞ (stagnation), max length (default 3 domain lengths), max steps.
- **Output:** polylines decimated to a chordal tolerance of h/4, a scalar per point (Mach or speed), stop reason per line.
- **Slices:** plane sampling at h spacing; **probes:** trilinear values; speed-up ratio U/U_ref with U_ref the inlet speed at the same
  height (buildings).

### 5.6 GPU execution (TR-CFD-30..33)

- **Device selection:** wgpu adapter with the most memory among discrete GPUs, else integrated, else CPU. `device: 'cpu'` forces the
  rayon backend. The adapter name, backend and driver go into provenance.
- **Memory:** buffers above the adapter's `maxStorageBufferBindingSize` are split into chunks along Z; the estimate (§8) is checked
  against reported adapter memory before allocation (VC-CFD-50).
- **Determinism:** no floating-point atomics in reductions; forces, residuals and peaks use fixed-order tree reductions so that a run
  is bit-reproducible on the same device and driver; GPU vs CPU agree within VC-CFD-26 tolerances.
- **Desktop stability:** kernels are dispatched in slices of ≤ 50 ms so the OS GPU watchdog (Windows TDR) never fires; the desktop
  UI stays responsive while a solve runs.

## 6. Interop and persistence

- **Host → sidecar:** a job folder with `case.json` (the case, air state resolved from 10 AER, boundaries, outputs, resolution) and
  `surface.stl` (binary, metres, one solid per boundary tag).
- **Sidecar → host:** NDJSON lines on stdout: `{"type":"progress","step":…,"residual":…,"cd":…}`, `{"type":"warning","code":…}`,
  `{"type":"done","converged":…}`; result files:
  - `summary.json` (forces, peaks, grid, provenance);
  - `surface.bin` (vertex positions + one float32 array per field, little-endian, documented header);
  - `streamlines.bin` (polyline offsets, points, scalars, stop reasons);
  - `slices/*.bin`, `residuals.csv`, `forces.csv`.
- **Store:** the bundle is content-addressed (sha256) in the existing artifact store under `cfd/`; the document records the hash only.
- **Export:** `--save` writes the bundle or a VTK `.vtu` / `.vtp` copy for ParaView (V1).

## 7. Surfaces and error codes

- **CLI:** `llull <command> '{…}' --json` for the commands; `llull cfd_solve …` and the other transports through the CLI transport
  table (`server/src/cli/exchange.ts` pattern); `--progress`, `--timeout`, `--save`, `--app` as for FEA. Usage lines in
  `server/src/cli/usage.ts`.
- **Desktop:** the same transports run in the desktop backend; `--app` drives them from the CLI and the user watches.
- **UI:** "Flow" panel (cases, state, stale flags, run / stop buttons that call the same transports) and `CfdOverlay` (surface
  colours with `@lib/isoBands` palettes, streamlines as instanced line segments coloured per point, optional animated particles,
  slices, legend with unit and range). `render_view overlay=cfd:<caseId>:<field>` renders the same overlay to PNG (AF-22).
- **No MCP surface** (owner directive 1).

| Code                                                            | Meaning                                                                      |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| CFD_PARAM_INVALID                                               | a value outside its documented range                                         |
| CFD_CASE_EXISTS / CFD_CASE_NOT_FOUND                            | duplicate or unknown case id                                                 |
| CFD_ENTITY_NOT_FOUND / CFD_NO_GEOMETRY                          | unknown ids / only 2D entities                                               |
| CFD_KERNEL_REQUIRED                                             | overlapping bodies need a kernel union                                       |
| CFD_GEOMETRY_NOT_WATERTIGHT                                     | open or non-manifold edges (counts + positions)                              |
| CFD_GEOMETRY_SELF_INTERSECTING                                  | intersecting triangle pairs                                                  |
| CFD_SMALL_FEATURE                                               | feature below 2 cells (warning)                                              |
| CFD_BLOCKAGE_TOO_HIGH                                           | blockage above the rule limit                                                |
| CFD_BOUNDARY_CONFLICT                                           | an entity tagged twice with different kinds                                  |
| CFD_REGIME_MISMATCH                                             | Mach outside the solver range                                                |
| CFD_UNSTABLE_PARAMS                                             | LBM relaxation time too close to 0.5                                         |
| CFD_MEMORY_EXCEEDED                                             | the estimate exceeds device memory (largest fitting resolution given)        |
| CFD_SOLVER_MISSING                                              | `llull-compute` not found (install hint; generic code `NATIVE_TOOL_MISSING`) |
| CFD_GPU_UNAVAILABLE                                             | no usable adapter; CPU fallback used (warning)                               |
| CFD_NOT_CONVERGED                                               | stopped by time / step limit before the criterion                            |
| CFD_SOLVER_FAILED                                               | NaN / negative density / sidecar crash (log tail attached)                   |
| CFD_TIMEOUT                                                     | `--timeout` reached (partial result recorded)                                |
| CFD_GRID_COARSE / CFD_GRID_NOT_CONVERGED                        | under 32 cells per reference length without a study / study error above 5 %  |
| CFD_NO_RESULT / CFD_RESULT_STALE                                | no result / case or geometry changed since the result                        |
| CFD_RESULT_MISSING / CFD_RESULT_HASH_MISMATCH / CFD_INPUT_STALE | record-command trust checks (§4.1 of 05, same rules)                         |

## 8. Performance and robustness budgets

Memory per cell (derived, float32):

| Solver                           | Stored per cell                                        | Bytes / cell                   |
| -------------------------------- | ------------------------------------------------------ | ------------------------------ |
| LBM D3Q19, AA pattern (one copy) | 19 distributions + flags + averaged u, p               | 19×4 + 4 + 16 ≈ 96             |
| LBM D3Q19, two copies (A/B)      | 2 × 19 distributions + flags + averages                | 2×19×4 + 20 ≈ 172              |
| LBM D3Q27 cumulant, AA           | 27 distributions + flags + averages                    | 27×4 + 20 ≈ 128                |
| Euler (SSP-RK3, local time step) | 5 conserved × 2 stages + 5×3 gradients + dt + geometry | (10 + 15 + 1) × 4 + ≈ 40 ≈ 144 |

So an 8 GB device holds about 80 M LBM cells (D3Q19, AA) or about 50 M Euler cells, after a 20 % reserve. The exact figures for
each case come from `memoryEstimate.ts` and are checked against measured allocation (VC-CFD-50).

| Target (to be measured, VC-CFD-54)                    | Value                                     |
| ----------------------------------------------------- | ----------------------------------------- |
| LBM throughput, mid-range 8 GB GPU                    | ≥ 1000 M cell-updates / s (D3Q19 float32) |
| Draft case, 16 M cells, steady                        | ≤ 10 min                                  |
| `prepare_cfd_case` on a 1 M-triangle model            | ≤ 5 s                                     |
| Streamlines, 4096 seeds                               | ≤ 2 s                                     |
| Overlay frame rate, 1 M surface vertices + 4096 lines | ≥ 30 fps                                  |

Robustness: NaN / negative density / negative pressure stop the run with `CFD_SOLVER_FAILED` and the location; the sidecar never
writes into the document; a crashed sidecar leaves the document unchanged.

## 9. Test strategy

| VC            | Test                                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VC-CFD-10..16 | `tests/unit/aero/cfd/prepare.test.ts`, `caseCommands.test.ts` (watertight, orientation, small features, domain sizing, blockage, memory estimate, replay hash) |
| VC-CFD-20..26 | `solver/crates/llull-flow-lbm/tests/*.rs` (Poiseuille order, Taylor-Green, sphere drag, GPU vs CPU) + CLI scenarios                                            |
| VC-CFD-30..35 | `solver/crates/llull-flow-euler/tests/*.rs` (Sod, wedge, stagnation, entropy order) + CLI scenarios                                                            |
| VC-CFD-40..43 | `solver/crates/llull-flow-core/tests/streamlines.rs` (analytic sphere field), `tests/component/CfdOverlay.test.tsx` (legend, ranges)                           |
| VC-CFD-50..55 | `server/tests/cfd/*.test.ts` (refusals, fallback, stale, record trust model) + `npm run quality:cfd` (scenario plans, performance log)                         |

Scenario plans in `validation/plans/` are CLI scripts (AF-23) run by the benchmark runner (`llull run_benchmarks`, PHY-00) against
`validation/expected_results.json`. The GPU suites run where a GPU is present and are skipped with a logged reason otherwise; the
CPU backend runs everywhere, so every VC has a CI path. Coverage 90/85/90/90 applies to `packages/domain-aero/src/cfd/**`.

## 10. Delivery plan

| Milestone | Content                                                                                                                                                                                                                     | Depends on          | Effort        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------- |
| M1        | Data model, case commands, `prepare_cfd_case` (§5.1 complete), `check_cfd`, VC-CFD-10..16                                                                                                                                   | 01 KRN union (done) | 3 eng-weeks   |
| M2        | = RS-0: `solver/` workspace, shared `llull-gpu` / `llull-protocol`, voxeliser, LBM D3Q19 BGK + LES, forces, CPU backend, bundling, `cfd_solve` transport, `record_cfd_results`, `cfd_report`, VC-CFD-20..22, 26, 50..52, 55 | M1                  | 6 eng-weeks   |
| M3        | Viewport overlay + legend, `render_view` overlay, streamlines, slices, probes, Flow panel, VC-CFD-40..43                                                                                                                    | M2                  | 3 eng-weeks   |
| M4        | Euler cut-cell octree solver, adaptation, VC-CFD-30..35, shuttle-like CLI scenario                                                                                                                                          | M2                  | 7 eng-weeks   |
| M5        | Grid study (`gridStudy`, GCI), pinned literature benchmarks (Schäfer-Turek 3D, AIJ, ONERA M6), performance gate                                                                                                             | M3, M4              | 3 eng-weeks   |
| V1        | cumulant D3Q27, interpolated walls, ABL inlet + comfort maps, defeaturing via 07 FTR, time-accurate + animation, viscous drag estimate                                                                                      | M5                  | ≈ 8 eng-weeks |
| V2        | PyFR body-fitted mode (bundled CPython, Netgen mesh), nozzle / plume (11 FLD)                                                                                                                                               | V1                  | ≈ 8 eng-weeks |

MVP (M1–M5): about 22 eng-weeks. M3 also gives FEA its first 3D result overlay (same overlay component, 05 field data).

## 11. Open questions / decisions needed

1. **Rust toolchain in the repo** — _resolved 2026-10-18_: the owner made the stack non-fixed ("always use the best-suited
   stack", `conventions.md` C7). CFD lives in the shared `solver/` Cargo workspace (RS1); CI and the desktop build gain `cargo`.
2. **FEA port location.** `FeaToolsPort` lives in `packages/mcp`; when MCP is removed it must move to `server/` (transport types) and
   core (`FeArtifactPort` already is). This pack uses the target location from the start.
3. **One artifact store for FEA and CFD.** Proposed: generalise `ctx.feaArtifacts` into a store with namespaces (`fea/`, `cfd/`), or
   add a sibling `ctx.cfdResults` port. Decide before M2.
4. **Face-level boundary tags** need stable face refs from 01 KRN `FaceQueryPort`; until then tags are per entity.
5. **Float16 distribution storage** would roughly halve LBM memory; adopt only if VC-CFD-20..23 still pass (measure in M5).
6. **Licensing of the bundle:** wgpu is MIT / Apache-2.0; PyFR is BSD-3 (V2). Nothing GPL is linked into the sidecar.

## 12. References

See FUNCTIONAL_SPEC §11 and [validation/sources.md](validation/sources.md).

## 13. As built

### M1 (data model, case commands, `prepare_cfd_case`, `check_cfd`)

Delivered in `packages/domain-aero/src/cfd/` (plugin `cfd`, toolset `flow`, palette group "Flow") and `packages/core/src/model/cfd.ts`
(slice type; `CadDocument.cfd`, cleared by `clear_document`, validated on load by the plugin `DocumentExtension`). No solver, no Rust, no
transport, no overlay, no `CfdResultPort`, no `record_cfd_results` / `cfd_report` (M2).

- **Commands (6).** `create_cfd_case`, `update_cfd_case`, `delete_cfd_case`, `set_cfd_boundary` (mutating, `affected: [caseId]`),
  `prepare_cfd_case`, `check_cfd` (read-only). Case ids are chosen by the caller (`[A-Za-z0-9_.-]{1,64}`). Lengths in the case are metres.
- **Toolset.** A new toolset `flow` (`@protocol/toolsets`), palette label "Flow"; it lists only registry commands (no MCP tool, no host
  transport yet; M2 adds `cfd_solve` etc. to the same toolset).
- **`prepare_cfd_case` is not `requiresKernel`.** §4 lists it so, but §5.1 step 2 defines the kernel-less path (display triangles, overlap test,
  `CFD_KERNEL_REQUIRED` as a check row); `requiresKernel` would refuse the call before that path could run. The kernel is read from
  `ctx.kernel`; with it the bodies are unioned by a boolean-union recipe (Manifold: watertight by construction), without it (or when it
  cannot build the union) the display triangles are used and overlapping or touching bodies fail with `CFD_KERNEL_REQUIRED`.
- **Report shape** (`data`): `status`, `solver`, `flow`, `checks[]` (`{ code, status: pass|warn|fail|not_run, message, remediation?, … }`,
  one row per code of §5.1 that applies: `CFD_REGIME_MISMATCH`, `CFD_NO_GEOMETRY`, `CFD_KERNEL_REQUIRED`, `CFD_GEOMETRY_NOT_WATERTIGHT`,
  `CFD_GEOMETRY_SELF_INTERSECTING`, `CFD_SMALL_FEATURE`, `CFD_BLOCKAGE_TOO_HIGH`, `CFD_MEMORY_EXCEEDED`; `CFD_PARAM_INVALID` rows for a
  failed mirror-symmetry or custom-box containment check), `surface` (union method, counts, area, volume, bounds in the case frame, voxel
  volume and its relative error and derived bound), `smallFeatures[]`, `domain` (box in the case frame, rule, basis), `frontalAreaM2`,
  `blockageRatio`, `grid`, `estimate`, `geometryHash`, `caseHash`, `defaults[]` (AF-31), `warnings[]`, `notes[]`. Numbers are rounded to
  10 significant digits. Optional params: `quality` (overrides the case) and `deviceMemoryBytes` (without it the memory row is `not_run`, unless the grid is
  above the 2·10⁷ cells the LBM solver accepts: that fails on any device, with the largest `cellsPerReferenceLength` that fits).
- **Choices where §5.1 leaves room.** The domain is sized in the alpha = beta = 0 case frame (x along `flowAxis`, z along `upAxis`); for
  `external_aero`, L is the largest body extent and the 3 % blockage limit applies to every rule; the symmetry plane is the y = 0 plane
  of the case frame; the frontal area is a silhouette raster (exact for aligned boxes, error about half the perimeter times the cell
  otherwise, 400 cells along the larger extent). The grid layout and throughput behind the cell, memory and time estimates (the uniform
  LBM grid as `build_domain` makes it: whole cells over the domain plus a face layer; Euler octree with an 8-layer surface band; 1000 / 100 Mcell-updates/s) are named defaults
  printed in `estimate.basis`; VC-CFD-50 and VC-CFD-54 replace them with measurements. The self-intersection test does not see coplanar
  overlaps and is skipped above 200 000 triangles (`not_run`); small-feature rays are sampled (at most 20 000) on large surfaces.
- **Boundary tags.** Per entity (faceRefs are stored and conflict-checked, §11.4 still open); the entity must be a body of the case; the
  same kind merges, a different kind on the same entity or a shared face is `CFD_BOUNDARY_CONFLICT`; `update_cfd_case boundaries` replaces
  the list.
- **Openings (§5.1 step 8).** Open edges whose midpoint lies inside the bounding box of a body tagged `inlet` / `outlet` do not count as
  non-watertight (reported as `openingEdges`); the attribution is by bounding box, not by face. With such openings the orientation flip,
  voxel volume and small-feature volume figures are not computed for a surface that is not truly closed (voxel skipped).
- **Status rules.** `not_run` is never a pass: it raises the status to `warn` (also in `check_cfd`), except the memory row without a device
  (`neutral`). Bodies or boundary ids deleted from the document give a `CFD_ENTITY_NOT_FOUND` fail row; `update_cfd_case` tolerates ids that
  were already missing, and `reference.momentPointM` is not recomputed when `entityIds` change (the update says so).
- **M2 items.** `geometryHash` hashes the tessellated union and so depends on the kernel that built it (Manifold vs OCCT): M2 must record
  the kernel name with it or hash the exported flow surface of the host transport.
- **Validation.** VC-CFD-10, 11, 12, 14, 15 in `tests/unit/aero/cfd/prepare.test.ts`; VC-CFD-16 in `caseCommands.test.ts`; SC-CFD-01 runs
  through `build_project` in `check.test.ts` (which also builds the setup steps of SC-CFD-02..05). VC-CFD-13 needs the solver and stays open.
- **Surfaces.** The Flow panel and overlay (M3) do not exist; `src/ui` only gained the palette label. The tool-schema snapshot,
  `docs/FEATURES.md`, the validation-plan allowlist (`blockedPlanCommands.json`) and the `.lld` example `flow.lld` were updated for the
  new toolset.

### M2 (native `llull-compute flow`, `cfd_solve` transport, `record_cfd_results`, `cfd_report`) — 2026-10-22

Delivered as two Rust crates in `solver/` (workspace default-members, so `npm run native:check` covers them), the `flow` job of
`llull-compute`, the host transport `server/src/cfd/`, two more commands of the plugin `cfd` and the `cfd_result` artifact. Branch `feat/cfd-m2`.

- **Crates.** `crates/llull-flow-core`: uniform grid in the case frame, binary STL in / out, parity voxeliser (rays along +x, one per cell row,
  the fixed row shifts of the TypeScript `voxel.ts`; each solid cell attributed to the body whose triangle the ray entered through), fixed-order
  per-body reductions and extrema (`llull_gpu::reduce` chunking: bit-identical for any thread count), trilinear sampling (probes, surface values
  taken ½…3 h along each triangle's outward normal). `crates/llull-flow-lbm`: D3Q19 lattice, units, domain flags, the per-cell kernel generic over
  the precision (`real.rs`: f64 or f32), the CPU twin (`cpu.rs`, one in-place AA population array, one fused stream-collide pass per step over cell chunks), the
  wgpu kernels (`gpu.rs` + `lbm.wgsl`, feature `gpu`, SoA buffers), the steady-state run (`solver.rs`) and the job (`job.rs`, `outputs.rs`).
  `llull-compute --features gpu` includes the kernels (the desktop bundle does); without the feature a GPU request runs the CPU twin with the warning.
- **Numerics (§5.3).** BGK collision with the Smagorinsky closure `τ_eff = ½(τ + √(τ² + 18√2 C_s² |Π_neq| / ρ))` (C_s 0.1, named default; LES off
  for the exact-solution tests), Guo forcing (uniform body force; the periodic channel of VC-CFD-20), **one population copy on the CPU twin** (AA pattern, below) and two on the GPU (pull scheme, one
  dispatch per step, simpler kernels): **204 B / cell** in the GPU's f32 layout, **247 B / cell** in the f64 CPU twin (`result.json` `memory`
  reports both; the host estimate uses them, VC-CFD-50). **CPU AA pattern (CFD-M3+, `cpu.rs`):** one array `A` (19 populations per cell),
  two alternating phases. _Gather_ (steps 1, 3, …) reads `A[s][q̄] = f*_q(s)` of each fluid source `s = x − c_q` and pushes the new `f*_q(x)` into
  `A[x + c_q][q]`; _local_ (steps 2, 4, …) reads `A[x][q]`, collides and writes `A[x][q̄]`. Each slot is read and written by one cell per step, so
  the result is independent of the thread count; the shared array is `Real::Slot` (relaxed atomics, no `unsafe`). Boundary rules need the cell's own
  previous populations (bounce-back, moving wall, outlet) or a neighbour's (slip reflection), which the shared array no longer holds: **boundary
  cells** (a fluid cell with a non-fluid link: a thin layer) keep their `f*` in a small side array (2 × 19 × size_of(T) bytes per boundary cell,
  rebuilt each step in cell order) and run the rule of the double-buffered kernel (`kernel::step_cell_with`) with the same operands. The GPU kernels
  are unchanged (WGSL still double-buffers; GPU / CPU parity test `tests/equivalence.rs` compiles, needs an adapter). **Measured (`tests/aa.rs`):** CPU
  bytes / cell 395 → 247 (f64), 199 → 127 (f32); population memory 304 → 152 B / cell (f64); 96 × 48 × 48 box with a 4-cell body, 40 steps in release,
  parallel: 152.7 → 147.0 ms / step (the double-buffered `step_cell` reference kept in the test); fields and forces equal the reference bit for bit after
  every step (odd and even counts) for bounce-back, moving wall (with and without a body), inlet / outlet, slip faces / edges / corners and Smagorinsky, in f64
  and f32, and for 1, 3 and 8 threads. Boundaries by the neighbour's flag: half-way bounce-back (`SOLID`, `MOVING_WALL` adds the wall velocity
  term), equilibrium inlet at the cell's own density, zero-gradient outlet at the reference pressure (`f_eq(1, u) + f_neq`), specular reflection on
  `SLIP_X/Y/Z` (free-slip side walls and the symmetry plane). Domain faces: `far_field` becomes an inlet where `direction · n < 0`, an outlet where
  `> 0`, a slip wall where tangential (so α, β rotate the free stream without a special inlet); `ground` is a no-slip wall without a body (no
  force), `moving_ground` slides with the in-plane free stream (the wall-normal component is dropped so the wall pumps no mass; Couette test
  `tests/couette.rs`). The lattice Mach of the inflow (named default 0.1) sets `dt`; τ below ½ + 1e-3 is
  `CFD_UNSTABLE_PARAMS` without LES and a warning with it. Forces: momentum exchange `−c_q (f_x[q̄] + pulled_q)` per wall link, attributed to
  the body of the cell's first solid neighbour (a cell touching two bodies gives everything to the first: documented bias), reduced per body in a
  fixed order on the host for both backends; moments about the case moment point.
- **Steady state.** Drag sampled every `sampleEvery` steps (default one fiftieth of a flow-through of the domain length); window = one
  flow-through; averaging starts when the window mean changes by < 0.5 %, the run stops at < 0.1 % after two windows of averaging
  (`converged: true`), or at `maxSteps` (`converged: false`, the forces then are the last window's mean, the fields instantaneous). Time averages
  accumulate at the sample steps (≤ a few thousand samples, so f32 sums stay accurate on the GPU).
- **Precision.** The CPU twin runs in **f64** (`precision: "f64"`, `deterministic: true`, the recorded / reference path, like the topopt twin):
  the f32 forcing increments of a 64-cell Poiseuille channel fall below the population resolution (first measured as a 1e-3 error floor). The GPU
  kernels are f32 (`deterministic: false`); `CpuSolver<f32>` mirrors them operation for operation for VC-CFD-26. `Backend::force` hands the
  per-cell forces to the fixed-order reductions in f64 (the f64 twin loses nothing); the f64 reference and the GPU agree on the total force
  to 4.9e-6 of |F| on the equivalence case (stated tolerance 1e-4, tested; the f32 twin sits at 9.4e-6 of the 5e-5 gate since the
  edge-aware reflection pulls from neighbours).
- **GPU (§5.6).** `llull_gpu::device::acquire` (best adapter, `LLULL_GPU=off` respected); dispatches are submitted in batches sized to about
  50 ms of GPU time (adaptive, 1…4096 steps per submit) so the OS watchdog never fires; buffers above the adapter's
  `max_storage_buffer_binding_size` are refused before allocation (`CFD_MEMORY_EXCEEDED`); the CPU path refuses above `settings.cellCap`
  (default 2e7 cells ≈ 8 GB of the f64 twin). Chunking along z (§5.6) is not built. A `gpu` / `auto` request without a usable adapter runs the CPU twin and emits
  `CFD_GPU_UNAVAILABLE` (VC-CFD-51).
- **Job contract** (`llull_flow_lbm::job` module doc): `case.json` + `surface.stl` (binary, metres, case frame, triangles grouped per body with
  `bodies[].triangles = [start, count]`) in; `result.json` (forces and coefficients, per-body forces, peaks, probes, capped history, grid and
  lattice facts, provenance, warnings), `surface.bin` (`LLSF`: per-triangle `p` Pa, `cp`, `speed`) and `slice-<k>.bin` (`LLSL`: a square patch of
  the plane, one sample per cell, NaN in solids) out — the names differ from §6 (`summary.json`, per-vertex `surface.bin`, `forces.csv`,
  `residuals.csv`, `streamlines.bin`): one JSON result like every other `llull-compute` job, the history inside it, per-triangle fields (M3's
  overlay colours triangles), streamlines in M3. One `progress` event per drag sample (`cd`, `dragN`, `change`, `phase`). Errors
  `NATIVE_JOB_IO`, `NATIVE_JOB_INPUT` (unknown fields, a body reaching the domain boundary, bad ranges), `CFD_UNSTABLE_PARAMS`,
  `CFD_MEMORY_EXCEEDED`, `CFD_SOLVER_FAILED` (non-finite density).
- **Host transport `cfd_solve`** (`server/src/cfd/flowSolve.ts`, native tool in toolset `flow`; params `caseId`, `timeoutS` 3600, `device`,
  `deviceMemoryBytes`, `maxSteps`, `latticeMach`, `les`): `buildFlowJob` (@aero, pure) runs `prepare_cfd_case` and refuses on any fail row (first
  code), refuses compressible cases with `CFD_REGIME_MISMATCH` (the Euler solver is M4, not built) and the memory estimate above
  `deviceMemoryBytes` with `CFD_MEMORY_EXCEEDED` before anything runs (VC-CFD-50); exports the welded, outward surface of the prepare stage
  (its `geometryHash`) as STL with per-body ranges (triangle centroid in the smallest containing body box, nearest box otherwise); the domain
  is the sized box of the report, one cell layer of faces added by the job; a `symmetryPlane: "xz"` case is exported whole and solved as a
  **half model** (face `yMin` `symmetry`: the first row of body cells beyond the plane stays as the mirror image the fluid bounces off, forces
  and moments are doubled, the side force and the in-plane moments set to zero, the dropped half's surface fields sampled from their mirror
  image; a mirror-symmetric voxelisation reproduces the whole model to 1e-13 — job test on a cube); `maxSteps` ≥ 1 and `latticeMach` ∈ (0, 0.3]
  are bounded in the tool schema and refused with `CFD_PARAM_INVALID` before anything runs;
  probes, slice origins and the moment point are world metres converted to the case frame. `llull-compute flow` runs in a job folder (hard
  timeout, no checkpoint: a killed run is lost, `CFD_TIMEOUT`); outputs are hash-checked, `result.json` is zod-parsed and the solver's cd / cl / cs
  and dynamic pressure are cross-checked against its forces and the job reference before the `cfd_result` artifact is stored (content-addressed in
  the FE artifact store, `kind: "cfd_result"`, the heavy files base64 inside it: `surfaceBase64`, `slices[]`); then `record_cfd_results` runs through
  the host's `execute`. Native failures map to `CFD_SOLVER_MISSING` (+ `NATIVE_TOOL_MISSING` hint), `CFD_TIMEOUT`, the job's own `CFD_*` code or
  `CFD_SOLVER_FAILED` (`data.nativeCode` keeps the job code). A step-limited run is recorded with `converged: false` and the warning
  `CFD_NOT_CONVERGED` (VC-CFD-55). `--progress` prints one line per drag sample.
- **Artifact and trust (§3, 05 §4.1).** `CfdResultArtifact` (`packages/core/src/model/cfdResult.ts`) + `CfdResultPort` =
  `ExecutionContext.cfdResults` (server: the FE store filtered to `cfd_result`, `server/src/cfd/resultPort.ts`; option 3 of §11 answered as "one
  store, a sibling read port"). `record_cfd_results { caseId, resultsHash, summary? }` fetches the bundle, re-hashes it (`CFD_RESULT_HASH_MISMATCH`),
  checks it belongs to the case, compares its `caseHash` with the current case and its `geometryHash` with the surface the kernel builds now
  (`CFD_INPUT_STALE`), recomputes the summary (`cfdSummary`: coefficients from the artifact's forces and the **case** reference area / length —
  the solver's own are never copied) and refuses a differing given summary; without the bundle a given summary is kept with `verified: false`
  (replay on another machine); no bundle and no summary is `CFD_RESULT_MISSING`. The artifact records the kernel that built the surface
  (`kernel`, the §13 M1 "M2 item": the geometry hash depends on it) and `elapsedS`, so two identical runs give equal bundles apart from the wall
  time (the native server test compares them with `elapsedS` zeroed). `cfd_report { caseId, include? }` returns the recorded summary with `stale`
  / `staleReasons` (warning `CFD_RESULT_STALE`, VC-CFD-52), `bundleVerified` (the recorded summary equals the one recomputed from the bundle on this
  machine; `CFD_RESULT_MISSING` / `CFD_RESULT_HASH_MISMATCH` warnings otherwise), `gridCheck` and `trusted` (since the 2026-12 audit, C-18:
  `trusted` = bundle verified, forces settled in time (`converged`) **and** a grid that resolves them, `cfd/gridTrust.ts`: a current verified grid
  study whose finest level is this result with a fine-grid GCI of at most 5 %, else at least 32 cells per reference length — the VC-CFD-21 gate;
  warnings `CFD_GRID_COARSE` / `CFD_GRID_NOT_CONVERGED`, also in `record_cfd_results` and `check_cfd`), convergence (history from the bundle), probes, provenance;
  `reviewRequired` is false only for a trusted result with a grid study (the case has no `designLoad` tag yet, AF-33 deferred). `check_cfd` already reported staleness from the hashes.
- **Validation.** Rust (`cargo test -p llull-flow-lbm`): VC-CFD-20 Poiseuille L2 errors 2.78e-3 / 6.95e-4 / 1.74e-4 at 16 / 32 / 64 cells,
  observed orders **2.000 / 2.000** (τ 0.8; at the "magic" τ = ½ + √(3/16) the discrete profile is exact to 5e-13); VC-CFD-22 Taylor-Green
  amplitude ratio **0.45229** vs 0.45404 (0.4 %, 64², ν k² t = 0.3948); VC-CFD-26 on an NVIDIA RTX 4080 Laptop (Vulkan): density 5.9e-7,
  velocity 5.0e-6 of the field range, force 9.4e-6 of |F| against the f32 twin and 4.9e-6 of |F| against the f64 reference (gates 1e-4 /
  5e-5 / 1e-4; skipped with a logged reason without an adapter); Couette (`tests/couette.rs`): moving-wall profile linear to 1e-9, mass
  conserved; half model (`tests/job.rs`): cube drag equal to the whole model to 1e-13; VC-CFD-21: the
  32-cells-per-diameter gate is the **ignored** test `tests/sphere.rs` (minutes on the CPU twin; run `cargo test --release -- --ignored`, device
  `auto`), CI runs a Re 20 smoke at 8 cells per diameter in a 4 D box (Cd 3.47 vs Schiller-Naumann 2.61: staircase sphere, 4.9 % blockage; gate
  0.5…1.8×). Job contract tests (`tests/job.rs`): outputs hashed, step limit recorded not converged, the three refusals. TypeScript:
  `tests/unit/aero/cfd/{flowJob,record}.test.ts` (job contract, record trust ladder, report staleness VC-CFD-52, coefficient cross-check),
  `server/tests/cfdSolve.test.ts` (fake runner: VC-CFD-50, 51, 52, 55, error mapping, tool wiring) and `cfdSolveNative.test.ts` (real binary,
  skipped when absent). VC-CFD-13, 23–25, 54 and the SC plans' GPU numbers stay open (M5).
- **Deviations noted.** One uniform grid (no nested refinement boxes of §5.2: the cost is the domain volume at the body resolution — the
  default external-aero domain at 128 cells per reference length is 10⁹ cells or more, refused by `prepare_cfd_case`, so real cases need `cellsPerReferenceLength` 16–48 or a custom box
  until M5 nests the grid); half-way bounce-back staircase walls (interpolated walls V1); τ is not raised automatically when a coarse grid puts it
  near ½ (only the < 0.501 rule applies; a candidate for raising `latticeMach` in M3); the transports `cfd_streamlines`, `cfd_slice`, `cfd_probe`,
  `cfd_stop` and the `gridStudy` option are not built (slices and probes come out of the solve itself); no VTK export; no overlay / Flow panel (M3).
  The `job` module keeps its serde shapes in `job/spec.rs`.

### M3a (result queries `cfd_probe`, `cfd_slice`, `cfd_streamlines`, and `cfd_stop`) — 2026-11-07

First slice of M3: the result-query side of the native solve. Not built here (later M3 slices): the overlay / legend, the `render_view`
overlay, the Flow panel, nested grid boxes, `gridStudy`, AA-pattern storage, `heightAboveGroundM` / an ABL reference profile.

- **The field is recorded.** `llull-compute flow` writes one more output, `field.bin` (`LLFD`, `llull_flow_core::field`: u32 version 1,
  grid nx ny nz, h, origin, the symmetry planes, then f32 ux, uy, uz, p per cell and a u8 fluid mask; the same time-averaged f32 fields the
  solve samples its own probes, slices and surface from). `cfd_solve` checks its header against the grid of `result.json`
  (`CFD_SOLVER_FAILED` otherwise), keeps it raw and content-addressed beside the bundle (`server/src/cfd/fileStore.ts`:
  `<FE store>/cfd-files/<sha256>.bin`, hashed by stream and copied by path, never read into one JavaScript Buffer, which caps at 2 GiB) and binds it in the bundle by hash:
  `CfdResultArtifact.field = { sha256, bytes }` (core `model/cfdResult.ts`). The field is not inside the bundle JSON (a 2e7-cell grid is
  340 MB); the bundle hash covers the field hash, so a query reads the field of exactly the recorded result. M2 bundles without a field
  are not read (no backward compatibility).
- **Queries are host transports, not registry commands** (as §4 lists them): they run a native job, which a pure command cannot. Their
  params are zod schemas of the plugin (`packages/domain-aero/src/cfd/queryParams.ts`); the protocol may not import a plugin, so the
  host declares the tools from those same objects (`server/src/cfd/cfdToolDefinitions.ts`, `defineHostTool`) and injects them into the
  catalog (`buildHostToolDefinitions(cfdToolDefinitions())`): one schema, no copy.
  `flowQueryInput` (pure, @aero) refuses unless the recorded result is **trusted** (recorded with its bundle; the bundle in this machine's
  store, hashing to the recorded hash; the recorded summary equal to the one recomputed from it: `CFD_RESULT_MISSING` /
  `CFD_RESULT_HASH_MISMATCH`) and **current** (`CFD_RESULT_STALE` when the case or the flow surface changed). Unlike `cfd_report`, which
  warns, a query refuses: it would read the field in a case frame and around a geometry that no longer exist (the FEA result queries
  refuse the same way). The queries never change the document; slices and streamlines are stored content-addressed in the same file store
  and returned by hash (`data.file`) for the overlay. The "adds … under a new hash, re-records" of §4 is not done: nothing is recorded, so
  a query needs no undo or history step.
- **Numerics in Rust (`llull-compute flow-query`, crate `llull-flow-core`).** `job.json` carries the case frame (the world axes of the
  case x / y / z), so every point, normal, velocity and output is in world metres / m/s. `field::FlowField::sample` is the trilinear rule
  of `sample::trilinear` (now one `Stencil` shared by probes, slices, surface sampling and streamlines, with the M2 sums kept in the same order),
  with the half-model mirror (a point in the dropped half samples its image, the normal velocity reversed). Probes: velocity, speed, p,
  and in the report cp and the speed ratio U / U∞ (uniform inflow, so the reference is the free stream; a height-dependent reference waits
  for the ABL inlet, V1); `miss` `solid` / `outside` per point. Slices: `slice::square_plane` (the M2 `slice-<k>.bin` uses it too), fields
  speed, p, cp, ux / uy / uz (world components), defaults spacing = h and extent = the largest grid extent, at most 512 samples per side.
  Streamlines (`streamline.rs`): classical **RK4 on the unit direction u / |u| with a fixed arc-length step** (default h / 2, at most h).
  §5.5 names Dormand-Prince RK45; a fixed step gives evenly spaced points, an exact length limit and one code path the GPU mirrors, and
  step control buys little at a step of at most one cell on a field that is trilinear inside each cell. Both directions by default; stops
  `left_domain` (the fluid box or its face layer), `wall` (the point enters a solid cell), `stagnation` (|u| < 1e-4 U∞), `max_length`
  (default 3 domain lengths), `max_steps` (default length / step, at most 20000); polylines Douglas-Peucker-decimated at h / 4; seeds
  from a line, plane (nu × nv), sphere (Fibonacci) or explicit rake, at most 4096. Output `streamlines.bin` (`LLST`: u32 version, lines,
  points, offsets, then f32 xyz and f32 speed).
- **GPU (§5.6).** `streamline.wgsl` (feature `gpu`, `gpu_streamline.rs`): one invocation per (seed, direction), the same RK4 and velocity
  rule in f32 on positions relative to the grid origin, the fluid mask as a bitset, tasks batched so the point buffer stays at most 64 MB,
  lengths re-summed in f64 on the host. Default device `auto` (a visual product that is not recorded, so device dependence harms no
  replay); `cpu` is the f64 path and **deterministic** (one independent integration per seed: bit-identical output for any thread count,
  tested; the native server test traces twice and compares the file hash); `gpu` / `auto` without an adapter trace on the CPU (warning
  `CFD_GPU_UNAVAILABLE` for `gpu`, the reason in `gpuFallback` for `auto`). VC-CFD-42 (`tests/gpu_streamlines.rs`): on an analytic helix
  field with a solid block, GPU and CPU agree point for point to **2.3e-5 m** on a 4 m domain (gate 4e-4 m) with the same stop reasons
  (RTX 4080 Laptop, Vulkan).
- **`cfd_stop` and the solve lifecycle** (`server/src/native/sharedRun.ts`, the run lifecycle the deferred mesh jobs share). Identical concurrent solves (same case and job bytes) share
  one native run; each caller joins with its own signal (CLI Ctrl-C, or the closing `POST /exchange` request: `ExchangeHost.signal`, set
  by the CLI local backend and the exchange route) and its own progress sink. A caller whose signal aborts stops waiting at once
  (`CFD_CANCELLED`, nothing recorded); the run is killed (the runner's process-tree kill) when its last waiter leaves. `cfd_stop caseId`
  kills every run of the case in this host process (the backend with `--app`), answers every waiter `CFD_CANCELLED` and records nothing,
  also when the run finished in the same tick (the stopped flag wins). The "partial result is recorded `converged: false`" of §4 is not
  built: the solver writes no checkpoint, and a stop commits nothing (host-lifecycle rule); a graceful stop with a partial record needs a
  checkpointing solver (later). Nothing running gives `CFD_NOT_RUNNING` with the running cases. The second caller of a shared run finds it
  recorded and does not record it again (no duplicate history step).
- **Review round 1 (2026-11-08).** A run that rejects in the host (storing the field, the version probe, storing the bundle) answers
  `CFD_SOLVER_FAILED` with the reason, never `CFD_CANCELLED`. A query hands the stored field to the job by path (hard link, else copy);
  `llull-compute flow-query` re-hashes it against `fieldSha256` (`CFD_RESULT_HASH_MISMATCH`: a damaged store file), requires
  `field: "field.bin"` and a right-handed frame. A probe or slice sample inside a solid cell or in the face layer is a miss (`solid` /
  `outside`, NaN in a slice), the rule streamlines use, so a probe never returns the fluid values next to a body as its own. A max-side
  symmetry face is recorded at the grid face (`min + ceil((max - min) / h) h`), not at the requested `maxM`; tested on a box that
  does not divide into whole cells, and on both devices (VC-CFD-42 mirrored case: 1.9e-5 m). A zero slice normal is `CFD_PARAM_INVALID`.
  A completed request never aborts its run (the run is marked settled before any waiter releases it).
- **Codes.** New: `CFD_CANCELLED`, `CFD_NOT_RUNNING`. The queries also answer `CFD_PARAM_INVALID`, `CFD_NO_RESULT`, `CFD_RESULT_MISSING`,
  `CFD_RESULT_HASH_MISMATCH`, `CFD_RESULT_STALE`, `CFD_SOLVER_MISSING`, `CFD_TIMEOUT`, `CFD_SOLVER_FAILED` (`data.nativeCode`).
- **Validation.** Rust: `llull-flow-core` unit tests (field round trip and damage, half-model mirror, strict velocity, rotation circles,
  stop reasons, thread independence, decimation, plane patch) and `tests/query.rs` (world-frame probes in a rotated case frame, slice
  ranges and cp, stop reasons, bit-reproducible CPU file, half-model mirror symmetry, refusals for the field hash, the frame, a missing
  section, the seed cap and unknown fields, the auto device); `tests/gpu_streamlines.rs` (VC-CFD-42); `llull-flow-lbm/tests/job.rs` (the
  solve writes `field.bin` on its grid, and a `flow-query` probe reproduces the solve's own probes bit for bit). TypeScript:
  `tests/unit/aero/cfd/query.test.ts` (params, rakes, trust ladder, staleness, job defaults, answer cross-checks, field header, reports,
  schema pin); server `cfdQuery.test.ts` and `cfdStop.test.ts` (fake runner: stop, same-tick stop, per-caller signals, the last waiter
  kills the run, a shared run recorded once, wiring) and `cfdQueryNative.test.ts` (real binary: the probe equals the solve probe, slice,
  reproducible CPU streamlines, `cfd_stop` of a long solve). VC-CFD-40 (overlay legend) and 43 (GPU budget, 4096 seeds in at most 2 s)
  stay open.

### M3b audit and `record_cfd_grid_study` (first M5 slice) — 2026-11-23

- **Audit.** Everything the M3 query side asked for was already built in M3a: `cfd_probe`, `cfd_slice`, `cfd_streamlines` (native `flow-query`,
  CPU + GPU) and `cfd_stop` (host lifecycle, `sharedRun.ts`) with their Rust and TypeScript tests. Still open and untouched here: nested
  grid boxes (a multi-resolution LBM in `llull-flow-lbm`: a solver rewrite, not a slice), AA-pattern storage, the overlay / Flow panel
  (UI lane), VC-CFD-40 / 43.
- **`record_cfd_grid_study`** (plugin command, toolset `flow`; the pure half of the §4 `cfd_solve gridStudy` option). Params `caseId`,
  `resultsHashes` (three bundle hashes, any order), `quantity` (`cd` default, `cl`, `cdAM2`), `safetyFactor` (default 1.25). Each bundle is
  read from `ctx.cfdResults`, re-hashed, and must belong to the case: same case id and flow surface (current), and a case hash equal to the
  case's own or to the case with only `cellsPerReferenceLength = round(L / cellM)`. The coefficient is recomputed from the bundle forces and the
  case reference (`cfdSummary`). Sorted finest cell first, refinement ratios at least 1.1, then `@lib/convergence` `gciTriplet` (Celik 2008):
  observed order, Richardson value, fine-grid GCI (21 and 32), asymptotic ratio; a non-monotone triplet is recorded with its status and no
  GCI; unconverged solves are named in the summary. A fine value of exactly 0 has no relative GCI: the study stores `relativeUndefined: true`
  and the absolute `gciAbs` (unit of the coefficient) and the summary prints that. Stored in `doc.cfd.studies[caseId]` (replacing an earlier
  study), validated on load by a strict zod schema (`studySchema.ts`: every field finite, levels finest first, key equal to `caseId`, no study
  without its case).
  Each study carries `verified`. **Unverified replay** (as `record_cfd_results`): the optional `study` param is the study the transport returned.
  With a result store, every bundle must be in it (any missing: `CFD_RESULT_MISSING`) and the given study must equal the recomputed one
  (`CFD_RESULT_HASH_MISMATCH` otherwise). Only when the machine has NO result store (a replay elsewhere) is the echoed study kept, with
  `verified: false` and the summary "UNVERIFIED (no result store on this machine)", and only if it parses under the strict schema, is of this
  case, its three level hashes are exactly the three given ones, its `quantity` and `safetyFactor` equal the request's (defaults applied:
  `CFD_PARAM_INVALID`), its `caseHash` is the case's current hash (`CFD_INPUT_STALE`), and the case has no verified study yet (an unverified study
  never replaces a verified one). Any other case refuses `CFD_RESULT_MISSING`, nothing is kept.
  **Case lifecycle.** `update_cfd_case` reports `gridStudyStale` (data) and "its grid study is now stale" (summary) when the case hash differs from
  the study's `caseHash`; the study is kept, like a stale result. `delete_cfd_case` removes `doc.cfd.studies[caseId]` with the case and its result.
- **`cfd_solve gridStudy`** (host wiring, `server/src/cfd/flowGridStudy.ts`; schema in `@protocol/nativeTools`, CLI `gridStudy=true`). The
  levels are the case's own `cellsPerReferenceLength` n (the finest: the case as it stands, so its bundle is the one `record_cfd_results`
  accepts as current), n/2 and n/4: refinement ratio 2, each an integer within 8..2048, so n is a multiple of 4 from 32 (a coarser level
  than the case's own, because only the case-as-is bundle can be recorded; to study finer set n higher first with `update_cfd_case`). The
  coarser levels are the case with only `cellsPerReferenceLength` overridden, which `record_cfd_grid_study` accepts. All three jobs are built
  before anything runs, so a level out of bounds or not an integer is refused `CFD_PARAM_INVALID` (`data.gridStudy`), and a preparation row or
  the `deviceMemoryBytes` check of any level refuses with its own code, with nothing run. The levels run coarsest first (progress lines are
  prefixed `gridStudy k/3 (n cells/length)`); each bundle goes to the result store. The host then dispatches `record_cfd_results` for the finest
  and `record_cfd_grid_study` with the three hashes through the host's `applyCommand` (the registry): the study the command computes from the
  stored bundles (a dry `execute` on the current document) is passed back as `study`, so a replay on a machine without the store keeps it
  flagged unverified. Nothing else touches the document. `cfd_stop` (also in the gap between two solves: a running study is registered in
  the host) and the caller's signal cancel the whole study: the running solve's process tree is killed, the remaining levels do not start,
  nothing is recorded (`CFD_CANCELLED`); a failed level answers its own code with the level named in the summary. Tests:
  `server/tests/cfdGridStudy.test.ts` (fake runner whose drag follows the cell size) and the real CPU solver in
  `server/tests/cfdGridStudyNative.test.ts` (skipped without `llull-compute`).

### M3c Flow panel and viewport overlay (UI lane) — 2026-11-23

- **Flow panel** (`src/ui/panels/flow/`, sidebar tab `flow`, domain section: on the rail once the document has a case, in "More panels" while
  `create_cfd_case` is registered). Cases with a state badge (Not solved / Current / Stale / Not converged / Unverified); a "New case" form that
  gathers the selected solids, speed, altitude, angle of attack, reference area / length and cells per length and dispatches `create_cfd_case`
  (delete: `delete_cfd_case`); everything else keeps the command's named defaults. Solve: `cfd_solve` (device cpu / auto / gpu, optional
  `gridStudy`) and `cfd_stop` over `POST /exchange` like `topology_solve` (`flowTransport.ts`, `useFlowSolve.ts`); offline the buttons are disabled with
  the reason, a `CFD_CANCELLED` answer reads as stopped, not failed, and the panel shows the elapsed time (the transport answers when the run ends;
  per-sample progress lines are not streamed to the UI). The result section shows Cd / Cl / Cs / CdA from the recorded summary and, from the read-only
  `cfd_report`, the stale reasons, the unverified note, the warnings and the drag history chart; the study section shows the three levels (finest
  first), the observed order, extrapolated value, asymptotic ratio and fine-grid GCI, the verified / unverified badge, the non-monotone refusal
  (no GCI), the absolute GCI when the fine value is 0, unconverged levels, and a stale note. Whether a study is stale is decided
  by `cfd_report` (`data.study = { stale, staleReasons }`, from `resultStaleness` of the study's case hash and flow-surface hash against the case and
  geometry now, so a moved body shows too); the panel only displays it. The report is asked again on every document change except the selection.
- **Overlay** (`src/ui/viewport/3d/cfd/`): `CfdOverlay` (inside the floating-origin group) draws a `cfd_slice` patch as a nearest-filtered colour texture
  on one quad and `cfd_streamlines` as speed-coloured line segments; `CfdLegend` prints the field, unit, min / max and ramp. The panel gathers the
  query (a slice plane normal to a world axis through the case's moment point, or a plane rake of seeds one reference length upstream), runs the
  transport, fetches the stored file by hash, decodes it (`cfdFiles.ts`: pure LLSL / LLST decoders) and publishes it to `flowViewStore` with the hash of the result it read; closing the
  panel, a newer recorded result or a stale report drops it. The decoders refuse non-finite headers, offsets not starting at 0 and absurd counts, and are in
  the hostile-input table (`tests/helpers/hostile/uiReaders.ts`; the completeness check also scans `src/ui` for `parse*File`). The layers are not pickable
  (`raycast` off) and not `captureExclude`: capture / `render_view` frames include the computed flow. A solve's run state is kept per case in the store. Files are world metres; the overlay scales to document units. The colour scale is the shared `resultColor`.
- **Result files are served.** The query transports store `slice.bin` / `streamlines.bin` content-addressed
  (`server/src/cfd/fileStore.ts`) and return only the hash; `GET /cfd/file/<sha256>` (`server/src/cfdFileRoutes.ts`, tests `server/tests/cfdFileRoute.test.ts`)
  answers the verified bytes as `application/octet-stream`. It is guarded like `/live/snapshot` (`guardRead`: bearer token, loopback), 400 for a hash that is not
  64 lowercase hex (no path can leave the store), 404 when absent or damaged, 413 over 64 MiB (checked by `stat` before any read), 415 unless the file starts with the
  `LLSL` / `LLST` magic (a solve's `field.bin` never leaves through here). The UI calls it from `src/ui/services/cfdFiles.ts`.
  Also open: surface colours (Cp / Mach on the body: `surface.bin` is in the bundle, no query serves it),
  `render_view overlay=cfd:...` (CLI lane), VC-CFD-40 (legend ranges are tested in `tests/component/FlowPanel.test.tsx`; the native-side check is open).
- **Tests.** `tests/component/FlowPanel.test.tsx` (cases, param gathering and dispatch, solve / stop / failure, result, stale, unverified, study states, overlay
  queries, legend), `tests/unit/cfdOverlayFiles.test.ts` (decoders, quad, segments).

### M3b CLI: gridStudy options and the CFD render (CLI lane) — 2026-11-23

- **`cfd_solve gridStudy` takes `quantity` (cd | cl | cdAM2) and `safetyFactor` (1..10)**, forwarded as given to `record_cfd_grid_study` (the command's own defaults
  apply when omitted: cd, 1.25). The dry run of the study command uses the same params, so a mismatch is refused before anything is recorded.
- **`cfd_render`** (native transport, toolset flow; `server/src/cfd/flowRender.ts`) is the headless `render_view` with the flow overlay. Not a `render_view`
  `overlay=cfd:...` kind: a core overlay (`RenderOverlay.draw`) sees the document and a point-cloud port only, never the stored result files, so the kind would
  need a new overlay port in core (`OverlayView.ports`, the render context) plus a plugin overlay in `@aero`. The transport instead runs the same
  `cfd_slice` / `cfd_streamlines` transports (so the trust and staleness refusals are the queries': CFD_NO_RESULT, CFD_RESULT_STALE, CFD_RESULT_MISSING,
  CFD_SOLVER_MISSING, nothing rendered), decodes the stored LLSL / LLST files (`flowFiles.ts`), executes `render_view` with the other params and projects the layers
  with the camera it reports (`makeProjector`, orthographic): the slice as one coloured polygon per sample (thinned to 96 a side), streamlines as speed-coloured
  segments (at most 60 000), and a legend (field, unit, min .. max). Drawn over the surface, not depth-tested. `data` = render_view's data with the composed `svg`
  and `data.cfd`; `--save view.png` rasterizes it. Tests `server/tests/cfdRender.test.ts`.
- **Review round (CLI lane).** `cfd_render` refuses a turntable, `projection: perspective`, `fovDeg` and a perspective viewpoint with CFD_PARAM_INVALID (core draws no overlay there); the
  svg provenance (`svgSha256`) is recomputed over the composed picture. `cfd_solve` refuses a bad `quantity` / `safetyFactor`, or either without `gridStudy`, before any solve
  (bounds come from `record_cfd_grid_study`'s own schema, which also supplies the tool schema). The LLSL / LLST decoder is one pure module, `@aero/cfd/resultFiles`
  (`parseSliceFile`, `parseStreamlinesFile`; also refuses a non-finite position), read by the viewport and by `cfd_render`; its hostile-input registration is `tests/helpers/hostile/cfdFileReaders.ts`.
- **Follow-up (Lane 1 + aero):** a real `render_view` overlay kind `cfd` in `@aero` (a plugin `RenderOverlay` with `overlayOptions.cfd = { caseId, slice?, streamlines? }`) reading the
  stored result files through a new result-file port in `ctx` (`OverlayView.ports`); `cfd_render` then reduces to that overlay and its transport.
