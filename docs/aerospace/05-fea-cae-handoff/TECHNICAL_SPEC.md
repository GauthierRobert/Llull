# Gap 05: Structural analysis (CAE) hand-off — technical specification

Gap id **FEA** · status: specification · written 2026-10-15 · functional spec: [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md)
· validation: [`validation/README.md`](validation/README.md) · sources: [`validation/sources.md`](validation/sources.md)

## 1. Current state in llull

| Area                  | What exists                                                                                                                                       | Path                                                                                                | Limit for FEA                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Structural solver     | 2D frame analysis with the direct stiffness method (3 DOF per node), hinges and uniform member loads                                              | `packages/core/src/lib/frame2d.ts`                                                                  | Beams only, 2D, linear. No continuum, plate or shell elements and no eigen solver                                                                                                                                                    |
| Steel design checks   | EN 1993 frame, beam, column and bracing checks, ULS 1.35G + 1.5Q, Horne αcr                                                                       | `packages/domain-aec/src/industrial/{frames,steelDesign,purlins}/*.ts` (≈4.9k lines)                | AEC-specific. Members come from a frame definition, not from solid geometry                                                                                                                                                          |
| Materials             | `Material { name, density, color, metalness, roughness, finish? }`, `create_material`, `assign_material`                                          | `packages/core/src/model/types.ts` (`Material`), `packages/core/src/commands/document/materials.ts` | No E, ν or allowables. Density is in g/(doc unit)³, used by `mass_properties`                                                                                                                                                        |
| Exact geometry        | `GeometryKernel` with `evaluate`, `tessellate`, `topology` (faces with surface type and area, edges with mid points and samples) and `exportStep` | `packages/core/src/geometry/kernel.ts`, `packages/kernel-occt/src/*`                                | No face normals or centroids in `ShapeFace`, and no midsurface or defeature recipe nodes                                                                                                                                             |
| Topological targeting | `edgesNear` points re-resolved per replay (KI5)                                                                                                   | `packages/core/src/commands/brep/edgeSelection.ts`                                                  | Edges only. No `facesNear`                                                                                                                                                                                                           |
| Python bridge         | One short-lived CPython process per request (CadQuery), hard timeout (default 120 s), at most 2 concurrent runs, environment allow-list           | `server/src/pythonExchange.ts`, `server/python/llull_bridge.py`                                     | No mesh op                                                                                                                                                                                                                           |
| Child processes       | `trackChild()` registry with SIGKILL on shutdown                                                                                                  | `server/src/childProcesses.ts`                                                                      | Ready to reuse for `ccx`                                                                                                                                                                                                             |
| Exchange transport    | `CadExchangePort` and hand-written MCP exchange tools that apply document changes through the command bus                                         | `packages/mcp/src/exchangeTools.ts`, `server/src/exchangeRoutes.ts`, `server/src/cli/exchange.ts`   | A pattern to copy for `fea_mesh` / `fea_solve` / `fea_import_results`                                                                                                                                                                |
| Desktop               | Electron runs the unchanged server, and relocatable CPython plus CadQuery are staged by `desktop/scripts/prepare-python.mjs` (KI6)                | `desktop/`                                                                                          | No `ccx` binary and no mesher                                                                                                                                                                                                        |
| MCP toolsets          | `TOOLSET_NAMES = core, 2d, 3d, measure, parametric, assembly, exchange, building, civil`                                                          | `packages/mcp/src/toolsets.ts`                                                                      | No `analysis` toolset. `TOOLSET_NAMES` must gain `'analysis'` plus a getter returning `pluginToolNames('analysis')` and the ✱ transport names (invariant: every registered command and exchange tool belongs to exactly one toolset) |
| Plugins               | `CadPlugin { name, toolset, commands, guards?, document? }`. `installDefaultPlugins()` installs building, industrial and civil                    | `packages/core/src/plugins/plugin.ts`, `src/app/plugins.ts`                                         | —                                                                                                                                                                                                                                    |

A `grep` of `packages/`, `server/src` and `server/python` for `nastran|calculix|mesher|von mises|finite element`
finds nothing outside the AEC frame code: there is no FE capability today.

## 2. Target architecture

```
src/ui (Analysis panels, result overlay)          server/ (transport: fea_mesh, fea_solve, fea_import_results, CLI `llull fea …`)
        │ dispatch                                         │ spawns: llull-mesh (Netgen) · bundled CPython (pyNastran, meshio) · bundled ccx
        ▼                                                  ▼
src/app  installDefaultPlugins() + caePlugin       packages/mcp: exchangeTools-style FEA tools + toolset "analysis"
        ▼
packages/domain-cae/src  (@cae)  ── CadPlugin "cae", toolset "analysis"
   commands/: create_analysis, set_part_idealization, add_fea_constraint, add_fea_load, set_mesh_controls,
              record_fe_mesh, record_fea_results, set_result_view, add_result_probe, compute_margins,
              check_analysis, dispose_margin (human gate), …
   decks/:    inpWriter.ts, bdfWriter.ts   (pure: AnalysisModel + FeMesh → text)
   results/:  frdReader.ts, datReader.ts, derivedFields.ts (von Mises, principal), margins.ts
   checks/:   analytic.ts (beam, plate k, Kirsch)
        ▼ (public core API only, L10)
packages/core/src
   model/analysis.ts      AnalysisModel types (like model/building.ts, model/civil.ts)
   model/types.ts         CadDocument.analysis?   (materials: gap 08 MaterialRecord, read only — TR-FEA-04)
   geometry/shapeRecipe   + recipe ops 'midsurface', 'defeature' (kernel boundary stays a SHAPE, KI5)
   geometry/kernel.ts     (gap 01) GeometryKernel.faceQuery?.faceDetails → centroid + normal for face matching / facesNear
   lib/meshQuality.ts     Verdict metric port (pure)
   lib/vonMises.ts        tensor helpers (pure)
packages/kernel-occt/src  occtMidsurface.ts, occtDefeature.ts (KernelOps), face centroid/normal in occtTopology.ts
```

**Laws respected:**

- **L1.** Every document change is a command. Meshing and solving are _transports_ outside the document, like
  `import_step` today. They feed results back through the pure commands `record_fe_mesh` and `record_fea_results` on the command
  bus (undo and broadcast), which check the artifact store through an injected read-only port (§4.1).
- **L2.** `@cae` imports only core's public API. Processes, files and the network live in `server/` and `desktop/`.
- **L3.** Commands return a new document.
- **L4.** The `analysis` slice is the only analysis state. The big arrays (mesh, full results) live in a
  content-addressed cache keyed by hashes stored in the document. The document stays the source of truth because the cache can be rebuilt
  from document data: meshes from geometry plus controls plus mesher version, and results from a re-solve.
- **L5.** Schemas come from zod. The MCP view uses toolset `analysis`.
- **L6.** The server forwards and spawns. It holds no FE logic: deck writing and result parsing are pure functions in `@cae`.
- **L8.** Analysis commands record `FeatureStep`s. Targets are point-based and re-resolve on replay. Derived idealization
  geometry (midsurface, defeatured shape) is read-only plugin geometry, re-derived on load, and protected by derivation guards.
- **L9.** Midsurface and defeature are `ShapeRecipe` nodes evaluated by `ctx.kernel` (`requiresKernel: true`), and OCC implements
  them. Manifold returns null and the commands say that OCC is needed.
- **L10.** CAE is a new domain plugin `packages/domain-cae` (alias `@cae/*` in `tsconfig.base.json`), installed in
  `src/app/plugins.ts`. Core gets data types only, as it does for `building`/`civil`.

**Requirements (technical)**

| Id        | Pri               | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-FEA-01 | MUST              | New workspace `packages/domain-cae` with a `CadPlugin { name: 'cae', toolset: 'analysis', commands, guards, document }`. `document.validate`, `restore` and `derivedEntityIds` handle the `analysis` slice.                                                                                                                                                                                                                                                                                                                                                                   |
| TR-FEA-02 | MUST              | `CadDocument.analysis?: AnalysisModel` stays absent until the first analysis command. A document version bump with migration is not needed because the field is optional. The persistence validation (`commands/persistence/validation.ts`) delegates to the plugin `validate`.                                                                                                                                                                                                                                                                                               |
| TR-FEA-03 | MUST              | `FeaTarget` resolution: `facesNear` picks the face whose surface (sampled tessellation) is nearest to each point. `edgesNear` reuses `edgeSelection.ts`. `pointsNear` picks the nearest B-rep vertex, or a mesh node when no vertex is within tolerance. Ties within 1e-6 × model size are an error.                                                                                                                                                                                                                                                                          |
| TR-FEA-04 | MUST              | FEA defines **no material fields of its own**. It consumes the gap 08 MAT material record (`../08-materials-standards-libraries/TECHNICAL_SPEC.md` TR-MAT-11 record / `PropertyValue` / `Provenance`, TR-MAT-01 units, TR-MAT-10 density resolution, TR-MAT-12 allowable query with no basis substitution). FEA only **reads** a resolved view per part (§3 `FeaMaterialView`): `E`, `nu`, optional `G`, `density`, and for margins `Ftu`/`Fty` (optionally `Fsu`/`Fcy`) with their `basis` and `provenance`. Materials are created and edited only with the gap 08 commands. |
| TR-FEA-05 | MUST              | The FE mesh and results are stored in `FeArtifactStore` (server/desktop: `~/.llull/cache/fea/<sha256>.{mesh,res}.json.gz`, web: IndexedDB) under a `meshHash`/`resultsHash`. The document stores only summaries plus hashes. A missing artifact gives the state `missing` and asks for a re-mesh or re-solve, with no silent recompute.                                                                                                                                                                                                                                       |
| TR-FEA-06 | MUST              | Staleness is computed, never stored: `analysisInputHash = sha256(canonical JSON of {geometry recipeKeys of the analysed entities, idealization, materials used, constraints, loads, mesh controls})`. A mesh is valid iff its `inputHash` equals the current hash minus the loads and BCs. Results are valid iff their `inputHash` equals the full current hash.                                                                                                                                                                                                              |
| TR-FEA-07 | MUST              | Units: `unitSystem` is fixed at `create_analysis` from the document unit (mm → `N-mm-t-s`, m → `N-m-kg-s`, in → `lbf-in-slinch-s`). The writers convert the gap 08 record quantities (any unit `@lib/quantity` parses, TR-MAT-01) into the analysis system once, in `@cae/units.ts`.                                                                                                                                                                                                                                                                                          |
| TR-FEA-20 | SHOULD            | Midsurface as a `ShapeRecipe` node `midsurface`, evaluated by OCC: a recipe fast path, then face-pairing (§5.2). Manifold returns null.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| TR-FEA-21 | SHOULD            | Defeature as a recipe node `defeature` (OCC `BRepAlgoAPI_Defeaturing`, applied by `llull-mesh` on STEP parts) (§5.3).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| TR-FEA-30 | MUST              | Meshing in the `llull-mesh` sidecar (Netgen, one JSON request / response), deterministic (one Netgen thread). `meshHash` = sha256 of the canonical node and element arrays (§5.4).                                                                                                                                                                                                                                                                                                                                                                                            |
| TR-FEA-31 | MUST              | `@lib/meshQuality.ts` is a pure port of the Verdict metrics (§5.5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| TR-FEA-32 | MUST              | llull face to mesher (Netgen B-rep) face mapping by area and centroid. Ambiguity is an error (§5.1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| TR-FEA-33 | MUST              | `record_fe_mesh` / `record_fea_results` stay registry commands (undo, replay, broadcast) but are **validated against the artifact store** (§4.1 trust model): the referenced artifact must exist in `FeArtifactStore` under `meshHash`/`resultsHash`, its content sha256 must equal that hash, and the summary must equal the one recomputed from the artifact. Otherwise the command is a no-op with a reason.                                                                                                                                                               |
| TR-FEA-40 | MUST              | `@cae/decks/inpWriter.ts`: pure and deterministic. Output is byte-identical for identical inputs (§5.6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| TR-FEA-41 | MUST (V1)         | `@cae/decks/bdfWriter.ts`: small-field fixed format, verified by pyNastran `read_bdf(xref=True)` (§5.6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| TR-FEA-50 | MUST              | `@cae/results/{frdReader,datReader}.ts`: streaming, fixed-column parse (§5.7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| TR-FEA-60 | MUST              | `@cae/results/margins.ts` implements §5.8. There is no averaging across parts, and singular zones are reported separately.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| TR-FEA-70 | MUST              | `server/src/feaSolve.ts` spawns `ccx` with `trackChild`, a timeout, cancel, and log capture (§5.9).                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| TR-FEA-80 | SHOULD            | Performance budgets in §8 are enforced by the production-gate scenario VC-FEA-53.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| TR-FEA-90 | MUST              | Agent-first result contract (AF-10/11/31–35): `compute_margins`, `check_analysis` and `analysis_report` follow §5.8/§7.1; factors carry `source`/`defaulted`; `unverified` is the OR of all gap 08 inputs' flags; `reviewRequired` is always true on margins.                                                                                                                                                                                                                                                                                                                 |
| TR-FEA-91 | MUST              | `dispose_margin` verifies a human-held signature through the gap 09 signing port; the CLI/MCP agent path cannot supply one (AF-34).                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| TR-FEA-92 | SHOULD (V1, RS-5) | Headless field plots (`render_fea_results … --save plot.png`) get a GPU raster path through `llull-compute raster` (crate `llull-raster`, wgpu offscreen) per §2.1. The TS z-buffer `packages/domain-cae/src/results/fieldRaster.ts` stays the reference, the hash path and the small-case path. Native vs TS pixel agreement: VC-FEA-29.                                                                                                                                                                                                                                     |

### 2.1 Stack amendment (RS1, 2026-10-18)

Decided by the owner in [RS1](../../decisions/RS1-native-compute.md) (programme step **RS-5**, shared with plant 09 VIS).

| Item                                                                            | Before                                                         | Now                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field-plot raster (`render_fea_results` → `fieldPlotSvg.ts` → `fieldRaster.ts`) | CPU z-buffer in TS (2× supersampling, PNG embedded in the SVG) | unchanged as the default, the reference and the hash path; small plots always use it                                                                                                                                                                                                                              |
| Headless CLI renders of large plots                                             | same TS raster                                                 | host path in `server/`: the CLI writes the same `RasterInput` (faces, view, levels, area) to a job folder and runs `llull-compute raster` (crate `llull-raster`, wgpu offscreen, CPU twin per RS1 §2 rule 6); the returned PNG goes into the same SVG frame (legend, markers, title still from `fieldPlotSvg.ts`) |
| Selection                                                                       | —                                                              | TS below a triangle threshold (TBD — measure the crossover on the reference machine), or when `--raster ts` is given; native above it or with `--raster gpu`; missing binary or no adapter → TS with a logged reason (`NATIVE_TOOL_MISSING`)                                                                      |
| Provenance                                                                      | —                                                              | `data.raster = { engine: 'ts' \| 'native-gpu' \| 'native-cpu', device?, deterministic }`; a GPU raster is a picture (`deterministic: false`); any image hash that a test or report pins comes from the TS raster                                                                                                  |
| Viewport result colouring                                                       | WebGL (three.js, GPU attribute swap)                           | unchanged: the viewport stays WebGL; RS-5 is headless only                                                                                                                                                                                                                                                        |

The registry command stays pure and writes nothing to the document (L1); `packages/domain-cae` does not import native code (L2).

## 3. Data model

```ts
// Materials: NO new core material fields (TR-FEA-04). Gap 08 owns MaterialRecord / PropertyValue / Provenance.
// @cae/materials.ts builds this read-only view per analysed part from the gap 08 record (Material.recordId):
export interface FeaMaterialView {
  readonly materialName: string;
  readonly recordId: string;
  /** Preferred PropertyValues, converted to the analysis unit system (TR-FEA-07). G absent = E / (2 (1 + nu)). */
  readonly E: number;
  readonly nu: number;
  readonly G?: number;
  readonly density: number;
  /** For compute_margins only; each carries the gap 08 basis + provenance unchanged (shown in MS reports). */
  readonly allowables: Partial<Record<'Ftu' | 'Fty' | 'Fsu' | 'Fcy', { value: number; basis: string; provenance: string }>>;
}
export interface CadDocument {
  /* existing fields */ analysis?: AnalysisModel;
}

// packages/core/src/model/analysis.ts (new)
export type AnalysisType = 'static' | 'modal' | 'buckling';
export type FeSolver = 'calculix' | 'nastran';
export type UnitSystem = 'N-mm-t-s' | 'N-m-kg-s' | 'lbf-in-slinch-s';
export type Idealization =
  | { readonly kind: 'solid' }
  | { readonly kind: 'plane_stress'; readonly thickness: number; readonly sourceFacesNear: readonly Vec3[] }
  | {
      readonly kind: 'shell';
      readonly thickness: number | 'auto';
      readonly offset: 'mid' | 'top' | 'bottom';
      readonly midsurface: { readonly maxThickness: number; readonly angularTolDeg: number };
    }
  | {
      readonly kind: 'beam';
      readonly section: BeamSection;
      readonly sectionFrom: 'geometry' | 'given';
      readonly axis: Vec3;
      readonly orientation: Vec3;
    }; // §13.x Beam parts

export interface FeaTarget {
  readonly entityId: EntityId;
  readonly facesNear?: readonly Vec3[];
  readonly edgesNear?: readonly Vec3[];
  readonly pointsNear?: readonly Vec3[];
  /** Imprint: restrict to the curve where the target faces meet this plane (LE10 mid-plane edge). */
  readonly intersectPlane?: { readonly point: Vec3; readonly normal: Vec3 };
}
export interface FeaConstraint {
  readonly id: string;
  name: string;
  kind: 'fixed' | 'pinned' | 'symmetry' | 'displacement';
  /** displacement only; absent DOF = free. Values in analysis length unit (0 = fixed). */
  dofs?: Partial<Record<'ux' | 'uy' | 'uz' | 'rx' | 'ry' | 'rz', number>>;
  target: FeaTarget;
}
export type LoadCategory = 'limit' | 'ultimate';
export interface FeaLoad {
  readonly id: string;
  name: string;
  loadCase: string;
  category: LoadCategory;
  kind: 'force' | 'pressure' | 'gravity' | 'moment';
  target?: FeaTarget; // absent for gravity
  vector?: Vec3; // force N / moment N·mm (analysis units) / gravity accel
  magnitude?: number; // pressure, + = compressive (into the material)
  distribution?: 'total' | 'per_node';
  /** moment / remote force: distributing coupling reference point (RBE3 / *DISTRIBUTING COUPLING). */
  referencePoint?: Vec3;
}
export interface MeshControls {
  mesher: 'netgen';
  elementFamily: 'tet' | 'tri' | 'quad' | 'shell_quad' | 'shell_tri' | 'hex_dominant';
  order: 1 | 2;
  globalSize: number;
  minSize?: number;
  refinements: { target: FeaTarget; size: number }[];
  optimize: 'default' | 'netgen' | 'high_order' | 'none';
}
export interface FactorSet {
  /** 14 CFR 25.303 default 1.5 on limit loads. */
  ultimate: number;
  /** Yield (limit) factor, default 1.0 (no detrimental permanent deformation at limit, 25.305). */
  yield: number;
  /** Additional multiplicative factors with mandatory justification (e.g. fitting factor). */
  extra: { name: string; value: number; justification: string }[];
}
export interface MeshSummary {
  readonly meshHash: string;
  readonly inputHash: string;
  readonly mesher: string;
  readonly mesherVersion: string;
  readonly nodes: number;
  readonly elements: Record<string, number>; // e.g. { C3D10: 41233 }
  readonly quality: QualitySummary;
  readonly warnings: readonly string[];
  /** llull face index -> mesher surface tag, with match residuals (TR-FEA-32). */
  readonly faceMap: readonly { entityId: EntityId; faceIndex: number; tag: number; residual: number }[];
}
export interface QualitySummary {
  readonly metrics: Record<string, { min: number; max: number; p01: number; p99: number; outsideAcceptable: number }>;
  readonly inverted: number;
}
export interface ResultsSummary {
  readonly resultsHash: string;
  readonly inputHash: string;
  readonly solver: string;
  readonly solverVersion: string;
  readonly loadCases: readonly {
    name: string;
    category: LoadCategory;
    maxVonMises: { value: number; at: Vec3; entityId: EntityId };
    maxDisplacement: { value: number; at: Vec3 };
  }[];
  readonly frequenciesHz?: readonly number[];
  readonly bucklingFactors?: readonly number[];
  readonly units: UnitSystem;
}
export interface AnalysisCase {
  readonly id: string;
  name: string;
  type: AnalysisType;
  solver: FeSolver;
  unitSystem: UnitSystem;
  modes?: number;
  factors: FactorSet;
  parts: Record<EntityId, Idealization>;
  constraints: Record<string, FeaConstraint>;
  constraintOrder: string[];
  loads: Record<string, FeaLoad>;
  loadOrder: string[];
  mesh: MeshControls;
  meshSummary?: MeshSummary;
  results?: ResultsSummary;
  probes: Record<string, { name: string; point: Vec3; quantity: string }>;
  view?: {
    field: 'von_mises' | 'u_mag' | 'u_x' | 'u_y' | 'u_z' | 's_xx' | 's_yy' | 's_zz' | 'mode';
    loadCase?: string;
    mode?: number;
    deformationScale: number;
  };
}
export interface AnalysisModel {
  cases: Record<string, AnalysisCase>;
  caseOrder: string[];
}

// Cache artifacts (not in the document) — @cae/artifacts.ts
export interface FeMesh {
  readonly nodes: Float64Array; // xyz, analysis units
  readonly blocks: readonly { type: FeElementType; partEntityId: EntityId; conn: Uint32Array }[];
  readonly nodeSets: Record<string, Uint32Array>;
  readonly faceSets: Record<string, Uint32Array>; // per target id
}
export type FeElementType = 'C3D4' | 'C3D10' | 'CPS3' | 'CPS6' | 'CPS4' | 'CPS8' | 'S3' | 'S6' | 'S4' | 'S8';
```

Ids follow the step-scoped convention: `an-<step>.<k>`, `fc-…` and `fl-…` (L8).
The canonical element naming is CalculiX/ABAQUS, and the BDF writer maps C3D4→CTETRA(4), C3D10→CTETRA(10), S4→CQUAD4,
S3→CTRIA3, S8→CQUAD8 and S6→CTRIA6 [R14]. The node order follows each code's convention, and it is unit-tested.

## 4. Commands

The plugin `cae` uses toolset `analysis`. ✱ marks a transport tool (MCP/CLI/REST), hand-written like the
`exchangeTools`. It is not a registry command, because it runs external processes, and it applies its result through the
pure commands in the table.

| Name                                                                                       | Kind                                       | Params sketch                                                                                                                                                                                 | Tags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (gap 08) `define_material_record`, `set_material_property`, `create_material` + `recordId` | mutating, core (owned by gap 08)           | see gap 08 TECHNICAL_SPEC §4.1                                                                                                                                                                | FEA adds only a validation rule on `set_material_property`: `E` > 0, `G` > 0, −1 < `nu` < 0.5 → otherwise no-op                                                                                                                                                                                                                                                                                                                                                                                                |
| `create_analysis`                                                                          | mutating                                   | `{ name, analysisType, solver?='calculix', unitSystem?, modes?=10, factors?: { ultimate?=1.5, yield?=1.0, extra? } }`                                                                         | @affects analysis.cases · @invariant unitSystem matches doc units unless explicit · @failure modes ∉ [1, 200]                                                                                                                                                                                                                                                                                                                                                                                                  |
| `delete_analysis`                                                                          | mutating                                   | `{ analysisId }`                                                                                                                                                                              | @affects analysis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `set_part_idealization`                                                                    | mutating                                   | `{ analysisId, entityId, idealization: 'solid'\|'plane_stress'\|'shell', thickness?, sourceFacesNear?, offset?, midsurface? }`                                                                | @affects case.parts · @failure non-3D entity, plane_stress source face not planar, shell on Manifold                                                                                                                                                                                                                                                                                                                                                                                                           |
| `extract_midsurface`                                                                       | query (requiresKernel)                     | `{ entityId, maxThickness, angularTolDeg?=1 }` → `data { faces, coverage, unpairedFaces[], thicknesses[] }`                                                                                   | preview for UI/agents. The geometry is derived when idealization = shell                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `defeature_for_analysis`                                                                   | mutating (requiresKernel)                  | `{ analysisId, entityId, maxFeatureSize?, facesNear? }`                                                                                                                                       | @affects case.parts[e].defeature (recipe node) · @invariant design entity untouched · @failure OCC Defeaturing refused → summary names the faces                                                                                                                                                                                                                                                                                                                                                               |
| `add_fea_constraint` / `update_fea_constraint` / `delete_analysis_item`                    | mutating                                   | `{ analysisId, name, kind, dofs?, target }`                                                                                                                                                   | @affects case.constraints · @failure target unresolved / ambiguous                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `add_fea_load` / `update_fea_load` / `delete_analysis_item`                                | mutating                                   | `{ analysisId, name, kind, loadCase, category, target?, vector?, magnitude?, distribution?, referencePoint? }`                                                                                | @failure vector missing for force/gravity, magnitude missing for pressure                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `set_analysis_factors`                                                                     | mutating                                   | `{ analysisId, ultimate?, yield?, extra? }`                                                                                                                                                   | @invariant every factor ≥ 1, extra needs a justification                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `set_mesh_controls`                                                                        | mutating                                   | `{ analysisId, mesher?, elementFamily, order, globalSize, minSize?, refinements?, optimize? }`                                                                                                | @invariant globalSize > 0, refinement size ≤ globalSize                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `record_fe_mesh`                                                                           | mutating (registry; validated, §4.1)       | `{ analysisId, summary: MeshSummary }`                                                                                                                                                        | @affects case.meshSummary, clears results · @invariant artifact for `meshHash` exists in the store, its sha256 = `meshHash`, summary = recomputed summary · @failure artifact missing / hash or summary mismatch / inputHash ≠ current → no-op                                                                                                                                                                                                                                                                 |
| `record_fea_results`                                                                       | mutating (registry; validated, §4.1)       | `{ analysisId, summary: ResultsSummary }`                                                                                                                                                     | @invariant as `record_fe_mesh` for `resultsHash` · @failure no mesh, meshHash mismatch, artifact missing, hash or summary mismatch → no-op                                                                                                                                                                                                                                                                                                                                                                     |
| `set_result_view`                                                                          | mutating (presentation, like `set_camera`) | `{ analysisId, field, loadCase?, mode?, deformationScale? }`                                                                                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `add_result_probe` / `delete_analysis_item`                                                | mutating                                   | `{ analysisId, name, point, quantity }`                                                                                                                                                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `analysis_report`                                                                          | query                                      | `{ analysisId }` (all values with units, AF-10) → `data { state: 'unmeshed'\|'meshed'\|'solved'\|'stale'\|'missing', mesh, quality, results, probes }`                                        | read-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `compute_margins`                                                                          | query                                      | `{ analysisId, criterion?='von_mises', allowable?: 'ftu'\|'fty'\|{ value, unit }, groupBy?: 'part'\|'target', loadCases?, marginalBand?: number (MS units, no default) }` → `data` shape §5.8 | @invariant every factor named with `source` + `defaulted` (AF-31); every row `reviewRequired: true` (AF-33); `unverified` propagated from gap 08 inputs (AF-32) · @failure `FEA_RESULTS_STALE`, `FEA_RESULTS_MISSING`, `FEA_MATERIAL_NO_ALLOWABLE` (unless an explicit allowable is given)                                                                                                                                                                                                                     |
| `check_analysis`                                                                           | query                                      | `{ analysisId }` → `data { status: 'pass'\|'warn'\|'fail', items: [{ code, severity, ids[], path?, message, remediation }], reviewRequired: true }`                                           | read-only readiness check (AF-20) over set-up, mesh, results and margins; codes §7.1. The agent ends every FEA job with it                                                                                                                                                                                                                                                                                                                                                                                     |
| `dispose_margin`                                                                           | mutating, **human gate**                   | `{ analysisId, rowId, decision: 'accepted'\|'rejected'\|'redesign', justification, confirmation }`                                                                                            | @affects case.dispositions, analysis.dispositionLedger · @invariant `confirmation` (the human signature; never written to the history, spent last and once, replay re-applies it from `analysis.dispositionLedger`) must verify against a human-held key through the gap 09 signing port (`humanSignatureRequired`); the disposition records rowId, the results hash and the signer · @failure agent caller or no valid human signature → `FEA_HUMAN_GATE`, doc unchanged; stale results → `FEA_RESULTS_STALE` |
| `hand_check`                                                                               | query                                      | `{ check: 'cantilever'\|'ss_beam'\|'ss_plate_buckling'\|'kirsch_kt', inputs }` → value + formula                                                                                              | pure. Matches `generate_fea_analytic.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ✱ `fea_mesh`                                                                               | transport                                  | `{ analysisId }`                                                                                                                                                                              | runs `llull-mesh` (Netgen), stores the artifact, dispatches `record_fe_mesh`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ✱ `fea_solve`                                                                              | transport                                  | `{ analysisId, timeoutS?=600, threads? }`                                                                                                                                                     | writes the INP, runs `ccx`, parses FRD/DAT, stores the artifact, dispatches `record_fea_results`                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✱ `fea_import_results`                                                                     | transport                                  | `{ analysisId, path, format: 'frd'\|'op2' }`                                                                                                                                                  | external results. They must match `meshHash`, or they are imported as a review-only `foreign` mesh                                                                                                                                                                                                                                                                                                                                                                                                             |
| ✱ `fea_export`                                                                             | transport                                  | `{ analysisId, format: 'calculix_inp'\|'nastran_bdf'\|'vtu', path? }` → `{ text \| path, sha256 }`                                                                                            | the **only** solver-deck export (no registry command: a deck needs the mesh artifact, which is not document data). Pure writers in `@cae/decks` plus a file write. Refuses stale or missing meshes, materials without E/ν, and inverted elements                                                                                                                                                                                                                                                               |
| ✱ `fea_result_field`                                                                       | transport (read)                           | `{ analysisId, field, loadCase?, mode? }` → per-vertex scalars of the skin mesh                                                                                                               | for UI/MCP rendering. Nothing is stored                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 4.1 Trust model for `record_fe_mesh` / `record_fea_results` (TR-FEA-33)

They are ordinary registry commands, so any caller (UI, CLI, MCP agent) can reach them through `execute` (L5).
They are therefore **never trusted on their params alone**:

1. `ctx.feaArtifacts` (an injected read-only port, like `ctx.kernel`; implemented by `server/`/`desktop/` over
   `FeArtifactStore` and by `src/ui` over IndexedDB) must return the artifact for `meshHash` / `resultsHash`. No port or
   no artifact → no-op, "artifact not found".
2. The artifact's content sha256 must equal the hash, and the summary (node/element counts, quality, max values,
   frequencies) must equal the summary recomputed from it by the pure `@cae` summarisers → otherwise no-op, "summary mismatch".
3. `inputHash` must equal the current analysis input hash (TR-FEA-06); results also need `meshHash` = the recorded mesh.
4. Only artifacts written by the host transports (`fea_mesh`, `fea_solve`, `fea_import_results`) enter the store, and each
   records its producer (mesher/solver name and version, `transport` or `foreign`). An imported foreign result is shown as
   review-only and is never used by `compute_margins`.

So an agent can replay or re-record a real artifact, but cannot inject a fabricated mesh or result summary. Replay on a
machine without the artifact leaves the step recorded and the state `missing` (TR-FEA-05), never a guessed value.

## 5. Kernel / algorithms

### 5.1 Face data and targeting (TR-FEA-03, TR-FEA-32)

- Face centroid and normal come from the gap 01 face-query port (`GeometryKernel.faceQuery?.faceDetails`, TR-KRN-90..92,
  docs/aerospace/01-exact-brep-kernel/TECHNICAL_SPEC.md §5.9); FEA requires `centroid: Vec3` and `normal?: Vec3` (planar faces) from `BRepGProp::SurfaceProperties`. OCC already uses
  `BRepGProp`/`GProp_GProps` (`occtTopology.ts`), and the plane comes from `BRepAdaptor_Surface`.
- `facesNear` resolution measures the distance from the point to each face's sampled tessellation triangles (reusing `tessellate`) and takes the
  argmin. Ambiguity means a second-best face within `1e-6 × diag(AABB)`.
- **TR-FEA-32 face mapping** from llull to the mesher after `exportStep`: `llull-mesh` reads the STEP with OCCT and Netgen meshes that
  B-rep, so the mesh faces and edges are its B-rep faces and edges (Netgen's face map) [R11]. For every llull face, the candidate mesher faces are those with
  `|area − area'| ≤ 1e-6·area` and centroid distance ≤ 1e-6·diag. Exactly one candidate is required, otherwise the run fails with `AMBIGUOUS_FACE_MAP`.
  The residuals go into `MeshSummary.faceMap`. Element and node sets for each target are then built from the mesh faces / edges of the
  mapped B-rep faces / edges.
- `intersectPlane` (LE10 mid-plane edge) is BUILT (FEA-PLANE-MESH): `llull-mesh` splits the STEP part with the plane (`BRepAlgoAPI_Splitter`, plane face bounded to 2 x the part's box diagonal, facade `Shape::imprinted`) before meshing, so the mesh conforms to the section; the target is the nodes on the section edges (every edge of the selected `facesNear` faces whose samples lie within 1e-5 x the part diagonal of the plane), with no face set of its own. The cut solids share the cut face (one Netgen domain per solid; every tet is kept). The rest of the targets are carried over to the split faces / edges by origin; an edge target maps to the split edges whose samples lie within 1e-5 x the diagonal of one of its edges, after a bounding box prefilter (FEA-PLANE-MESH-b: facade `Shape::edge_bounds` = the curve's box grown by the edge tolerance plus each vertex point grown by its own tolerance, all that `edge_distance` measures to; the original edge's box, grown by 2 x the tolerance, must meet the split edge's box, then hold its samples; both are necessary conditions, so the same edges are found, tested against the unfiltered pass on a 600-edge perforated plate, the plate with a hole, oblique / in-plane / near-tangent cuts of the box, a box with a vertex 2.8e-3 off its curves and NIST CTC-01 with B-spline edges): all 600 edges of that plate against its 664 split edges 1.13-1.45 s -> 17-21 ms, 4 edges 16-20 ms -> 0.8-1.0 ms, CTC-01 (322 edges, oblique plane) 0.41-0.44 s -> 14 ms (release, 4-core Linux, one test thread). A plane missing the part, tangent to it, or lying in one of its faces (a coincident plane splits nothing: `Shape::imprinted` returns none) is `FEA_TARGET_UNRESOLVED` ("does not cut"), as is a plane missing the selected faces; planes equal within 1e-9 (either normal sign) are imprinted once; conformity is tested (no coincident nodes, cut nodes shared by both sides by signed distance to the plane, any normal, an oblique plane included, one connected component) and a cantilever with a mid-span plane target matches the unsplit tip deflection (`server/tests/feaPlaneSplitSolve.test.ts`); `intersectPlane` without `facesNear` is refused at command time; STL / midsurface parts and conformal bonding answer `FEA_TARGET_PLANE_UNSUPPORTED` from the mesher (never ignored). Original design text (kept): applied in the mesher with an OCCT general fuse of the volume and a plane face before
  meshing. This imprints the curve, and the physical group takes the new curves that lie in the plane on the target faces.

### 5.2 Midsurface (FR-FEA-05, TR-FEA-20)

This is llull's design. No source was verified for it (see sources.md, "Not verified").

1. Classify the faces of the solid's exact B-rep as `plane` / `cylinder` / other (`FaceSurface`).
2. **Pairing.** Two planar faces form a pair when their normals are antiparallel within `angularTolDeg`, their plane gap t is ≤ `maxThickness`, and
   their projections overlap (`BRepAlgoAPI_Common` of the projected faces has area > 0). Two cylindrical faces form a pair when they are coaxial
   with radius difference t ≤ `maxThickness` and their angular and axial spans overlap.
3. **Mid faces.** Planar pairs get a face on the mid plane bounded by the projected overlap region. Cylindrical pairs get a
   cylinder of radius (r1 + r2)/2 over the overlap spans. Thickness per mid face = t.
4. **Connection.** Each mid face is extended up to its neighbours' mid planes (`BRepAlgoAPI_Splitter`/`Section`), the faces are
   sewn (`BRepBuilderAPI_Sewing`, tolerance = 0.5 × min t) and `ShapeUpgrade_UnifySameDomain` runs (already used after booleans).
5. **Coverage** = Σ area(paired faces) / Σ area(all faces except edge-strip faces of width ≤ maxThickness).
   Unpaired faces are listed. Shell export needs coverage ≥ 0.98, or the user overrides it.
6. **Fast path.** When the recipe proves a constant wall, the midsurface comes straight from the recipe: a `shell_solid` result
   (offset by t/2 of the kept faces through `BRepOffsetAPI_MakeOffsetShape`, already bound in `occtKernel.ts`), or an
   `extrude_profile` of a thin closed polyline (an extrusion of the profile's midline). This fast path is what VC-FEA-03 tests.
7. The result is a new `ShapeRecipe` node `{ op: 'midsurface', source, maxThickness, angularTolDeg }`. The kernel returns a
   handle to an open shell (a `TopoDS_Shell`/compound), and `tessellate` renders it as an overlay. `exportStep` writes it for the mesher.

### 5.3 Defeaturing (FR-FEA-06)

Recipe node `{ op: 'defeature', source, faces: Vec3[] | { maxFeatureSize } }`. On OCC it uses `BRepAlgoAPI_Defeaturing`,
applied by `llull-mesh` to STEP parts before meshing (native OCCT 7.9.2, the build Netgen links, NG1). Feature detection by size: a cylindrical face
of radius ≤ s/2 that forms a through-hole loop, a fillet (cylinder or torus blend face, radius ≤ s), or a chamfer (planar strip of width ≤ s).

### 5.4 Meshing op (Netgen, native sidecar): `solver/bins/llull-mesh`

Decision [NG1](../../decisions/NG1-netgen-mesher.md): Netgen 6.2.2604 (nglib + ngcore, LGPL-2.1, shared libraries linked dynamically, built against
the kernel's OCCT 7.9.2 by `solver/scripts/build-netgen.mjs`; crate `solver/crates/llull-netgen`) [R11].

```
request  { lengthScale, parts: [{entityId, geometry: step|stl|midsurface, faces?, defeature?}], targets: [{key, entityId, facesNear?, faceIndices?, edgesNear?, pointsNear?}], controls }   (one JSON on stdin)
STEP: OCCT reads the B-rep [defeature: BRepAlgoAPI_Defeaturing; conformal: general fuse BOPAlgo_Builder]; Netgen meshes it, one thread (VC-FEA-06)
STL:  Netgen STL meshing; facets classified into face regions by the 40° angle (facesNear resolves against them)
shell / plane stress: planar faces fragmented together (general fuse), Netgen surface mesh; shell_quad = quad-dominant, every element split into quads
size: maxh = 0.9 × globalSize (volume), 1.0 × (shells); refinements = per-face/edge maxh + local-size points (grading 0.3; a point seeds a ball of radius 1.5 × globalSize)
order 2: straight mid-edge nodes added by llull-mesh (C3D10, S6/S8, CPS6/CPS8; no curving)
face map (5.1) → node / face sets per target
response { ok, mesher: "netgen", mesherVersion: "6.2.2604", nodes, blocks, nodeSets, faceSets, targets, faceMap, defeatured }   (one JSON line on stdout)
```

The server runs it as a tracked child with a timeout; a missing binary or Netgen / OCCT libraries that do not load give `FEA_TOOL_MISSING`. The mesher version string goes into the summary.

### 5.5 Quality (FR-FEA-10, TR-FEA-31)

`@lib/meshQuality.ts` is a pure port of the Verdict definitions [R12]: tet aspect ratio `Lmax/(2√6·r_in)`, tet scaled
Jacobian `J√2/λmax`, quad aspect ratio `Lmax·ΣL/(4A)`, quad scaled Jacobian, skew, warpage, triangle minimum angle. For quadratic
elements it uses the corner nodes (`llull-mesh` places mid-edge nodes straight, so the corner Jacobian covers the element). Acceptable ranges come from Verdict:
tet AR [1, 3], tet SJ [0.5, 1], quad AR [1, 1.3], quad SJ [0.3, 1], skew [0, 0.5], warpage [0.3, 1], tri min angle
[30°, 60°]. Outside the range raises a warning, **except warpage**: Verdict quotes its acceptable range as [0.3, 1], but by its own definition (1 − min(n̂0·n̂2, n̂1·n̂3)³) a flat quad scores 0, so the quoted range would flag every planar quad. Warpage is reported in the histogram only, never as a warning, until open question 10 is settled. **Inverted** (SJ ≤ 0 or minDetJac ≤ 0) **blocks** export and solve.
Adequacy warnings: fewer than 2 elements through a thickness (solid) or span (the CalculiX simplebeam example is 10 % stiff with 1 element [R30]).

### 5.6 Deck writers (pure, `@cae/decks`)

**CalculiX INP** (keywords from the manual [R30]):

```
** llull <version> analysis <name> units N-mm-t-s  inputHash <h>  meshHash <m>
*NODE, NSET=NALL
*ELEMENT, TYPE=C3D10, ELSET=P_<entity>
*NSET, NSET=C_<constraint>      *ELSET / *SURFACE, NAME=S_<load>, TYPE=ELEMENT  (face ids S1..S4 per element face)
*MATERIAL, NAME=<material>  *ELASTIC  E, nu   *DENSITY rho
*SOLID SECTION, ELSET=P_<e>, MATERIAL=<m>   |   *SHELL SECTION, ELSET=..., MATERIAL=..., OFFSET=0  <t>
*BOUNDARY  C_<c>, 1, 3 (fixed) | per DOF value     (symmetry: normal DOF of a planar face)
*STEP  *STATIC | *FREQUENCY  <modes> | *BUCKLE  <modes>
*CLOAD (force total -> equal split on nodes for 'per_node'; 'total' -> consistent nodal loads from face integration)
*DLOAD  S_<load>, P<k>, <p>      (pressure, + = into the face: matches the llull convention)
*DLOAD  ELSET, GRAV, g, nx, ny, nz
*DISTRIBUTING COUPLING (moment/remote load; test deck distcoup.inp exists in the suite [R30])
*NODE FILE  U   *EL FILE  S, E   *NODE PRINT / *EL PRINT for probes    *END STEP
```

The test-suite name `test/distcoup.inp` was checked in the pinned tree. Each keyword's exact syntax is unit-tested
against a CalculiX run (VC-FEA-15/40), so the writer does not depend on prose descriptions.

**Nastran BDF** (V1). This is small-field fixed format: 8-character fields, 10 per line, continuation lines. Reals use
`%8.7g`-style formatting with Nastran-legal exponent forms, and every entry is round-trip checked with pyNastran [R14]:

```
SOL 101 | 103 | 105
CEND
TITLE = <analysis>   SUBCASE n / LABEL = <loadCase>  SPC = 1  LOAD = n   (103: METHOD = 10; 105: STATSUB + METHOD)
DISP(PLOT)=ALL  STRESS(PLOT)=ALL
BEGIN BULK
GRID    NID CP X1 X2 X3 CD PS SEID                      [R14]
CTETRA  EID PID G1..G4 (G5..G10)                         [R14]
CQUAD4  EID PID N1 N2 N3 N4 THETA/MCID ZOFFS ; TFLAG T1..T4   [R14][R14a]
PSOLID  PID MID CORDM IN STRESS ISOP FCTN               [R14]
PSHELL  PID MID1 T MID2 12I/T**3 MID3 TS/T NSM          [R14]
MAT1    MID E G NU RHO A TREF GE ; ST SC SS MCSID       [R14]
SPC1    SID C G1 G2 …  (C = DOF digits, e.g. 123456)     [R14]
FORCE   SID G CID F N1 N2 N3                             [R14]
PLOAD4  SID EID P1 … (solid faces: G1 G3/G4)             [R14]
GRAV    SID CID A N1 N2 N3 MB                            [R14]
EIGRL   SID V1 V2 ND …                                   [R14]
ENDDATA
```

`$ llull:` comment lines map Nastran ids back to llull names (materials, targets, load cases). There is no official QRG check yet
(open question 6). G (shear modulus) is written only when it is given explicitly, so Nastran derives it.

### 5.7 Result readers and derived fields

- **FRD** (`@cae/results/frdReader.ts`). The fixed-column ASCII format follows the reader in FreeCAD [R15]: `2C` node block,
  `3C` element block, `-4  DISP` / `STRESS` / `TOSTRAIN` blocks, `-1` record = node id in cols 4–13 then 12-character values.
  The stress order is Sxx, Syy, Szz, Sxy, Syz, Szx. `PMODE` and `1PSTEP` mark eigenmodes and steps. CalculiX writes nodal
  values that are extrapolated and averaged [R30]. Buckling factors come from the `.dat` file ("B U C K L I N G F A C T O R O U T P U T").
  Frequencies come from the `.dat` "E I G E N V A L U E O U T P U T" table (cycles/time column). Both layouts were checked in `beamb.dat.ref` / `beamf.dat.ref`.
- **OP2** (V1) uses pyNastran in the bundled Python (`op2 = OP2(); op2.read_op2(path)`), reduced to the same JSON artifact.
- **Shell expansion.** CalculiX expands S4/S8 shells into C3D8I/C3D20R volumes [R30]. FRD output for shells is therefore 3D
  (`*NODE FILE, OUTPUT=3D` as in `shell1.inp`) or 2D (`OUTPUT=2D`). The reader requests `OUTPUT=2D` for shells and maps the
  results back to midsurface nodes. Top and bottom fibre stresses come from `*EL FILE` section points (open question 7).
- **von Mises:** σvm = √(½[(σxx−σyy)² + (σyy−σzz)² + (σzz−σxx)²] + 3(τxy² + τyz² + τzx²)). Principal stresses come from the cubic
  invariants (closed-form trigonometric solution, tested against eigen decomposition).
- **Skin mesh** for display: the boundary faces of the volume elements (faces seen once). Quadratic faces are split into 4 linear
  triangles. Per-vertex scalars are mapped through a perceptually uniform colormap (`dataviz` palette rules). Deformation is
  `x + s·u`.

### 5.8 Margins (FR-FEA-18)

```
for each load case LC, each group g (part or target region):
  applied = max over nodes in g of σvm (or a component per criterion)          [element-nodal, averaged within the part only]
  if LC.category == 'limit':
      MS_ult   = Ftu / (applied × FoS_ult × Π extra) − 1        (NASA-STD-5001B form [R3]; FoS_ult default 1.5 per 25.303 [R1])
      MS_yield = Fty / (applied × FoS_yield × Π extra) − 1      (25.305(a): no detrimental permanent deformation at limit [R2])
  if LC.category == 'ultimate':  MS_ult = Ftu / (applied × Π extra) − 1   (25.303: no further factor on ultimate loads [R1])
row = { group, LC, criterion, applied, allowable, basis, factors, MS, status: MS ≥ 0 ? 'PASS' : 'FAIL', at: Vec3 }
```

Averaging is never done across material or part boundaries. Nodes within `singularityRadius` of a point-load node or a re-entrant
sharp edge are reported separately as `singular: true` and do not set the MS by default (open question 8).
Expected values: `fea_analytic_expected.json` VC-FEA-20.

Status: `FAIL` if MS < 0; `MARGINAL` if 0 ≤ MS < `marginalBand` (only when the caller set one; there is no default band, AF-31);
otherwise `PASS`. `FAIL` and `MARGINAL` rows get `disposition: "pending_human"` until `dispose_margin` (human gate, AF-34).

`compute_margins` `data` shape (AF-10, AF-31…35):

```json
{
  "analysisId": "an-5.1",
  "unitSystem": "N-mm-t-s",
  "resultsHash": "…",
  "minMs": -0.0666667,
  "factors": {
    "ultimate": { "value": 1.5, "source": "14 CFR 25.303", "defaulted": true },
    "yield": {
      "value": 1.0,
      "source": "derived from 14 CFR 25.305(a) (limit load, no detrimental permanent deformation)",
      "defaulted": true
    },
    "extra": []
  },
  "rows": [
    {
      "rowId": "r4",
      "part": "box-3.1",
      "region": "part",
      "loadCase": "LC1",
      "category": "limit",
      "criterion": "von_mises",
      "appliedMPa": 200,
      "allowableMPa": 280,
      "allowable": { "property": "Ftu", "basis": "B", "provenance": "MAT:<id> Table …" },
      "ms": -0.0666667,
      "status": "FAIL",
      "code": "FEA_MS_NEGATIVE",
      "atMm": [0, 10, 0],
      "singular": false,
      "provenance": { "formula": "MS = allowable / (applied × FoS × Π extra) − 1", "standard": ["NASA-STD-5001B", "14 CFR 25.303"] },
      "unverified": false,
      "unverifiedReasons": [],
      "reviewRequired": true,
      "reviewReason": "margin of safety supports a structural substantiation decision",
      "disposition": "pending_human"
    }
  ],
  "reviewRequired": true,
  "summary": "4 rows, min MS −0.067 (FAIL, LC1). Computed by llull, not approved — needs a qualified engineer."
}
```

Field names carry units for the analysis unit system (`…MPa`, `…Mm` for N-mm-t-s; `…Psi`, `…In` for lbf-in). Expected values of
this shape: `fea_analytic_expected.json` VC-FEA-60…64.

### 5.9 Solve (FR-FEA-16)

`server/src/feaSolve.ts` writes `job.inp` into a temp dir and spawns `ccx -i job` (`LLULL_CCX`, default: the bundled path on desktop),
with `OMP_NUM_THREADS`/`CCX_NPROC_*` as the user chose (the CalculiX manual covers parallel runs [R30]). It tracks the process with `trackChild`,
applies the timeout (default 600 s) and supports cancel through the REST/CLI ticket. Exit code ≠ 0, or `*ERROR` in stdout, means failure with the
last 64 KB of log. On success it parses `job.frd` and `job.dat`, then stores the artifact and dispatches `record_fea_results`.

### 5.10 Numerical tolerances

| Item                           | Value                                         |
| ------------------------------ | --------------------------------------------- |
| Face-map area / centroid match | 1e-6 relative to the area / model diagonal    |
| Unit conversion round-trip     | 1e-12 relative                                |
| FRD parse                      | exact string-to-float (IEEE double)           |
| Midsurface sewing tolerance    | 0.5 × min thickness                           |
| Benchmarks                     | see validation README (1–8 %, each justified) |

## 6. Interop & persistence

| Format                            | Direction | Implementation                                                                                                                                        | Licence of the dependency          |
| --------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| STEP AP214 (geometry → mesher)    | out       | existing `exportStep` (KI5)                                                                                                                           | —                                  |
| Netgen mesh (inside `llull-mesh`) | internal  | Netgen 6.2.2604 nglib + ngcore, shared libraries linked dynamically [R11]                                                                             | LGPL-2.1                           |
| CalculiX/Abaqus INP               | out       | `@cae/decks/inpWriter.ts` (pure TS)                                                                                                                   | —                                  |
| Nastran BDF                       | out       | `@cae/decks/bdfWriter.ts` (pure TS), checked with pyNastran [R14]                                                                                     | pyNastran BSD-3 (test/import only) |
| CalculiX FRD + DAT                | in        | `@cae/results/frdReader.ts`, `datReader.ts` (pure TS)                                                                                                 | —                                  |
| Nastran OP2                       | in        | pyNastran in the bridge [R14]                                                                                                                         | BSD-3                              |
| VTU                               | out       | meshio in the bridge [R13], or a TS writer                                                                                                            | MIT                                |
| Document                          | persist   | `analysis` slice in `.llull` JSON. The artifacts sit in the cache (TR-FEA-05) and can be bundled into a `.llullz` package on "Save with results" (V1) | —                                  |

**Document validation** (plugin `validate`): ids unique, targets reference existing entities, every number finite, factors ≥ 1,
summaries well formed. Recipes inside `midsurface`/`defeature` nodes are checked like other recipes (KI5).

## 7. UI / CLI / MCP surfaces

- **UI** (review and approval surface only; `src/ui/panels/analysis/*`, a viewport branch `src/ui/viewport/3d/AnalysisOverlay.tsx`). Panels: Analysis tree (cases,
  parts, constraints, loads, mesh, results), Target picker (records click points as `*Near`), Mesh quality histogram, Result legend,
  Margins table, **disposition dialog** (human gate: the reviewer's signature, gap 09). The overlay draws the midsurface (translucent), constraint and load glyphs, the skin mesh with scalars, and probes.
  The 2D view shows plane-stress parts. UI work goes through the `viewport-feature` skill and is verified with Playwright (VC-FEA-17).
- **CLI** (primary operator surface, AF-01). **No `fea` subcommand group**: registry commands run as `llull <command> …` and the ✱
  transports run like the existing exchange tools (`llull fea_mesh analysisId=… --progress --timeout 300`, `llull fea_import_results
file=run.frd …`, `llull fea_export … --save out/x.bdf`), in-process for `--doc` and over REST (`POST /fea/<op>`) for
  `--app`/`--server`, mirroring `cli/exchange.ts`. Long transports stream progress and respect `--timeout` (AF-40). `llull guide` gains an
  FEA section: analysis unit systems, FoS defaults and their sources, the minimal static plan, the end-of-job `check_analysis` (AF-03).
- **render_view.** Proposed optional params `analysisId`, `field`, `loadCase`, `mode` so `llull render_view … --save vm.png` draws the
  skin mesh with scalars for multimodal agents (AF-22); the host supplies the field from the artifact store, nothing is stored. Built
  today as `render_fea_results` (SVG with a TS z-buffer raster); large headless renders may use the native GPU raster (§2.1, TR-FEA-92).
- **MCP.** The `analysis` toolset holds the registry commands plus the ✱ transports. Hosts without llull-mesh/ccx return a
  how-to-enable message, as `import_step` does when Python is off. There is a prompt `fea_quick_check` (set up, mesh, solve, margins).
- **REST.** `POST /fea/mesh|solve|import|export` live in `server/src/feaRoutes.ts` and reuse the token and security model (KI6).

### 7.1 Stable error and check codes (AF-11)

Exit code 1 on every refusal; `data.code`, `data.ids` (or `data.path` for plan validation) and `data.remediation` are always set.
Check items from `check_analysis` use the same codes with a severity.

| Code                           | Severity                   | When                                                                                                                                                                                                                       | Offending ids / path                       | Remediation                                                                                                              |
| ------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `FEA_TARGET_UNRESOLVED`        | error                      | a `facesNear`/`edgesNear`/`pointsNear` point matches no face/edge/vertex (also after a parametric edit)                                                                                                                    | constraint/load id, point                  | move the point onto the intended face, then re-run                                                                       |
| `FEA_TARGET_AMBIGUOUS`         | error                      | two candidates within 1e-6 × model size                                                                                                                                                                                    | constraint/load id, candidate face indices | pick a point farther from the shared edge                                                                                |
| `FEA_BEAM_NOT_PRISM`           | error                      | `set_part_idealization beam` on anything but a box or a cylinder (or one with a zero size)                                                                                                                                 | entity id                                  | keep it solid, or model the member as a box / cylinder                                                                   |
| `FEA_BEAM_AXIS_AMBIGUOUS`      | error                      | a box with two equal longest sides and no `beamAxis`                                                                                                                                                                       | entity id                                  | pass `beamAxis`                                                                                                          |
| `FEA_BEAM_AXIS_INVALID`        | error                      | `beamAxis` is zero or runs along no side of the box (axis of the cylinder) within 1 degree; at mesh time the stored axis no longer fits the part                                                                           | entity id                                  | fix `beamAxis`; set the idealization again after moving / rotating the part                                              |
| `FEA_BEAM_ORIENTATION_INVALID` | error                      | `beamOrientation` is zero, parallel to the axis, or (section read from a box) not along a cross side                                                                                                                       | entity id                                  | pick a cross-side direction, or give `beamSection`                                                                       |
| `FEA_BEAM_SECTION_INVALID`     | error                      | explicit `beamSection` with a missing / non-positive dimension, a dimension of another kind, or a pipe wall >= its radius                                                                                                  | entity id                                  | give the dimensions of the kind only                                                                                     |
| `FEA_BEAM_NOT_SLENDER`         | error                      | length under 2 section depths (also when a stored axis now runs along a short side)                                                                                                                                        | entity id                                  | keep the part solid                                                                                                      |
| `FEA_BEAM_STRUCTURE_FLOATING`  | error                      | mesh time (static, buckling): a group of beam parts joined to each other has no constrained node while another group has (FEA-BL frames; removed: `FEA_BEAM_MULTIPLE_UNSUPPORTED`, several beam parts are built)           | the part ids                               | add a support on it, or move its ends onto the supported frame (within the joint tolerance)                              |
| `FEA_BEAM_MIXED_UNSUPPORTED`   | error                      | beams and other idealizations in one analysis                                                                                                                                                                              | entity id                                  | analyse the beams in their own analysis                                                                                  |
| `FEA_BEAM_RESULTS_UNMAPPED`    | error                      | a beam node has no expanded section nodes in the `.frd`                                                                                                                                                                    | node ids                                   | re-run `fea_mesh` and `fea_solve`                                                                                        |
| `FEA_BEAM_FORCES_UNAVAILABLE`  | error                      | `fea_beam_forces` on a case without printed integration-point stresses (modal / buckling, or solved before they were printed), on no beam part, or only pipe parts (CalculiX 2.21 writes no section stress field for B32R) | part ids                                   | re-run `fea_solve` (static, rect / circ beams); read displacement and stress with `analysis_report` / `fea_result_field` |
| `FEA_MATERIAL_MISSING`         | error                      | an analysed part has no material                                                                                                                                                                                           | entity id                                  | `assign_material` with a gap 08 record                                                                                   |
| `FEA_MATERIAL_NO_ELASTIC`      | error                      | the record has no E or ν                                                                                                                                                                                                   | material name, record id                   | `set_material_property property=E …` / `nu`                                                                              |
| `FEA_MATERIAL_NO_ALLOWABLE`    | error                      | margins need Ftu/Fty and none is given                                                                                                                                                                                     | material name                              | `set_material_property property=Ftu …` or pass `allowable={value,unit}`                                                  |
| `FEA_MATERIAL_UNVERIFIED`      | warning (not suppressible) | a used property is gap 08 `unverified`                                                                                                                                                                                     | material, property ids                     | replace with a verified, sourced value (gap 08)                                                                          |
| `FEA_PROPERTY_INVALID`         | error                      | E ≤ 0, G ≤ 0, ν ∉ (−1, 0.5)                                                                                                                                                                                                | material, property                         | correct the value                                                                                                        |
| `FEA_UNITS_MISMATCH`           | error                      | explicit `unitSystem` disagrees with the document unit, or a `{value, unit}` has the wrong dimension                                                                                                                       | param path                                 | drop `unitSystem` or fix the unit                                                                                        |
| `FEA_UNDERCONSTRAINED`         | warning                    | < 6 independent restrained DOFs per connected part                                                                                                                                                                         | part id                                    | add constraints                                                                                                          |
| `FEA_POINT_LOAD_SINGULAR`      | warning                    | force on a single node / re-entrant sharp edge                                                                                                                                                                             | load id                                    | distribute over a face; singular zone excluded from MS                                                                   |
| `FEA_REMOTE_LOAD_FIXED_ARM`    | warning                    | remote force (referencePoint) in a buckling case or an NLGEOM nonlinear_static case: fixed nodal forces, the lever arm does not rotate and the offset adds no load stiffness                                               | load id                                    | model the fitting when that matters                                                                                      |
| `FEA_KERNEL_OCC_REQUIRED`      | error                      | midsurface, defeature or face targeting on Manifold                                                                                                                                                                        | command                                    | `--kernel occt` (desktop default)                                                                                        |
| `FEA_MIDSURFACE_COVERAGE`      | error                      | shell export with coverage < 0.98                                                                                                                                                                                          | entity id, unpaired face indices           | fix geometry or use solid idealization                                                                                   |
| `FEA_TOOL_MISSING`             | error                      | `llull-mesh` missing or its Netgen / OCCT libraries do not load, or ccx not found                                                                                                                                          | tool name                                  | install hint (desktop bundle / `LLULL_MESH_BIN` / `LLULL_CCX`) (AF-41)                                                   |
| `FEA_FACE_MAP_AMBIGUOUS`       | error                      | llull face → mesher face not unique                                                                                                                                                                                        | face indices                               | heal geometry and re-mesh                                                                                                |
| `FEA_MESH_INVERTED`            | error                      | any element with scaled Jacobian ≤ 0                                                                                                                                                                                       | element ids                                | refine, or change `order`/`optimize`                                                                                     |
| `FEA_MESH_INADEQUATE`          | error                      | 5th percentile of the element layers (hit distance over the local element size) of rays through a wall below the budget (C3D4 4, C3D10 2; 10-result-integrity TR-INT-07, pending VNV-M3)                                   | part id                                    | reduce `globalSize` or add a refinement                                                                                  |
| `FEA_MESH_MARGINAL`            | warning                    | 5th percentile meets the budget, the thinnest sampled spot is under 75 % of it                                                                                                                                             | part id                                    | refine the thin wall                                                                                                     |
| `FEA_MESH_STALE`               | error                      | mesh `inputHash` ≠ current                                                                                                                                                                                                 | analysis id                                | `fea_mesh`                                                                                                               |
| `FEA_RESULTS_MISSING`          | error                      | no results, or artifact absent on this machine                                                                                                                                                                             | analysis id                                | `fea_solve`                                                                                                              |
| `FEA_RESULTS_STALE`            | error                      | results `inputHash` ≠ current                                                                                                                                                                                              | analysis id, changed inputs                | `fea_mesh` then `fea_solve`                                                                                              |
| `FEA_ARTIFACT_NOT_FOUND`       | error                      | `record_*` hash not in the store                                                                                                                                                                                           | hash                                       | run the transport; never hand-write summaries                                                                            |
| `FEA_SUMMARY_MISMATCH`         | error                      | `record_*` summary ≠ recomputed                                                                                                                                                                                            | hash, differing fields                     | same                                                                                                                     |
| `FEA_FOREIGN_RESULTS`          | warning                    | imported results do not match the mesh                                                                                                                                                                                     | analysis id                                | review-only; not used for margins                                                                                        |
| `FEA_SOLVER_FAILED`            | error                      | ccx exit ≠ 0 or `*ERROR`                                                                                                                                                                                                   | `data.logTail`                             | read the log tail; usually constraints or material                                                                       |
| `FEA_SOLVER_TIMEOUT`           | error                      | `--timeout` / `timeoutS` reached                                                                                                                                                                                           | analysis id                                | coarser mesh or longer timeout                                                                                           |
| `FEA_FACTOR_INVALID`           | error                      | a factor < 1, or an extra factor without justification                                                                                                                                                                     | param path                                 | correct the factor                                                                                                       |
| `FEA_MS_NEGATIVE`              | fail                       | a margin row with MS < 0                                                                                                                                                                                                   | row id, part, load case                    | redesign; only a qualified reviewer can disposition it                                                                   |
| `FEA_MS_MARGINAL`              | warning                    | 0 ≤ MS < `marginalBand`                                                                                                                                                                                                    | row id                                     | same                                                                                                                     |
| `FEA_MARGINAL_BAND_UNSET`      | warning                    | `marginalBand` not given                                                                                                                                                                                                   | analysis id                                | ask the owner / company rule for a band                                                                                  |
| `FEA_DISPOSITION_PENDING`      | warning                    | FAIL/MARGINAL row without a human disposition                                                                                                                                                                              | row ids                                    | qualified reviewer: `dispose_margin` in the desktop app                                                                  |
| `FEA_HUMAN_GATE`               | error                      | `dispose_margin` by an agent or without a valid human signature                                                                                                                                                            | row id                                     | hand over to the qualified reviewer                                                                                      |

### 7.2 Agent-first compliance (`../AGENT_FIRST.md`)

| AF           | Where satisfied                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| AF-01        | set-up and query capabilities are registry commands (§4); transports run like exchange tools, no CLI subcommand group (§7) |
| AF-02, AF-03 | command descriptions state units and the next command; `llull guide` FEA section (§7)                                      |
| AF-04        | FR-FEA-37; analysis unit system fixed at `create_analysis` (TR-FEA-07); `{value, unit}` for explicit allowables            |
| AF-05        | all set-up in one plan (`validation/plans/*`), `llull run --validate`                                                      |
| AF-10        | `analysis_report`, `compute_margins` (§5.8 shape), `check_analysis`: unit-suffixed fields                                  |
| AF-11        | §7.1 codes (FR-FEA-36; VC-FEA-65)                                                                                          |
| AF-12        | decks and meshes only via `fea_export --save` / the artifact store                                                         |
| AF-13        | TR-FEA-30/40 determinism (VC-FEA-06, 51)                                                                                   |
| AF-20        | `check_analysis` (FR-FEA-35)                                                                                               |
| AF-21        | FR-FEA-17 numbers first; overlays FR-FEA-17b SHOULD                                                                        |
| AF-22        | `render_view` with `analysisId` / `field` (§7)                                                                             |
| AF-23        | validation README "CLI harness"                                                                                            |
| AF-30        | Verdict ranges, FoS rule, adequacy rule held as data with sources (§5.5, §5.8)                                             |
| AF-31        | FR-FEA-31; named factors in §5.8 (VC-FEA-60)                                                                               |
| AF-32        | FR-FEA-34 (VC-FEA-64)                                                                                                      |
| AF-33        | FR-FEA-32 (VC-FEA-61)                                                                                                      |
| AF-34        | FR-FEA-33, `dispose_margin`, TR-FEA-91 (VC-FEA-62, 63)                                                                     |
| AF-35        | `provenance` in every margin row (§5.8); method and inputs in `hand_check`                                                 |
| AF-36        | `compute_margins.summary`: done, passed, needs a human                                                                     |
| AF-40        | `fea_mesh` / `fea_solve` progress, `--timeout`, content-hash cache (TR-FEA-05)                                             |
| AF-41        | bundled ccx / llull-mesh (Netgen); `FEA_TOOL_MISSING`                                                                      |
| AF-42        | `--dry-run` on every set-up command (pure)                                                                                 |

## 8. Performance & robustness budgets

| Budget                                                   | Target                                                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mesh of a 20k-node tet10 bracket                         | ≤ 15 s (Netgen, 1 thread)                                                                                                                        |
| Solve (CalculiX, static, 50k nodes, SPOOLES/PARDISO)     | ≤ 30 s. TBD: measure (VC-FEA-53)                                                                                                                 |
| FRD parse                                                | ≥ 50 MB/s in TS, streaming line reader, no full-file string when > 64 MB                                                                         |
| Skin colour update when the field changes                | ≤ 50 ms for 200k skin triangles (pre-computed per field, GPU attribute swap; viewport WebGL, unchanged by RS1)                                   |
| Headless field-plot raster (`render_fea_results --save`) | TS raster below the crossover; native `llull-compute raster` above it (§2.1). Crossover and native time: TBD — measure on the reference machine  |
| Artifact size                                            | gzip JSON. Cap 512 MB per artifact, refuse above with advice to coarsen                                                                          |
| Process safety                                           | Every child is tracked and killed on shutdown. Timeouts on mesh (120 s default, configurable) and solve (600 s). No shell interpolation of paths |
| Determinism                                              | One Netgen thread for meshing. The hash covers canonical sorted sets                                                                             |

## 9. Test strategy (VC mapping)

| Layer                                                                                                                                        | Tests                                                                                                                                                                                                              | VC                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| Unit (`tests/unit/cae/*`)                                                                                                                    | every command happy, failure and `is pure`. Units, von Mises, principal stresses, MS, Verdict port, FRD/DAT readers on pinned fixtures (download by hash), INP/BDF writers on a tiny hand-built mesh (golden text) | 01, 02, 07, 08, 09, 16, 20, 21, 22 |
| Contract                                                                                                                                     | `toToolSchemas()` snapshot gains the `analysis` toolset. Plugin `validate`/`restore`. Toolset membership invariant                                                                                                 | 01                                 |
| Golden (`tests/golden/plans.ts`)                                                                                                             | the five draft plans in `validation/plans/` once their commands exist. Id-normalised snapshots plus replay equality                                                                                                | 01, 05, 50                         |
| Kernel (OCC, `server/tests`)                                                                                                                 | midsurface fast path and face-pairing, defeature, face centroids, face map against the Netgen mesh                                                                                                                 | 03, 04                             |
| Integration (`server/tests`, needs llull-mesh + ccx (BDF / VTU: Python); skipped otherwise with a reason)                                    | mesh determinism, solve loop, analytic benchmarks, CalculiX reference decks, BDF with pyNastran, VTU with meshio                                                                                                   | 06, 10–15, 19, 40–44, 51           |
| Quality gate (`npm run quality:fea`)                                                                                                         | NAFEMS LE1/LE10, analytic table, report markdown                                                                                                                                                                   | 30, 31                             |
| E2E (Playwright)                                                                                                                             | result overlay screenshot, margins table                                                                                                                                                                           | 17                                 |
| Desktop (`npm --prefix desktop test`)                                                                                                        | bundled `ccx --version`, `llull-mesh --version` (Netgen, OCCT), licence files                                                                                                                                      | 52                                 |
| Agent-first (`tests/unit/cae/agentFirst.test.ts` + CLI harness)                                                                              | named factors, `reviewRequired`, human gate, unverified propagation, error codes, driven by `fea_analytic_expected.json`                                                                                           | 28, 60–65                          |
| Native (`npm run native:check` + `server/tests`, skipped with a logged reason without the binary or a GPU adapter; the CPU twin always runs) | `llull-raster` on the VC-FEA-17 plot and a large plot: native PNG vs TS PNG                                                                                                                                        | 29                                 |
| Production gate                                                                                                                              | LE10 timing scenario; the agent driver runs the whole CLI scenario unattended except the human gate (AF-23)                                                                                                        | 53                                 |

Coverage 90/85/90/90 extends to `packages/domain-cae/src/**` (CLAUDE.md non-negotiable 3).

## 10. Delivery plan

| M             | Content                                                                                                                                                                                                                                                           | Depends on                                          | Effort                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| M1            | Data model (`CadDocument.analysis`, `FeaMaterialView` over gap 08 records), plugin skeleton, commands create/idealize(solid, plane_stress)/constraint/load/mesh controls/factors, `facesNear`, face centroid/normal in OCC topology, staleness hashes, unit tests | 01 KRN (exact faces on desktop)                     | 3 w                                         |
| M2            | Bridge op `mesh`, face map, artifact store, `record_fe_mesh`, Verdict port + quality gate, CLI `fea mesh/quality`, desktop wheel staging                                                                                                                          | M1                                                  | 3 w                                         |
| M3            | INP writer, bundled `ccx` (`desktop/scripts/prepare-ccx.mjs`), `fea_solve`, FRD/DAT readers, `record_fea_results`, result overlay, probes, margins, analytic checks, VC-10…14, 20–22, 30, 31, 40–44                                                               | M2                                                  | 4 w                                         |
| M4            | MCP toolset and prompt, REST routes, golden plans, quality:fea, production-gate scenario, licence packaging                                                                                                                                                       | M3                                                  | 2 w                                         |
| M5 (V1)       | BDF writer + pyNastran check, OP2 import, VTU export, RBE3/distributing coupling, Netgen option                                                                                                                                                                   | M4                                                  | 3 w                                         |
| M6 (V1)       | Shell idealization: midsurface (fast path, then face-pairing), defeaturing, shell decks (S8/CQUAD8), shell result mapping                                                                                                                                         | M4, 07 FTR (sheet metal recipes help the fast path) | 4 w                                         |
| M7 (V1, RS-5) | `llull-compute raster` field-plot job (crate `llull-raster`, shared with plant 09 VIS), CLI selection + provenance, VC-FEA-29                                                                                                                                     | M3; RS-0 (`solver/` workspace); RS-5 renderer       | 1 w (the renderer itself is costed in RS-5) |
| V2            | beams (B31 / B32 built, §13.x Beam parts; CBAR not), composites (06 CMP → PCOMP / `*SHELL SECTION, COMPOSITE`), tied contact, user Nastran/MYSTRAN runner                                                                                                         | 06 CMP, 08 MAT                                      | —                                           |

**Status (2026-10-17):** the static-solid part of M1–M3 is built (§13) as the minimal slice for PHY-03 / PHY-04: data model, plugin `cae`, mesh op, artifact store, INP writer, ccx solve, FRD/DAT readers, record commands, margins. The remaining items (face map, M4 prompt + golden plans, M5, M6) form **FEA-REST** (part 1, 2026-10-19: modal / buckling hardening, `dispose_margin`, `hand_check`, moment loads, consistent forces and a Verdict subset (the metrics listed in §13), see §13), in step **AERO-5** of the aerospace story (`../README.md`). The face map needs the 01 `FaceQueryPort` (AERO-2). The `FeaMaterialView` over 08 records needs 08 M2 (AERO-3); until then the decks read PHY-01 / PHY-02 models on `Material`.

Cross-gap: **08 MAT** owns the material record (E, ν, G, density, allowables with basis and provenance); FEA M1 depends on 08 M1–M2. **01 KRN** supplies stable
exact faces and STEP. **06 CMP** supplies laminates. **09 PLM** stamps results with the revision.

## 11. Open questions / decisions needed

1. **GPL in the desktop installer** (CalculiX GPL-2.0 [R30]). Do we ship it bundled as a separate program with source archives, or download it
   on first use? This needs a legal decision. The mesher is not GPL: Netgen (LGPL-2.1, linked dynamically) [R11], NG1.
2. **CalculiX binaries per OS.** Do we build from source in CI (SPOOLES/ARPACK, optional PARDISO), or use third-party builds? Provenance
   and reproducibility for tool qualification have to be settled either way.
3. **Mesh in the document versus the cache.** TR-FEA-05 proposes the cache, with a `.llullz` bundle for sharing. Live sync (L6) does not carry artifacts, so
   collaborators re-mesh. Is that acceptable?
4. **`BRepAlgoAPI_Defeaturing` availability**: on desktop, settled by RS1 (01 KRN M2: native OCCT 7.9 in `llull-kernel`, full toolkit
   set). In the browser-only path (opencascade.js 1.1.1) it may be missing; `llull-mesh` applies it with its own native OCCT (NG1).
5. Should **web/cloud** offer meshing at all (server-side `llull-mesh`), or is FEA desktop-only? The proposal: MCP transports are available only where configured.
6. **Nastran conformance**: get access to an official MSC or Simcenter QRG, or a MYSTRAN install (licence not verified), to check BDF beyond pyNastran.
7. **Shell stress output**: decide how top and bottom fibre stresses are extracted from CalculiX shell expansion for MS.
8. **Singularity policy** for MS: what the default exclusion radius is, and whether it is user-overridable with a mandatory note.
9. **Search-verified sources** (eCFR, NASA-STD-5001B, the NAFEMS vendor manuals) must be re-checked by a human with direct page access
   before the MS report wording is frozen (sources.md marks each one).
10. **Verdict warpage range**: the manual's acceptable range [0.3, 1] contradicts the metric (flat quad = 0). Decide a llull threshold
    (with a cited source) or keep warpage informational only (current proposal, §5.5).

## 12. References

- [R1] 14 CFR §25.303 — eCFR — https://www.ecfr.gov/current/title-14/chapter-I/subchapter-C/part-25/subpart-C/subject-group-ECFR6dd5e5c4b86d1bc/section-25.303 (accessed 2026-10, search)
- [R2] 14 CFR §25.301, §25.305 — GPO — https://www.govinfo.gov/content/pkg/CFR-2010-title14-vol1/pdf/CFR-2010-title14-vol1-sec25-305.pdf (accessed 2026-10, search)
- [R3] NASA-STD-5001B (w/ Change 3) — NASA — https://standards.nasa.gov/sites/default/files/standards/NASA/B-w/CHANGE-3/3/2022-10-24-NASA-STD-5001B-w-Change-3-Approved.pdf (accessed 2026-10, search)
- [R11] Netgen (6.2.2604: nglib + ngcore, LGPL-2.1; the mesher since NG1) — https://github.com/NGSolve/netgen (accessed 2026-10)
- [R12] Verdict Library Reference Manual SAND2007-2853 — Sandia — https://github.com/sandialabs/verdict (accessed 2026-10)
- [R13] meshio — https://github.com/nschloe/meshio (accessed 2026-10)
- [R14] pyNastran (card docstrings) — https://github.com/SteveDoyle2/pyNastran (accessed 2026-10); [R14a] Altair CQUAD4 — https://help.altair.com/hwsolvers/os/topics/solvers/os/cquad4_bulk_r.htm (search)
- [R15] FreeCAD FEM (`importCcxFrdResults.py`, CalculiX tools) — https://github.com/FreeCAD/FreeCAD/tree/4a1904f8db57d4a31e44cdb1dd984d4c98447c10/src/Mod/Fem (accessed 2026-10)
- [R30] CalculiX source / manual / tests — https://github.com/Dhondtguido/CalculiX/tree/fd588701edd6a92fde06e99b1bdf01f3b0f80f2c (accessed 2026-10)
- [R43] FeenoX NAFEMS examples — https://github.com/seamplex/feenox/tree/3759eb2426a9e9a77ab8a9ce97db93071a389776/examples (accessed 2026-10)
- Other references (R4–R6, R20–R22, R31, R40–R45): see [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) §11 and [`validation/sources.md`](validation/sources.md).
- [RS1] Native compute programme — [../../decisions/RS1-native-compute.md](../../decisions/RS1-native-compute.md) (owner decision 2026-10-18)
- L1 llull: `.claude/rules/architecture.md`, `docs/decisions/KI5-shape-kernel-boundary.md`, `docs/decisions/KI6-desktop-app-cli-first.md`, `packages/core/src/geometry/kernel.ts`, `server/src/pythonExchange.ts`.

## 13. Implementation status (2026-10-19)

> **Mesher (NG1, 2026-10-22):** `llull-mesh` now meshes with Netgen 6.2.2604 (§5.4, [NG1](../../decisions/NG1-netgen-mesher.md)). The dated
> entries below record the previous mesher (the Python bridge, then a C API in `llull-mesh`); their measurements are of its meshes.

**Built: a minimal slice**, driven by physics packs PHY-03 / PHY-04 (owner decision; design `docs/physics/FE_PIPELINE_DESIGN.md`).

| Item                                                                                                                                                                                                                                                                                                                                                   | Where                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Analysis types, artifacts, ports (`feaArtifacts`, `humanSignature` on `ExecutionContext`)                                                                                                                                                                                                                                                              | `packages/core/src/model/analysis.ts`, `commands/types.ts`                   |
| Plugin `cae` (toolset `analysis`): `create_analysis` (static, heat\_\*, thermo_static), `delete_analysis`, `describe_analysis`, `set_part_idealization` (solid), constraints, loads (force, pressure, gravity), `set_mesh_controls` (tet 1/2), probes, `record_fe_mesh` / `record_fea_results` (§4.1 trust model), `analysis_report`, `check_analysis` | `packages/domain-cae/src/commands/`                                          |
| INP writer §5.6 (model block, mechanical cards, `*STATIC` per load case), FRD / DAT readers §5.7, summaries, staleness TR-FEA-06                                                                                                                                                                                                                       | `packages/domain-cae/src/{decks,results,hash}/`                              |
| Transports `fea_mesh` (`llull-mesh` sidecar: Netgen 6.2.2604), `fea_solve` (ccx), `fea_export`; content-addressed `FeArtifactStore`                                                                                                                                                                                                                    | `server/src/fea/`, `solver/bins/llull-mesh/`, `packages/mcp/src/feaTools.ts` |

Verified end to end with the previous mesher + ccx 2.21 (axial bar σ = F/A within 1 %, pressure sign, load-case reset) and by the PHY-03 / PHY-04
benchmarks.

**Bonded multi-part meshes (V1, built 2026-10-17):** `set_mesh_controls { bonding: 'separate' | 'conformal' }` (default `separate`, stored as absent so existing mesh hashes are unchanged; `conformal` is part of the mesh input hash). `separate` meshes every analysed part on its own (no shared nodes; contact needs this). `conformal` fragments all parts into ONE shape with OCCT's general fuse (`BOPAlgo_Builder`) and meshes it once, so touching parts share their interface nodes and faces; ids stay global and contiguous, element blocks (and so ELSETs / materials) stay per entity, and a target still resolves against the faces of its own part. It needs exact STEP geometry (OCC kernel): any STL part is refused with `FEA_BONDING_UNSUPPORTED`; parts that overlap in volume (a fragment owned by two parts) are refused with `FEA_BONDING_OVERLAP` (subtract one from the other so that they only touch). Used by PHY-04 NAFEMS T1 (`docs/physics/04-thermo-mechanical/TECHNICAL_SPEC.md` §14). Tests: `tests/unit/cae/{setup,hash}.test.ts`, `server/tests/feaMeshBridge.test.ts` (shared interface nodes, refusals).

**Deviations:** targets are resolved by the mesher (closest mesh surface / node to the given points), not by the TR-FEA-32 face map,
because the 01 face-query port (`faceDetails`) does not exist; without STEP (Manifold) the mesher rebuilds the geometry from the
tessellation (`classifySurfaces` 40°), so faces are crease regions; `edgesNear` works with STEP only; `intersectPlane` resolves on an exact STEP part meshed on its own (§5.1).
Forces on edges / points are split equally over the target nodes (faces: area-consistent since 2026-10-19, see below). Probes use the nearest node
(temperature: element interpolation). Case lengths are in document units, loads in the case unit system. The FE tools run synchronously in the
server process (no ticket cancel yet).

**`.llullz` result bundling (built, `server/src/fea/resultsBundle.ts`, tests `server/tests/resultsBundle.test.ts`).** `llull pack OUT.llullz [--doc FILE]
[--fea-store DIR] [--max-bytes N] [--max-entries N]` ("Save with results") writes a STORED zip with fixed order and timestamps, so the same document and cache give the
same bytes: `llullz.json` (canonical manifest: format `llullz`, version 1, document sha256 / size, per artifact hash / kind / entry size / entry sha256, and the `missing`
hashes), `document.llull` (the saved file byte for byte) and `artifacts/<hash>.json.gz` (gzip of the canonical artifact text; the name is the content hash). The artifacts
are the cache entries the document names under `meshHash`, `resultsHash`, `fieldHash`, `artifactHash` (incl. `fieldRefs[]`), re-hashed on the way in; one the cache lacks is
reported in `missing` (the save still succeeds, the results read as missing there too). `llull unpack X.llullz [--to FILE] [--force] [--fea-store DIR]` verifies the
whole archive before writing anything (structural zip check, closed entry set, manifest, entry sha256, canonical text hash == name), puts the artifacts into the cache
(`$LLULL_FEA_CACHE`, unknown kinds and artifacts the document does not reference refused) and writes the `.llull` as saved (atomically, `--force` keeps a `.bak`). Refusals: `LLZ_CHECKSUM` (names the tampered artifact), `LLZ_INVALID`, `LLZ_TOO_LARGE` (default 1 GiB),
`LLZ_TOO_MANY_ENTRIES` (default 4096), `LLZ_EXPANSION` (more than 100x or past the byte cap once inflated), `LLZ_EXISTS`, `LLZ_DOCUMENT_UNREADABLE`. A `.llullz` target
(or `--with-results`) selects it; `.zip` stays the point-cloud pack. Not built: the desktop File menu entry (the desktop session binds one document path and lock; the
CLI is the route), CFD artifacts held in `cfd/fileStore` (separate store). Input-hash-keyed results (`<key>.ref` aliases: the mapped temperature field, the fatigue field) are not bundled and a manifest carrying `aliases` is refused (a planted alias would poison the cache); the receiving machine recomputes them (`fatigue_field`, temperature mapping). Artifacts are validated at kind level only (no per-kind shape validators): the sender's document is the trust boundary. A disk or permission error while restoring is `LLZ_WRITE_FAILED` (restored artifacts may remain: content-addressed, harmless). The archive is the same bytes per Node/zlib build (the gzip header OS byte is fixed, the deflate stream is the zlib build's); hashes are found by key name over the whole document, a lookalike key only lands in `missing`. Open holds the archive and its entries in memory (about twice the file, cap 1 GiB) plus one inflated artifact; inflating stops at the byte / 100x ratio cap.

**Not built (05 backlog):** (beams: see §13.x Beam parts) `*DISTRIBUTING COUPLING` for CalculiX (shells, plane stress, midsurface, defeature,
composite shells and the UI panels are built in FEA-REST part 3; BDF, OP2, VTU, `set_result_view`, `fea_import_results`, `fea_result_field` and the face map in part 2, below). Modal, buckling,
`dispose_margin`, `hand_check`, moment loads, area-consistent forces and a Verdict subset (the metrics listed under "Verdict quality" below) are built (FEA-REST part 1, below).

**FEA-REST part 1 (2026-10-19): modal, buckling, human gate, analytic checks, loads, quality.**

- **Modal** (`analysisType: 'modal'`; first built in the round-5 audit, hardened here). `create_analysis { modes (default 6, 1..100), frequencyRangeHz?: { min?, max? } }`;
  the deck writes `*FREQUENCY` with the data line `n` or `n, [min], [max]` (band in Hz = CalculiX cycles/time), the constraints (loads are ignored: warning
  `FEA_LOADS_IGNORED`) and `*NODE FILE U`. A modal case WITHOUT supports is written (free-free; `check_analysis` warns `FEA_UNDERCONSTRAINED`, the first six modes are
  rigid-body). Not run against a real `ccx` (none is installed on the dev machine): a solver refusal of a singular free model would surface as `FEA_SOLVER_FAILED`.
  Readers: the `.dat` eigenvalue table gives `frequenciesHz`; the participation-factor, effective-modal-mass and total-effective-mass tables
  (`P A R T I C I P A T I O N  F A C T O R S`, `E F F E C T I V E  M O D A L  M A S S`, `T O T A L  E F F E C T I V E  M A S S`, translations x / y / z) are parsed
  tolerantly into `dat.tables`; the layout (six components per row, mode number first, a `TOTAL` row after the effective masses that is not a mode) is confirmed
  against a real ccx 2.21 run (SOLVER-VERIFY below; fixture `tests/unit/cae/fixtures/ccx221_modal_cantilever.dat`) (a heading without rows is dropped). The mode shapes are the `.frd` result sets (`render_fea_results mode=n`). `analysis_report` returns `data.eigen`
  `{ kind: 'modal', modes [{ mode, frequencyHz, participation?, effectiveMass?, effectiveMassFraction? }], totalEffectiveMass, cumulativeMassFraction, massUnit, rigidBodyModes }`,
  recomputed from the verified artifact (it is not part of the trusted summary, so records made earlier stay trusted); the `describe_analysis` and `analysis_report` summaries list the
  frequencies. Rigid-body modes = frequency <= max(1e-3 Hz, 1e-4 x the highest extracted frequency) (a llull heuristic).
- **Several load cases** (one `*STEP` each): the `*BOUNDARY` block is written in the first step only. CalculiX 2.21 drops the rotational dofs of the
  expanded shell / beam elements when a later step restates it with `OP=NEW`, so a clamp became a hinge from the second case on
  (`server/tests/feaLoadCaseSteps.test.ts`). The creep hold step after a preload step follows the same rule.
- **Buckling** (`analysisType: 'buckling'`). One `*BUCKLE` step with the constraints and the loads of the FIRST load case as the reference (deviation from "after a static
  preload": no `*STATIC` pre-stress step is written; a second load case is ignored and flagged `FEA_BUCKLING_LOAD_CASE_IGNORED`). Factors come from the `.dat`
  (`bucklingFactors`, multiples of the applied load); `data.eigen { kind: 'buckling', factors, criticalFactor (smallest factor above 1e-3), criticalMode, negativeFactors,
nearZeroFactors }`. Guards in `check_analysis`: `FEA_NO_CONSTRAINTS` / `FEA_NO_LOADS`, `FEA_BUCKLING_NEAR_ZERO` and `FEA_BUCKLING_NO_POSITIVE` (errors),
  `FEA_BUCKLING_NEGATIVE_FACTOR` and `FEA_BUCKLING_BELOW_APPLIED` (factor < 1: the applied load exceeds the linear buckling load; warnings). Linear buckling is an upper bound
  (no imperfections): the summary says so and `reviewRequired` is always true.
- **`check_analysis` additions.** `FEA_UNDERCONSTRAINED` from the mesh artifact: the restrained (node, dof) rows of every support are projected on the six rigid-body motions of each part
  (rank by Gram-Schmidt: a fixed face 6, a fixed point 3, a fixed edge 5; parts that share mesh nodes under conformal bonding form one group); `FEA_MESH_INADEQUATE` / `FEA_MESH_MARGINAL` from the element layers through the wall of a
  part (rays cast through the tet mesh, VC-FEA-09, TR-INT-07); margin items for a solved static / thermo_static case with allowables: `FEA_MS_NEGATIVE` (error, also after
  a disposition: a FAIL never becomes a pass), `FEA_MARGINAL_BAND_UNSET` (warning, VC-FEA-62) and `FEA_DISPOSITION_PENDING` (the check runs the default query without a band, so
  `FEA_MS_MARGINAL` stays a code of `compute_margins` rows). Because of the last two a solved
  case with allowables reads `warn` at best until a band is stated.
- **`dispose_margin`** (registry command, human gate, `margins/disposeMargin.ts`). `{ analysisId, rowId, decision: accepted | rejected | redesign, justification, confirmation?, + the
compute_margins query (criterion, allowable, groupBy, loadCases, marginalBand) }`: the query reproduces the table the reviewer saw, because `rN` depends on it. Every
  row carries a stable `rowKey` = `loadCase|part|region|check|criterion`; the disposition is stored under it in `AnalysisCase.dispositions` with decision,
  justification, `resultsHash`, signer, signatureId and the verified signature. The signature is verified through `ctx.humanSignature` over
  sha256 of the canonical JSON of `{ kind: 'margin_disposition', analysisId, rowKey, status, ms, decision, justification, resultsHash }`. No port, no signature or a signature
  that does not verify gives `FEA_HUMAN_GATE` with the document unchanged (VC-FEA-63: an agent always lands there); other refusals: `FEA_ANALYSIS_NOT_FOUND`, `FEA_PARAM_INVALID` (empty justification),
  `FEA_RESULTS_STALE` / `FEA_RESULTS_MISSING`, `FEA_MARGIN_ROW_NOT_FOUND`, `FEA_MARGIN_PARAM_INVALID` (a PASS row). A stored disposition is a claim: `compute_margins` honours it only
  while it binds to the current results hash and its signature still verifies over the row as computed now; otherwise the row stays `pending_human` with a
  `dispositionNote`. It never changes `status`: the row reads `statusLabel: 'FAIL (accepted)'`, `disposition: accepted` and carries `dispositionRecord`. Case dispositions are not part of the input hash.
- **`hand_check`** (registry query, pure, `analytic/`). `{ check, inputs, compare?: { quantity, value, toleranceRel? } }` with checks `cantilever` (tip deflection EB and
  Timoshenko, root moment and stress, stiffness; VC-FEA-10), `cantilever_frequency` (n-th clamped-free bending frequency, weak and strong axis; VC-FEA-11), `ss_beam` (central point
  and / or uniform load), `euler_column` (`K` stated, no default; VC-FEA-12), `ss_plate_buckling` (k(a/b), half waves, sigma_cr; VC-FEA-13), `kirsch_kt` (Kt = 3, transverse profile and
  hoop stress; VC-FEA-14). Rectangular sections, N-mm-t-s units in the key suffix; every result has its unit and formula, and the data lists assumptions and sources (AF-35);
  `compare` returns the relative difference and, with a tolerance, `withinTolerance`. The values are asserted against `validation/fea_analytic_expected.json` in `tests/unit/cae/analyticCheck.test.ts`.
- **Moment loads.** `add_fea_load kind: 'moment'` (`vector` = [mx, my, mz] in force x length of the unit system, `target` a face, an edge or at least three points).
  Deviation from the spec (`*DISTRIBUTING COUPLING` / RBE3 with a reference node): the deck applies a statically equivalent couple of `*CLOAD` nodal forces
  `F_i = omega x d_i` (`decks/loadDistribution.ts`; zero resultant force, the exact moment about any point), because the CalculiX keyword syntax could not be checked against a
  real run here. `referencePoint` is not used (a pure couple has none); a moment about the line of collinear nodes, or on fewer than 2 nodes, is refused with `FEA_LOAD_INVALID`. The face is
  not constrained (no rigid coupling), so stresses near the patch differ from an RBE3 / rigid coupling within the St-Venant zone.
- **Area-consistent forces.** A `total` force on a target that has faces in the mesh artifact (`faceSets` of `L_<id>`) is split by face integration: a linear face gives each corner
  A / 3, a quadratic face its three mid-edge nodes A / 3 and the corners nothing (corner-triangle area for curved faces). Targets of edges or points (no faces) and `per_node` are unchanged.
- **Verdict quality** (`results/verdict.ts`, `results/meshQuality.ts`). Tet scaled Jacobian, tet aspect ratio (`Lmax / (2 sqrt(6) r_in)`), tet edge ratio (a llull screen, above 3), triangle minimum
  angle, quad aspect ratio, scaled Jacobian, skew and warpage on corner nodes, against the Verdict ranges of §5.5. Warpage is reported in the histogram only
  (open question 10) and never counts as outside. `inverted` counts tets and quads with SJ <= 0 and zero-area triangles (the export / solve gate). Checked against `validation/mesh_quality_reference.json`
  (VC-FEA-07). The solid-tet deck still refuses 2D element types; the 2D metrics are ready for the shell / plane-stress part. The quality summary stays a diagnostic outside the trust comparison.
- **Tests.** `tests/unit/cae/{verdict,eigenChecks,disposeMargin,analyticCheck,loadDistribution}.test.ts`, golden plans `fea_modal_cantilever` and `fea_buckling_column_moment`,
  `server/tests/feaEigen.test.ts` (real mesher + ccx, skipped without them; it now also cross-checks `data.eigen` and `hand_check`). Not run on this machine (no `ccx` / mesher): VC-FEA-11 / 12 / 41 / 42 against
  a real solver, the free-free modal deck, the participation-table layout and the `*FREQUENCY n, min, max` band.

**Review fixes (2026-10-17), documented behaviour changes:**

- **Trust model §4.1 completed on the read side.** A recorded summary in the document (also one that arrived through `load_document` or a
  live snapshot) is a _claim_. `analysis_report`, `check_analysis`, `describe_analysis` and the thermal / thermo-mechanical read paths call
  `trustedRecord` (`domain-cae/src/shared/trust.ts`): the summary is recomputed from the artifact in `ctx.feaArtifacts` with the same
  summariser the record commands use. State `solved` / `meshed` only when it matches; a difference gives state **`untrusted`** with
  `FEA_SUMMARY_MISMATCH` (`data.problem`), no port / artifact absent / recorded without it gives **`missing`**. In both cases the mesh and
  results are `null` (numbers withheld) and the results of a `stale` case are not shown. `stateOf` (hash only) is used where no number is read.
- **Replay without artifacts (TR-FEA-05).** `record_fe_mesh` / `record_fea_results` keep the given summary flagged `verified: false` when the
  port is absent or the artifact is not in it (step recorded, document changed, state `missing`, never read by any query); with the artifact
  present every check of §4.1 still applies (mismatch, `FEA_INPUT_STALE`, `FEA_MESH_MISMATCH` refuse). A summary without a text `inputHash`
  is refused. The replay cache key includes whether a port is injected. The live-sync state hash ignores the flag, so a replica without the
  store converges with the server instead of requesting a snapshot after every FE command.
- **Input hash (TR-FEA-06).** Hashes `parts[entity] = { idealization, geometry, materialId }`, the physical part of each used material
  (density, property / material models, constitutive sets, default set - not name, colour, PBR, finish) and `documentUnit`: swapping the
  materials of two parts or `set_units` makes results stale; a recolour does not.
- **Deck text (§5.6).** Every free-text fragment written to the INP goes through `commentText` (control characters stripped, length capped);
  load case names must match `[A-Za-z0-9_]{1,40}` (`FEA_LOAD_INVALID`), cavity names `[A-Za-z0-9_]{1,3}` (`THM_CAVITY_INVALID`). `*MATERIAL`
  names are `M_<n>` by first appearance with the id in a `** material M_n = '<id>'` comment; element / node set names that coincide after
  sanitising are refused (`FEA_DECK_NAME_COLLISION`).
- **Limits.** `fea_solve` `timeoutS` is clamped to [1, 86400] (schema `minimum` / `maximum`); a `.frd` above 256 MiB is `FEA_RESULTS_TOO_LARGE`;
  non-finite result values are `FEA_SOLVER_FAILED` ("non-finite results"); the recorded results summary is built from the artifact read back
  from the store; `meshRequest` refuses an estimated element count above 2e6 (bbox volume / globalSize^3 x 6 per part, refinements ignored)
  with `FEA_MESH_TOO_LARGE`.

**`compute_margins` (2026-10-17, PHY-04 closure).** Read-only registry command of the plugin `cae` (toolset `analysis`, `packages/domain-cae/src/margins/`),
§5.8 shape. `{ analysisId, criterion?, allowable?, groupBy?, loadCases?, marginalBand? }` -> `data { analysisId, unitSystem, resultsHash, criterion, groupBy,
marginalBand, minMs, minMsRow, factors, rows, singularScreening, warnings, reviewRequired }`, field names carrying the stress / length unit (`appliedMPa`,
`allowableMPa`, `atMm`; `Pa` / `M`, `Psi` / `In` in the other unit systems).

- **Trust.** Numbers come from the results artifact re-verified by `trustedRecord` (§4.1), never from the document summary: stale -> `FEA_RESULTS_STALE`
  (also when the cause is an edited thermal source of a thermo_static case), no verified artifact -> `FEA_RESULTS_MISSING`, summary differs from its artifact
  -> `FEA_SUMMARY_MISMATCH`. Static and thermo_static cases only (`FEA_ANALYSIS_TYPE_UNSUPPORTED` otherwise).
- **Applied stress.** `von_mises` (default) or the largest magnitude of `s_xx` / `s_yy` / `s_zz` over the nodes of a group: `groupBy part` (all nodes of the part's
  elements) or `target` (the nodes of each constraint / load node set `C_` / `L_`, split by owning part). Nodal values are the solver's averages: the artifact
  carries no per-element stresses, so averaging is not restricted to one part where parts share nodes (one mesh per part shares none).
- **Allowables.** Omitted: Ftu and Fty from the PHY-01 property models of the part material, evaluated in MPa at the case reference temperature (thermo_static)
  or 20 degC; `'ftu'` / `'fty'` run one check; `{ value, unit, against? }` is explicit (against `ultimate` by default, always `unverified`). A model missing, ambiguous
  or outside its validity at that temperature -> `FEA_MATERIAL_NO_ALLOWABLE` with the PHY-01 code in the message. `Material` changes make the results stale (the input hash
  holds the property models), so strengths are defined before the solve.
- **Margins.** Limit load case: `MS_ult = Ftu / (applied x FoS_ult x prod(extra)) - 1` and `MS_yield = Fty / (applied x FoS_yield x prod(extra)) - 1`; ultimate load
  case: `MS_ult = Ftu / (applied x prod(extra)) - 1`, no yield check (`allowable 'fty'` on it -> `FEA_MARGIN_PARAM_INVALID`). Applied = 0 gives `ms: null`, PASS. The
  factors come from the case; each is listed with `source` and `defaulted` (a value equal to 1.5 / 1.0 is `defaulted: true`, source 14 CFR 25.303 / 25.305(a);
  anything else is `defaulted: false`, source `create_analysis factors`; extras keep their justification). thermo_static results are one limit load case named
  `loadCaseName`.
- **Status.** FAIL if MS < 0 (`FEA_MS_NEGATIVE`), MARGINAL only when `marginalBand` is given and MS < band (`FEA_MS_MARGINAL`; no default, warning
  `FEA_MARGINAL_BAND_UNSET` in `data.warnings`), else PASS. FAIL / MARGINAL rows are `disposition: pending_human` until `dispose_margin` records a verified human decision (the status never changes; every row has a stable `rowKey`); every row has
  `reviewRequired: true`; `unverified` = OR of the allowable's PHY-01 flags, the E / nu flags (and, for thermo_static, the CTE flags of `check_thermo_mechanical`).
- **Singular zones are not screened.** Every row has `singular: false` and `data.singularScreening` says so; peak stresses at point loads, supports and re-entrant
  corners must be judged by the reader (a node in a constraint set is visible with `groupBy target`).

**Native raster, TR-FEA-92 (2026-10-19).** `fieldRaster.ts` is split into `prepareRaster` (per face: supersampled screen points, depth, value,
light, normal, part), `rasterPixels` (z-buffer, edges, bands, resolve: the reference) and `finishRaster` (PNG, depth-tested visibility);
`fieldPlotSvg` into `fieldPlotLayout` + `finish`; the plot set-up of `render_fea_results` moved to `results/plotRequest.ts` (behaviour and schema
unchanged) so a host can draw the same plot. `llull-compute raster` (crate `solver/crates/llull-raster`): a CPU twin of `rasterPixels`
(bit-identical RGBA and float32 depth: `solver/crates/llull-raster/tests/reference.rs`, fixtures from `tests/unit/native/rasterReference.test.ts`)
and a wgpu path behind the cargo feature `gpu` (GPU z-buffer, CPU resolve). Transport `fea_render` (CLI on a local document, and through `POST /exchange` for `--app` / `--server` since 2026-10-19, same SVG remotely: `server/tests/nativeExchange.test.ts`; same params and data
as `render_fea_results` plus `raster: auto | ts | cpu | gpu` and `data.raster = { engine, deterministic, device?, reason?, elapsedMs }`;
`server/src/native/renderField.ts`); a missing binary or GPU falls back to the TS raster with the reason.

VC-FEA-29: the native CPU twin gives the identical SVG (same bytes) as the TS raster (`server/tests/nativeRender.test.ts`); the GPU path on
llvmpipe (software Vulkan, lavapipe) differs from the twin on 0.000–0.001 % of the pixels (rasterisation rule at triangle edges); without an
adapter the GPU tests skip with the logged reason. Measured raster stage (4 vCPU, a 16k-node block): TS 0.21 / 0.42–0.53 / 1.30–1.35 s vs native
CPU 0.06–0.08 / 0.22–0.42 / 0.52–0.55 s (incl. process start) at 480×320 / 960×640 / 2000×2000; `auto` goes native from 1e6 supersampled pixels.
The whole render is 2–4 s, dominated by the TS plot set-up (artifact trust, faces), which stays in TS.

**FEA-REST part 2 (2026-10-20): M5 interop, face map, result access.** None of this ran against Nastran, ParaView, ccx or the mesher on the dev machine (none installed);
what is verified is stated per item.

- **Nastran BDF** (`decks/bdfWriter.ts`, `decks/bdf/{fields,model,loads}.ts`; `fea_export format=nastran_bdf`). Small-field fixed format (8-character fields, blank
  continuation markers). SOL 101 / 103 / 105 for static / modal / buckling. Cards: GRID, CTETRA (4 / 10 nodes), CTRIA3 / CQUAD4 / CTRIA6 / CQUAD8 (shell element types,
  PSHELL with a numeric thickness; the mesher produces tets only today), PSOLID, MAT1 (G left blank), SPC1, SPCD (enforced displacements, selected by `LOAD`), FORCE,
  PLOAD4 (CTETRA: `G1` = a corner of the face, `G4` = the corner not on it), GRAV, MOMENT, EIGRL (modes, `frequencyRangeHz` as V1 / V2). Buckling is a preload-free
  pair of subcases (LOAD, then METHOD + STATSUB 1); a case with `set_buckling_preload` is refused (`FEA_BDF_UNSUPPORTED`). Node and element ids are the mesh ids.
  Reals use at most 8 characters (`.3`, `7.85E-9`, `-9.81-12`); `data.warnings` `FEA_BDF_ROUNDED` when that rounds a value by more than 1e-6 (large-field `GRID*` is not
  written). Golden text in `tests/unit/cae/bdfWriter.test.ts`; the pyNastran `read_bdf(xref=True)` round trip is in the same file and **skips with a logged reason**
  when Python or pyNastran is absent (it was skipped here). PLOAD4 sign (positive = into the element) and the STRESS request (`CUBIC`) are from memory of the QRG, unchecked.
- **Moments with `referencePoint`.** `add_fea_load` / `update_fea_load` accept `referencePoint` for a moment. The BDF writes a reference GRID there (default: centroid of the
  target nodes), an RBE3 over the target nodes and a MOMENT on it. The CalculiX deck **keeps the part-1 nodal couple** and ignores the point: `*DISTRIBUTING COUPLING`
  could not be checked against a real ccx run (deferred, not replaced).
- **OP2 import** (`results/op2Reader.ts`, `results/op2Results.ts`; `fea_import_results format=op2|frd`). Pure TS reader of the pyNastran record / marker layout:
  `LAMA` eigenvalues, `OUG*` displacements / eigenvectors, `OES*` CTETRA stresses (element type 39, 109 words), single precision, either endianness; anything else
  (double precision, other element types, a broken marker) is a `warnings` entry, never a guess. Hand-built fixtures only (`tests/unit/cae/op2Fixture.ts`): **not verified against
  a real MSC / NX OP2**. The OP2 must belong to the current mesh (every mesh node has a displacement; grid ids above the mesh ids are the moment reference grids and are dropped),
  else `FEA_OP2_MESH_MISMATCH`; the result is recorded through `record_fea_results` (the §4.1 trust path), solver `nastran`. A foreign-mesh, review-only import is **not** built.
  `.frd` goes the same way (`FEA_RESULTS_MESH_MISMATCH`). The CLI reads a local file with `file=<path>`.
- **VTU** (`results/vtuWriter.ts`; `fea_export format=vtu [encoding=base64]`): UnstructuredGrid with points, cells (tets, quadratic tets, shells), `part` and `element_id`
  cell arrays and, when current verified results are recorded, `U_k`, `S_k`, `von_mises_k` per result set; ASCII or inline base64 binary (header and data encoded separately).
  Not opened in ParaView here.
- **Mesher.** Netgen is the only mesher (`MeshControls.mesher: 'netgen'`, NG1).
- **Face map (TR-FEA-32).** The server asks `kernel.faceQuery.faceDetails` for each STEP part's faces (area, centroid) and `faceQuery.distance` for the kernel face nearest to each
  `facesNear` point (`server/src/fea/faceRefs.ts`); the mesher request carries `parts[].faces` and `targets[].faceIndices`. `llull-mesh` (`solid.rs`) matches faces to mesher surfaces by area and
  centroid (1e-6, `AMBIGUOUS_FACE_MAP` when two match), resolves such a target to the mapped surfaces and returns `faceMap` (stored in the mesh artifact, shown in `MeshSummary.faceMap`).
  Fallbacks, all to today's nearest-surface resolution: no face query (Manifold), a point farther than 1e-3 of the diagonal from every face, a face with no mesher match, conformal bonding
  (fragmentation splits faces), STL parts. The point resolution still runs first, so `FEA_TARGET_UNRESOLVED` / `FEA_TARGET_AMBIGUOUS` are unchanged. **The Python side could not be run or
  even compiled here (no Python, no mesher)**; the TS side is tested with a fake kernel and a fake bridge (`tests/unit/cae/faceMapRequest.test.ts`). `edgesNear` / `intersectPlane` unchanged.
- **Result access.** `set_result_view` (presentation data on the case, not in the input hash), `fea_result_field` (read-only registry query: a field at the extreme nodes, named nodes,
  nearest nodes of points or probes, with min / max / mean over the whole result set, from the verified artifact), and `set_buckling_preload` (a load case applied in a `*STATIC` step
  before `*BUCKLE`; the reference is the first other load case; measured with ccx 2.21: the factors multiply preload + reference, see SOLVER-VERIFY; the preload is in the input hash). Without a preload the deck is unchanged (one `*BUCKLE` step).
- **Other part-1 review follow-ups** (`fix(cae)` commit): six-component ccx mass tables with a warning for unreadable ones (layout still unconfirmed against a real run),
  `fractionOfExtractedSum` instead of "of the model mass", force weights only when every target node is a face node, a `-1 Hz` lower bound for supportless modal cases,
  `set_margin_band`, `inputHash` in the signed disposition payload, a bounding-box note on `FEA_MESH_ADEQUACY`, element-type guard in `meshQuality`.
- **Not done:** large-field BDF, `*DISTRIBUTING COUPLING`, Netgen, foreign-mesh review-only imports, double-precision OP2, OP2 shell / hex stresses, UI panels (part 3).

**FEA-REST part 3 (2026-10-20): M6 shells, plane stress, composites, M4 leftovers, UI, part-2 review fixes.** No mesher, CalculiX, Nastran or Python on the dev
machine: every deck is proven by text tests, every reader by hand-built fixtures, and the Python side (`server/python/llull_shell.py`, the `llull_mesh.py`
changes) was **not run or even compiled**. Real-tool tests skip with a logged reason.

- **Shell idealization** (`set_part_idealization idealization=shell`, `shell/idealize.ts`). Optional `thickness`, `offset` mid | top | bottom, `maxThickness`,
  `angularTolDeg` (default 1), `midsurfaceMinCoverage` (default 0.98), `compositePartId` + `laminateSectionId`. The thickness is stored resolved (given, the laminate's,
  or the single wall thickness of the midsurface; several walls without an explicit thickness -> `FEA_MIDSURFACE_THICKNESS_VARIES`); a thick shell (t / span > 0.1)
  is a summary warning. Shell and plane-stress parts are for static, modal and buckling cases (`FEA_PART_INVALID` otherwise; the thermal / nonlinear decks stay tet-only).
- **Midsurface (TR-FEA-20, deviation).** Not a `ShapeRecipe` node evaluated by the kernel (core geometry is outside this plugin's write scope): `shell/midsurface.ts`
  computes planar mid faces (polygons with holes, document frame, normal = top of the wall) and the mesher builds OCC plane surfaces from them. Order: (1) **sheet-metal
  fast path** from `CadDocument.sheetMetal` (core data; the `sheetmetal` plugin is not imported): each flat's outline + cutouts on the mid plane (zBottom + T/2), each
  bend as faceted mid-radius strips of at most 15 degrees joining the two flats (an arc that misses its child flat -> `FEA_MIDSURFACE_FAILED`); forms (flanged holes,
  beads) are not on the midsurface (warning). (2) **box-plate fast path**: the mid rectangle across the single thinnest side (`FEA_MIDSURFACE_NOT_THIN`,
  `FEA_MIDSURFACE_NOT_A_PLATE`). (3) **face pairing** on the exact kernel (`faceQuery`): planar faces with reversed outward normals within angularTolDeg, depth
  0 < t <= maxThickness, overlapping projections (`faceContains` of projected samples), smallest gap first; the mid face is the SMALLER face's outline (boundary loops
  of `tessellateFace`) projected on the mid plane. Coverage = paired area / area of the faces that are not edge strips (area <= maxThickness x extent); below
  minCoverage -> `FEA_MIDSURFACE_COVERAGE` at set time and at `fea_mesh`. Not built: cylinder pairs (curved walls stay unpaired, warning), step 4 extension / sewing
  (warning: mid faces join only where their edges coincide, so the two mid faces of a face-paired L-bracket do NOT meet; the sheet-metal path has no such gap),
  `BRepAlgoAPI_Common` overlap regions. No kernel -> `FEA_KERNEL_OCC_REQUIRED`. `extract_midsurface` (read-only) previews it: `data { method, faces [{ source,
thickness, normal, area, outer, holes }], thicknesses, coverage, unpairedFaces, warnings }`. The sheet-metal part and its rule are in the mesh input hash.
- **Plane stress** (`idealization=plane_stress`, `thickness`, `sourceFacesNear`): the faces near the points (boxes analytically, other solids through `faceQuery`) must
  lie in z = 0 with normal +-Z (CalculiX plane elements live in the global x-y plane; `FEA_PLANE_STRESS_NOT_XY`), meshed CPS3 / CPS6 / CPS4 / CPS8 oriented +Z,
  `*SOLID SECTION` with the thickness line; fixed / pinned write dofs 1-2. Pressure on a plane-stress part is refused (`FEA_LOAD_INVALID`: edge labels are not built;
  use a force). plane_strain is not in the 05 data model: not built.
- **Meshing (`llull-mesh` `shell.rs`, geometry kind `midsurface`).** All mid faces of a part are fragmented together (`occ.fragment`) so shared edges are conformal, then
  meshed in 2D: triangles (S3 / S6, CPS3 / CPS6) or, with `set_mesh_controls elementFamily=shell_quad`, all quadrilaterals by subdivision (S4 / S8, CPS4 / CPS8);
  every element is re-ordered so its corner normal follows the face normal. A `facesNear` point resolves to the nearest mid face, or to the nearest boundary curve
  when that curve is as near (a point on a side wall of the solid = the shell edge there); tolerance max(1e-3 x size, 0.75 t). Face targets carry a side label
  (1 = point on the +normal side, 2 = below) used for pressure. Conformal bonding with 2D parts -> `FEA_BONDING_UNSUPPORTED`; 2D and solid parts are meshed
  separately (no shell-solid coupling).
- **Decks.** INP: `*SHELL SECTION, ELSET, MATERIAL, OFFSET=0 | 0.5 | -0.5` + thickness; shells fixed = dofs 1-6, pinned 1-3, symmetry = the normal translation + the
  rotations about the two in-plane axes (the symmetry-plane test now ignores an axis the whole mesh is flat in), displacement rx / ry / rz allowed on shells (radians);
  pressure `*DLOAD elem, P, -+p` (label 1 -> -p, label 2 -> +p: ccx 2.21 moves a shell ALONG its normal under a positive P, **measured**, SOLVER-VERIFY; the first
  build wrote the opposite sign); forces on shell
  faces are split equally over the target nodes. An element type that does not fit the part idealization is refused (`FEA_PART_INVALID`). BDF: PSHELL (plain shells:
  offset mid only, else `FEA_BDF_UNSUPPORTED`), shell `PLOAD4 SID EID P` with P = -p for label 1 (Nastran: positive along the element normal, **unverified**),
  shell symmetry adds the rotations.
- **Composite shells** (06 CMP through core data only). `compositePartId` = a composite part laid up on the entity; its laminate is a stored `LaminateSection`
  (`laminateSectionId`, from `create_laminate_sections`, merged from feat/eng-depth: per-zone sections, angles from the part rosette) or the part's plies when all
  are whole-face (`FEA_COMPOSITE_ZONES_UNSUPPORTED` otherwise); core plies -> `FEA_COMPOSITE_CORE_UNSUPPORTED`. ONE ply frame is written per part, so the part's
  elements must be coplanar and consistently oriented (within 1 degree; a sheet-metal bend or an L-shaped face-paired part -> `FEA_COMPOSITE_NOT_PLANAR`, split it);
  plies are written bottom to top along that common element normal (reversed when the stacking direction, rosette normal x laminateSide, opposes it). The rosette
  0-degree axis is projected on the shell plane (normal to it -> `FEA_COMPOSITE_INVALID`). INP: per lamina `*MATERIAL` + `*ELASTIC, TYPE=ENGINEERING CONSTANTS`
  (transversely isotropic: E3 = E2, nu13 = nu12, G13 = G13 ?? G12, nu23 = E2 / (2 G23) - 1 with G23 REQUIRED: a defaulted G23 gives a negative nu23 for CFRP),
  per ply `*ORIENTATION` (projected rosette axis, normal x axis, `3, angle`), `*SHELL SECTION, COMPOSITE, OFFSET` with `t,, material, orientation` lines;
  S8 elements are written `S8R` (other types -> `FEA_COMPOSITE_ELEMENT`: use shell_quad, order 2). BDF: MAT8 per lamina, PCOMP (Z0 = -(1/2 + offset) t, SOUT YES),
  CORD2R 100 + pid (x = projected rosette axis, z = element normal) named as MCID on the part's elements. Lamina density is read as grams per cubic document unit and
  must lie in [50, 25 000] kg/m^3 (else `FEA_COMPOSITE_INVALID`: entered in another unit). None of the composite cards ran in ccx or Nastran. **Composite parts get
  ply-failure rows, not an isotropic von Mises row** (see "Ply-failure margins of composite shells (CMP-2, 2026-10-20)" below; they were refused with
  `FEA_COMPOSITE_MARGINS_UNSUPPORTED` before that).
- **Shell results (open question 7, decided).** CalculiX expands shells into volume elements and writes the .frd on the expanded nodes. `shell/shellResults.ts`
  reads the .frd node block and finds, for each 2D mesh node, the expanded nodes at x + (1/2 - offset) t n (top fibre) and x - (1/2 + offset) t n (bottom) within t / 4
  (n = averaged element normal): geometric, independent of the expansion numbering. Candidates are .frd node numbers that are NOT mesh nodes (never a solid node or a
  node of another part) and each is used once. The node gets the mean of both (midsurface displacement, membrane stress) and the fibre stresses in `STRESS_TOP` /
  `STRESS_BOT`; a node without its own pair (a kink, where ccx may join nodes into a knot) keeps STRESS written under its own number; with neither ->
  `FEA_SHELL_RESULTS_UNMAPPED`. `fea_solve` and `fea_import_results` (`.frd`) both map before any mesh check. The results summary takes the max von Mises over
  STRESS and both fibres. The deck keeps the default `*NODE FILE` (no OUTPUT=): the default is the expanded output (**measured** with ccx 2.21, SOLVER-VERIFY); the knot
  behaviour at kinks is still unverified (only flat parts were run). **Margins on shells:** for 2D-part nodes `compute_margins` takes the largest of STRESS, STRESS_TOP and STRESS_BOT per node
  (criterion evaluated on each; the row names the governing `fibre`), so bending is not averaged away.
- **Defeaturing** (`defeature_for_analysis { analysisId, entityId, maxFeatureSize?, facesNear?, clear? }`, `AnalysisCase.defeature`, in the mesh input hash). The
  kernel path (`BRepAlgoAPI_Defeaturing` as a recipe node) is not reachable through the kernel interface: OCCT `BRepAlgoAPI_Defeaturing` in `llull-mesh` on STEP parts removes
  cylinder / torus faces of radius <= maxFeatureSize (principal curvature at the parametric centre) and the faces nearest to `facesNear`; a failure is
  `FEA_DEFEATURE_FAILED` naming the faces; STL parts are refused; the face map is skipped for a defeatured part; `fea_mesh` reports `data.defeatured`. Chamfer strips
  are not detected. **Unverified** (no mesher here).
- **Singularity policy (open question 8, decided)** in `compute_margins` / `dispose_margin`: sources = nodes of force / moment loads and of SOLID-part supports whose
  target has no mesh face (points, edges). Supports of shell / plane-stress parts are never sources: a side-wall point resolves to the shell edge, and the clamped root
  is where the peak bending is (the first build excluded it: review finding, fixed). Default exclusion radius 2 x mesh globalSize (`data.singularScreening.radius`,
  named llull default, `defaulted: true`); override `singularityRadius` (document units, 0 = none) REQUIRES `singularityNote` (else `FEA_MARGIN_PARAM_INVALID`).
  Excluded nodes form separate rows (region `singular`, `singular: true`, rowKey + `|singular`) that never set minMs. They are not silent: `check_analysis` keeps
  FEA_MS_NEGATIVE / FEA_DISPOSITION_PENDING for regular rows and adds `FEA_MS_SINGULAR_FAIL` (warning) for failing singular rows, `FEA_MS_ALL_SINGULAR` (error) for a
  group whose every node is excluded (it has no margin), and `FEA_SINGULAR_EXCLUSION_LARGE` (warning) when more than 25 % of a part's nodes are excluded (also in
  `data.warnings`). Re-entrant edges are not screened (needs geometry): deferred. The default radius can still cover a small part entirely; it is then flagged, not
  hidden.
- **Part-3 review fixes (2026-10-20).** Besides the three items above: idealization values (shell thickness / offset / midsurface / laminate, plane-stress thickness
  and source points) and `defeature` are validated on load; sheet-metal bends use min(15-degree strips, arc length / mesh globalSize) strips, at least one (no
  slivers below the element size); the Analysis panel reads `singularScreening` as the object it is, no longer claims re-entrant corners are screened, and turns the
  min-MS chip to a warning when only a singular row fails.
- **M4 leftovers.** Golden plans `fea_buckling_preload_view` (preload, moment with referencePoint, result view) and `fea_static_margin_band_view`; golden text of the
  BDF and the VTU (with and without results) in `tests/golden/feaExports.test.ts`; `llull guide` section 11 "Structural analysis".
- **UI** (`src/ui/panels/analysis/*`, presentation only): state badges (not meshed, meshed, solved, stale, missing, untrusted, with their meaning), idealization per
  part, mesh line with element family and bonding, per-load-case peaks, the margins table of `compute_margins` (statusLabel such as "FAIL (accepted)", disposition,
  singular rows apart, min MS, review notice), field / load case / mode / deformation changes dispatched as `set_result_view`, `set_margin_band` and
  `delete_analysis` actions; the disposition stays a disabled affordance (no signing port). Component tests `tests/component/AnalysisRest.test.tsx` (no Playwright).
- **Part-2 review fixes.** `Math.max(...array)` replaced by loops (BDF ids, OP2). Preloaded `*BUCKLE`: the reference step writes preload + reference summed per node /
  dof, element / face and GRAV (a modifying `*CLOAD` / `*DLOAD` replaces the earlier value); measured with ccx 2.21: the factor multiplies the WHOLE *BUCKLE step load (preload + reference), see SOLVER-VERIFY.
  A supportless modal case writes a lower bound of -1 Hz; measured with ccx 2.21: accepted, six rigid-body modes at about 0 Hz then the free-free modes. Decks carry `llull inputHash <16 hex>`
  (INP `*HEADING`, BDF `SUBTITLE`); import refuses a different marker (`FEA_RESULTS_INPUT_MISMATCH`), a file without one is `binding: 'imported-unbound'`with`FEA_RESULTS_UNBOUND`(import and`check_analysis`warnings); measured: ccx 2.21 copies`\*HEADING` into the .frd header (`1U`record), so a re-import of its own .frd binds; unverified: where Nastran puts SUBTITLE in the OP2.
Plugin validation of`preloadLoadCase`, `marginalBand`and`view`. RBE3 needs >= 3 nodes that carry the moment (`FEA_LOAD_INVALID`). OP2: at most 1e6 records,
text decoded only from records <= 128 bytes. The VTU export applies the deck export-control gate (`MAT_EXPORT_CONTROLLED`). The face map raises
`AMBIGUOUS_FACE_MAP`only for a target that names the ambiguous face. Adding inputHash to the`dispose_margin` payload (part 2) makes dispositions signed before it
  fail verification on replay.
- **Tests.** `tests/unit/cae/{shellSetup,shellDeck,shellTransports,marginsSingularity,reviewFixesPart2}.test.ts`, `tests/golden/feaExports.test.ts`,
  `tests/component/AnalysisRest.test.tsx`. Not run anywhere: a real shell / plane-stress / composite solve, the shell pressure signs, the expansion mapping on a real
  .frd, 2D meshing and defeaturing, PCOMP / MAT8 / CORD2R in Nastran.
- **Not done:** (beams: §13.x Beam parts) cylinder pairing and mid-face extension / sewing, composites on non-planar parts, shell-solid coupling, pressure on plane-stress edges, plane
  strain, chamfer detection, offsets of plain PSHELL in the BDF, sandwich cores, `*DISTRIBUTING COUPLING`, Netgen, large-field BDF.

**Ply-failure margins of composite shells (CMP-2, 2026-10-20).** `compute_margins` no longer leaves composite shells out. For a part whose idealization carries a
laminate (`packages/domain-cae/src/margins/plyMargins.ts`), per load case and node group it gives ONE ROW PER PLY (criterion `ply_failure`, rowKey
`<case>|<entity>|<region>|ultimate|ply_failure|<plyId>`), each with `reviewRequired: true`, `unverified` from the lamina basis, the standard disposition flow
(`pending_human` for FAIL / MARGINAL) and the singular split.

- **Recovery.** The laminate is read from core data (`laminateOf`, `CadDocument.composites`; no import of the composites plugin). The pure math moved to `@lib/laminate`
  (`clt.ts`, `failure.ts`, `provenance.ts`, new `recover.ts`; `@aero` and `@cae` both import it). From the global `STRESS_TOP` / `STRESS_BOT` of the shell nodes
  (components [xx, yy, zz, xy, yz, zx], analysis stress unit) the in-plane stress is rotated into the ply frame (rosette 0-degree axis projected on the planar shell,
  `compositePlane`), converted to MPa, and mapped to strains at z = +-h/2 through the Qbar of the top and bottom plies; strain is linear through the thickness
  (Kirchhoff-Love), so every ply stress at its two surfaces follows from CLT (`recoverPlyStresses`, verified to reproduce a CLT solution to round-off). Plies are
  taken bottom to top along the shell element normal (reversed when the laminate stacks the other way), as in the deck writers.
- **Margin.** R = the lower of the max-stress and Tsai-Wu strength ratios (both reported, plus `plyCriterion`, `failureMode`, the ply stresses, F12\* with its default
  flag) over the group's nodes and the ply's two surfaces; MS = R / (FoS x extras) - 1 with the ULTIMATE factor of the case category (strengths are failure strengths:
  there is no yield check, and the `allowable` / `criterion` params do not apply to these rows). No stress in a ply gives `ms: null`.
- **Still refused.** A laminate whose lamina lacks any of Xt, Xc, Yt, Yc, S (no default exists), a non-planar shell, a rosette normal to the shell, a zoned laminate
  without a section (the deck refusals), or results without both fibre stresses leave the part out with `FEA_COMPOSITE_MARGINS_UNSUPPORTED` and the reason in the
  warning; the command refuses with the same code only when no other row exists.
- **Limits.** First-ply failure only, linear, in-plane stresses (no interlaminar / transverse-shear failure, no wrinkling or buckling), no hygrothermal state, no
  progressive failure. The section forces are not used; the fibre stresses are. Whether CalculiX writes the expanded composite shell stresses of the outer plies
  in the global frame for `*SHELL SECTION, COMPOSITE` is CONFIRMED with ccx 2.21 (SOLVER-VERIFY: [90/0/0/90] strip, top-fibre sigma_x / sigma_y in the global frame
  within 0.5 % / 1.2 % of CLT; the expansion is one layer of nodes per ply, so the outer-surface node carries the outer ply).
- **Tests.** `tests/unit/cae/plyMargins.test.ts` (+ `plyMarginsFixtures.ts`): recovery against CLT, rows against `strengthRatio` on the CLT truth, factors, FAIL
  / disposition, refusals and the skip reasons.

**SOLVER-VERIFY (2026-10-20): measured with the previous mesher + CalculiX 2.21 (conda-forge `calculix 2.21 h27aae45_3`) + pyNastran 1.4.1 on Windows 11**
(install record `docs/decisions/SV1-solver-toolchain-windows.md`). Every FE suite in `server/tests/` that needs only the mesher + ccx now runs (the native-kernel ones: see
that record). Findings, each with a test that runs when the tools are present:

| Item (was unverified)                                                    | Measured                                                                                                                                                                                                                                                                                                                                                                                                          | Consequence                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.dat` participation / effective-mass layout                             | six components per row (x, y, z, rx, ry, rz), mode number first; the effective-mass table ends with a `TOTAL` row; parsed as built                                                                                                                                                                                                                                                                                | fixture `ccx221_modal_cantilever.dat`, `tests/unit/cae/eigenChecks.test.ts`                                                                                                                                         |
| `TOTAL EFFECTIVE MASS`                                                   | it is the MODEL mass (rho V: 1.555e-4 t for a 200 x 10 x 10 steel bar), not the sum over the extracted modes                                                                                                                                                                                                                                                                                                      | **defect fixed**: the per-mode share is `fractionOfModelMass` (was `fractionOfExtractedSum`), summary "of the model mass"                                                                                           |
| `*FREQUENCY n, -1` (supportless modal)                                   | accepted; 6 rigid-body modes (<= 0.004 Hz), then the free-free bending pair at 1321.7 Hz (Euler-Bernoulli 1333 Hz, -0.8 %)                                                                                                                                                                                                                                                                                        | `server/tests/feaBucklingPreload.test.ts`                                                                                                                                                                           |
| Cantilever modal / Euler column                                          | f1 209.73 Hz (EB 209.5), P_cr factor 4.8025 x 1000 N (pi^2 E I / 4 L^2 = 4797.8 N)                                                                                                                                                                                                                                                                                                                                | as `feaEigen` (that suite also needs the native kernel)                                                                                                                                                             |
| Buckling preload + `*BUCKLE`                                             | 2000 N preload + 1000 N reference: factor 1.6008 = P_cr / 3000 N. The factor scales the WHOLE `*BUCKLE` step load; the preceding `*STATIC` stress is not a base state (same with NLGEOM, and a reference-only `*BUCKLE` load gives 4.80, ignoring the preload)                                                                                                                                                    | **defect fixed (semantics)**: `data.eigen.factorsMultiply = preload_and_reference`, summary "x (preload + reference)", `set_buckling_preload` description; a constant preload is NOT expressible with ccx `*BUCKLE` |
| Shell expansion mapping                                                  | ccx writes the .frd on the expanded nodes only (none of the 2D ids); the geometric top / bottom mapping finds them for S8 and composite S8R; plate cantilever tip 3.503 mm between plate and beam bounds (beam 3.571), top fibre +, bottom -, membrane about 0                                                                                                                                                    | `server/tests/feaShellSolve.test.ts`                                                                                                                                                                                |
| Shell pressure sign                                                      | a positive `P` moves the shell ALONG its element normal                                                                                                                                                                                                                                                                                                                                                           | **defect fixed**: label 1 (load from the +normal side) writes -p, label 2 +p (`decks/mechanical.ts`)                                                                                                                |
| `*HEADING` in the .frd                                                   | copied as the `1U` header record; `fea_import_results` of the solver's own .frd binds (no `FEA_RESULTS_UNBOUND`)                                                                                                                                                                                                                                                                                                  | `feaShellSolve`                                                                                                                                                                                                     |
| Composite S8R section                                                    | `*SHELL SECTION, COMPOSITE` with `*ELASTIC, TYPE=ENGINEERING CONSTANTS` and per-ply `*ORIENTATION` runs; [90/0/0/90] strip (E1 140, E2 10, G12 5 GPa, ply 0.25 mm), 1 N tip load, at x = 50: top sigma_x 5.6964 (CLT 5.694), sigma_y -0.2234 (CLT -0.226), u_z -2.3647 mm (CLT -2.371); stresses are in the GLOBAL frame (the 90-degree outer ply shows its transverse stress as sigma_x), one node layer per ply | the ply-failure margin assumption above holds                                                                                                                                                                       |
| Thermal suites (PHY-03), restrained / coupled thermo-mechanical (PHY-04) | pass unchanged                                                                                                                                                                                                                                                                                                                                                                                                    | `server/tests/feaThermal*.test.ts`, `feaThermomech*.test.ts`                                                                                                                                                        |
| pyNastran `read_bdf(xref=True)` round trip                               | passes (pyNastran 1.4.1)                                                                                                                                                                                                                                                                                                                                                                                          | `tests/unit/cae/bdfWriter.test.ts`                                                                                                                                                                                  |
| Harness / host on Windows                                                | the child-process environment allowlist was case-sensitive, so ccx ran without `Path` (DLLs not found) and Python without `SystemRoot`; the FE suites ran a bare `python3` / `ccx` instead of the probed tools                                                                                                                                                                                                    | **defects fixed** (`server/src/pythonExchange.ts`, `server/tests/feaTestSupport.ts`)                                                                                                                                |

With the native kernel (MinGW build, see the record): `feaEigen`, conformal bonding (`feaMeshBridge`, bimetal, NAFEMS T1) pass. Still not run here: Nastran itself
(PLOAD4 sign, PCOMP / MAT8 / CORD2R, OP2 from a real solver), ParaView on the VTU, defeaturing, and the face map (TR-FEA-32): its `faceQuery.distance` call
crashes the MinGW-built sidecar (`NATIVE_DIED`), so meshing fell back to the nearest-surface resolution; re-run on an MSVC or Linux kernel.

### 13.x Remote force (FEA-BL, 2026-12-02)

FUNCTIONAL_SPEC V1 "distributed couplings (RBE3-style) for remote loads": `add_fea_load` / `update_fea_load kind: 'force'` accept `referencePoint` (document units),
the point the force acts at; refused with `distribution: 'per_node'` (FEA_LOAD_INVALID); `referencePoint` is now checked as a finite Vec3 at load for every load kind.

- **Distribution.** A unit-weight RBE3: `F / n` on each target node plus the couple `(P - c) x F` (`c` = mean target node position) by the moment path
  (`loadDistribution.remoteForceForces` → `momentForces`). Resultant F; moment about any point equal to that of F at P. Like an RBE3 (its reference node must be held in all six dofs), the
  target needs at least 3 nodes that are not collinear whatever the offset (rank of sum(|d|² I - d dᵀ)); fewer or collinear nodes are refused (FEA_LOAD_INVALID) by both writers, and
  `add_fea_load` already asks for a face, an edge or three points. Not area-weighted (an RBE3 with unit weights is not); without `referencePoint` a force keeps the area-consistent split.
- **CalculiX.** Plain `*CLOAD` lines, no `*DISTRIBUTING COUPLING`: the ccx manual (2.11, `*DISTRIBUTING COUPLING`) defines it as one equation per direction
  `sum w_i u_i - (sum w) u_ref = 0`, which hands each node `w_i / sum w` of a force applied at the reference node (translational only, coordinates immaterial, "not more than
  maybe 50 nodes": a dense constraint row). With unit weights that is exactly `F / n` per node, so the nodal loads are the same load without the constraint row and without the node
  limit; the offset moment, which the keyword cannot carry, is the existing couple. The earlier deviation for moments (§13, part 1) stands for the same reason: the couple is the
  unit-weight RBE3 distribution.
- **Nastran BDF.** A reference GRID at P, an RBE3 over the target nodes and a FORCE card on that GRID (the moment's RBE3 writer, `card: 'FORCE'`).
- **Commands and files.** `update_fea_load clearReferencePoint: true` turns a remote force back into a force on its target. A file with a `referencePoint` on a pressure or
  gravity load, or on a `per_node` force, is refused at load. `check_analysis` warns FEA_REMOTE_LOAD_FIXED_ARM for a remote force in a buckling case or an NLGEOM
  nonlinear_static case: the nodal forces are fixed, so the lever arm does not turn with the structure and the offset adds no load stiffness (a real fitting or a rigid
  coupling would). The setup view and the result plots label the force with its point (`@ [x, y, z]`); the arrow is still drawn at the target.
- **Other consumers.** The 14 FLL relief balance takes the force at P; the voxel topology job refuses a remote force (TOP_SETUP_INVALID) and the compliance rebuild names it;
  mesh topology studies and the solved-reaction check read the deck's nodal forces (`caseLoads`), so they include it.
- **Verified on CalculiX 2.21** (`server/tests/feaRemoteForce.test.ts`, hand-built C3D10 cantilever 100 x 10 x 10 mm, 20 x 2 x 2 hexes split in 6 tets, clamped at x = 0,
  F = (0, 0, -100) N at 50 mm beyond the tip face): the per-node reactions balance F at P (sum RF = -F to 1e-3 N, sum x x RF = -P x F to 1e-5 relative); tip deflection
  -0.34833 mm vs Timoshenko with a rigid extension -0.35156 mm (-0.9 %), offset term alone (P at the face centre vs 50 mm beyond) -0.14900 vs F a L² / (2 EI) = -0.15000 mm (-0.7 %).
  Unit tests: `tests/unit/cae/remoteForce.test.ts`.

### 13.x Beam parts (FEA-BL, 2026-12-02)

FUNCTIONAL_SPEC FR-FEA-04 "`beam` is V2", V2 row "beams (CBAR/B32)": `set_part_idealization idealization: 'beam'` (MVP). The idealization is stored resolved:
`{ kind: 'beam', section, sectionFrom, axis, orientation }` (`sectionFrom`: `geometry` = section and 1-axis re-read from the part at mesh time, `given` = `beamSection` was passed and is kept; `section`: `rect {width, height}` | `circ {diameter}` | `pipe {outerDiameter, wallThickness}`, document units; `axis`: world unit
vector start to end; `orientation`: unit vector of the section local 1-axis, the `rect` width direction: a WORLD vector for `sectionFrom: geometry`, a vector in the part's LOCAL frame for `given`, so a given section turns with its part). The old placeholder `section: string` is gone (nothing used it).

- **What is a beam.** A box (axis = its longest side, or the side `beamAxis` names; two equal longest sides need `beamAxis`) or a cylinder (its axis). Axis, start and length are
  re-read from the entity at mesh time (a moved part moves its beam; one turned off its stored axis by more than 1 degree is FEA*BEAM_AXIS_INVALID). The section is read from the
  geometry (box: rect, the larger cross side is the 1-axis width unless `beamOrientation` names the other; cylinder: circ; `sectionFrom: geometry`) or given (`beamSection`,
  any kind on either solid; `sectionFrom: given`; its 1-axis is stored in the part's local frame, so it turns with the part). With `geometry` the section AND the 1-axis are recomputed from the entity at every mesh / deck / result read (the stored
  axis and 1-axis only pick the side), so a part turned about its axis or resized is followed (measured: below); a part that no longer fits (axis off by more than 1 degree,
  the stored axis now along a side shorter than 2 depths) is refused by name, "set it again". With `given` the section is kept and its 1-axis must stay normal to the axis.
  Refusals: §7.1 FEA_BEAM*\*. Static, modal and buckling (measured below); not nonlinear_static. **Several beam parts form a frame** (below) and no other idealization next to them
  (FEA_BEAM_MIXED_UNSUPPORTED): llull meshes beams itself and Netgen the rest, and the two meshes are not merged.
  **Named defaults (AF-31: llull's choices, not standard values).** Length >= 2 section depths (refused below: the St Venant end regions, about one depth each, would cover the
  part). Length / depth < 10 warns: the shear share of the tip deflection of a rectangular cantilever is delta_s / delta_b = E h^2 / (4 k G L^2) (Timoshenko), 0.78 (h / L)^2 for
  nu 0.3, k = 5 / 6: under 1 % from L / h = 10, 20 % at 2. End-face tolerance 1e-3 of the length, section reach factor 1.001
  (targets); .frd print tolerance 1e-5 relative to the coordinate, station tolerance 1e-3 of the spacing, section slack 1e-3 of the section size (results).
- **Mesh (no Netgen).** `fea_mesh` of an all-beam case does not start the mesher: `@cae/beam/mesh` builds a structured line along the axis, `ceil(length / globalSize)`
  elements (at least 1, at most 5000 per part), B32 (order 2, mid nodes) or B31 (order 1); circ / pipe sections are always B32 (ccx refuses B31 for them), said in the summary.
  Mesher `llull-beam` 1. Node ids from 1 along the parts, no face sets. Targets resolve to beam nodes: `facesNear` only on an END face (axial distance within 1e-3 L of an
  end) to the end node; `edgesNear`: the NEAREST EDGE of a rectangular section decides. Distance to the nearest long edge = hypot(halfU - |pu|, halfV - |pv|) in section coordinates; to the nearest end-face
  edge = hypot(axial distance to the nearer end, distance to the section outline). The nearer one wins: a long edge gives EVERY node of the line (the load or support is spread along
  the edge, as for solids), an end-face edge its end node; a gap within the end tolerance (1e-3 of the length) is FEA*TARGET_AMBIGUOUS (move the point). No tolerance on the corner, so
  6-digit coordinates of far or turned parts and given sections work, and a point 1 mm inside the root on the top face is the root edge, not the whole member. **A fixed support on a
  long-edge target clamps all 6 dofs on every node: the whole member is fixed, it is not "resting on a wall".** On a round section (circ / pipe) there is no long edge: an edgesNear point within the end tolerance of an end gives the end node, away from the ends it is refused (FEA_TARGET_UNRESOLVED, use `pointsNear`
  or the end rim); `pointsNear` and probes (`P*`, `N\_`) the nearest node by
Euclidean distance (the point must be within the section reach of the axis); a force or moment on the whole line is split with the consistent shape-function shares (B32 L/6, 4L/6, L/6; B31 L/2),
every other node target equally;
other face points, `intersectPlane` and entities that are not beams are FEA_TARGET_UNRESOLVED; refinements are ignored (warning). Mesh warning FEA_MESH_ADEQUACY when a beam has
  fewer than 2 elements (FR-FEA-09). The recorded summary counts B31 / B32 elements; the VTU export writes them as VTK line / quadratic-edge cells.
- **Deck.** `*ELEMENT, TYPE=B32|B31` (B32R for a pipe section: ccx 2.21 accepts PIPE only on B32R), `*BEAM SECTION, ELSET=, MATERIAL=, SECTION=RECT|CIRC|PIPE`, the dimension
  line and the 1-axis direction line (the section 2-axis is axis x 1-axis). Measured on ccx 2.21: RECT takes `width, height` (width along the direction line); **CIRC takes the
  DIAMETER** (the manual implies the radius: input 10 produced section nodes at radius 5 and the stiffness of d = 10), B31 is refused for CIRC (`gen3dfrom1d`); PIPE takes the
  outer RADIUS and the wall and expands to a square of the outer diameter (its corners lie at sqrt(2) outer radii). Rotational dofs: ccx expands a beam into 3D elements tied to
  the beam node by kinematic MPCs, so `*BOUNDARY` and `*CLOAD` on dofs 4-6 of the beam node work directly: `fixed` writes dofs 1-6, `pinned` 1-3, `displacement` accepts
  `rx ry rz` (as for shells), a `moment` load is written as `*CLOAD` on dofs 4-6 split equally over its nodes (no couple of forces). Not built for beams: `pressure`
  (FEA_LOAD_INVALID), `symmetry` (FEA_CONSTRAINT_INVALID), partial-length line loads (a per-length load covers the whole part). Gravity and inertial loads work (element body force).
- **Results.** ccx writes the `.frd` on the expanded nodes only (new numbers; the beam nodes are absent): `@cae/beam/results` (`mapBeamResults`, chained after `mapShellResults`
  in the `mapShellResults` hook) assigns every non-mesh .frd node to the beam node it sits on (nearest station over all parts: in its section plane, inside the real section outline in
  the part's 1 / 2 axes, a pipe its outer square; tolerances include the .frd print error, 6 significant digits, relative to the coordinate, so a beam 20 m from the origin maps)
  and gives the mesh node the MEAN of every
  field (displacement: the axis translation) and, for STRESS, the tensor of the expanded node with the largest von Mises (the peak section stress, no fibre split).
  `analysis_report`, probes (`u_*`, `von_mises`, `s_*`), modal frequencies and mode shapes read these. NOT supported: section rotations as a result, stress at
  a chosen fibre, ply / margin checks on beams. Section forces / moments: the next bullet. Peak stress right at a clamp is raised by the constraint (6 % at 1.5 section depths in the run below).
- **Frames (FEA-BL follow-up, built).** Several beam parts in one analysis. `@cae/beam/joints`: the joint tolerance is **1e-3 of the smallest section depth of the analysis** (named default,
  AF-31; 0.02 mm for 20 mm sections), stated in the `fea_mesh` summary and `data.notes` together with every joint (node id, position in document units, parts) and the structure count. An END node of a part
  that lies within the tolerance of an end node of another part is merged into one mesh node (a rigid joint: CalculiX ties the 3D expansion of every beam to its node by kinematic MPCs, so all 6 dofs are
  shared; measured below). **T-joints are built by splitting**: where an end of one part lies within the tolerance of the INTERIOR of another (axial position more than the tolerance from both its ends), the
  other part is meshed as segments split at that point (each segment `ceil(segment length / globalSize)` elements, so the node is an element boundary) and the end node is shared. Interior nodes never merge,
  so parallel bars 5 mm apart stay separate; two parts that merely cross mid-span (no end at the crossing) are NOT joined. **Laps are refused:** an end that lies inside a collinear part (axes within 5 degrees, the end inside its length) would be exact-joined and count the overlap's stiffness twice, so it is `FEA_BEAM_LAP_UNSUPPORTED` (trim the members to meet end to end). Node ids
  run from 1 over the parts in analysis order, a joint node keeps the id of the first part that created it. **Contact joints (centre-line modelling).** An end that is not within the tolerance of another part's axis but lies INSIDE the section outline of a non-parallel part (its projection on that axis within the part's length; rect: half sides plus the tolerance, round: radius) is moved onto that axis (the nearest such part). **Which end moves:** a pair is joined once; where the ends of both parts lie inside each other's outline, the end nearer the other part's axis moves, on a tie (within the joint tolerance) the SHORTER member, then the earlier part, so a long root member stays straight and joined there as an end joint or a T-split. This is how abutting boxes are modelled: the member LENGTH changes by the move (an arm touching a column face 10 mm from its axis becomes 10 mm longer), a lateral miss turns the member (refused above 5 degrees); every move is stated in the `fea_mesh` notes with the offset and the length before / after. Parallel members (axes within 5 degrees) are never contact-joined or near-missed. The section 1-axis of a tilted member is made exactly normal to its mesh axis (`beam/axis.ts`) for target resolution, the deck's direction line and the result mapper alike (the mapper previously used the stored 1-axis and dropped the +1-axis corner nodes beyond its 1e-3 slack, leaking section twist into the axis displacement: u_y -0.36 mm instead of 0.0055 mm for a 1 mm miss). A target on the original end face of a moved end still finds its end node. **Near miss:** a non-parallel end within one section depth (of either member) of another part, or an end-to-end gap of near-collinear members (axes within 5 degrees and within one depth of each other, the end beyond the other's end) under one depth, that neither joins by tolerance nor by contact and whose pair is not joined, is reported with the gap and both points: as a `FEA_BEAM_JOINT_NEAR_MISS` WARNING (mesh warnings and summary) when every structure is fully held by its own supports (the parts are then solved as separate structures), as a REFUSAL (same code) when the structure it belongs to would float. **Separate structures:** parts that share no node are separate structures. FEA_BEAM_STRUCTURE_FLOATING: every structure must have its 6 rigid-body modes removed by the constraints (rank 6 of the constrained dofs of its nodes written as equations on translation + rotation about its centroid: fixed 1-6, pinned 1-3, displacement its dofs; symmetry constrains nothing on beams), static, buckling AND modal, the message names the free translations and rotation axes and, for a free rotation, how to restrain it (a member pinned at both ends still turns about its own axis: `rx: 0` displacement support at one end, or fix one end). Skipped only when no constraint has nodes (the deck refuses static: FEA_NO_CONSTRAINTS; a fully free model stays allowed, e.g. modal) and for free-body (inertia relief) supports. A joint made of ccx's MPC knot makes a member split at a T-joint about 1 % stiffer than the same bar unsplit (0.4552 vs 0.4598 mm, same element size). Result mapping: the .frd carries one block of expanded nodes per beam node; `mapBeamResults` reads each part's
  ordered node chain from its elements (non-uniform stations after a split), finds the nearest station by binary search with the station tolerance of the smallest spacing, and keeps the nearest-station-over-all-parts
  rule, so joints (all parts claim their end sections for the same node) do not break it. Joints of members with different sections and orientations were run on ccx 2.21 (rows below): no defect found in the expansion knot, the mapper or the forces. Limitation: an expanded node of one part that lies, within the tolerances, in the section plane and outline of ANOTHER part's
  neighbouring station is assigned to the nearer station node; it needs a station spacing about equal to the other part's half section, which none of the measured frames has.
- **Per-length line load.** `add_fea_load` / `update_fea_load` with `kind: force`, `distribution: 'per_length'` on a beam part: `vector` = force per unit length (case unit system: N/mm for N-mm-t-s) over the WHOLE
  part named by `target.entityId` (the target needs one point on that beam, refused at mesh time when it is not on it; it only selects the part), written as `*CLOAD` nodal forces = vector x tributary length of each node (B32 L/6, 4L/6, L/6 per element,
  B31 L/2; `beam/lineLoad.ts` `beamNodeLengths`), including joint and split nodes; total = vector x part length. Refused by name: a part that is not a beam (FEA_LOAD_INVALID, at set time and at deck time), a
  `referencePoint`. Not built: a load over part of a part (use `edgesNear` / `pointsNear` with the equal or consistent split above).
- **Remote forces** (`referencePoint`) on a beam are FEA_LOAD_INVALID (move the force to the end node).
- **Section forces and moments (FEA-BL follow-up, built; `fea_beam_forces`, `@cae/beam/sectionForces`, `sectionRule`).** Per beam element and per end: N (tension +), V1 / V2 (along the section 1 / 2 axes), T (about the beam axis),
  M1 / M2 (about the 1 / 2 axes), as the +axis side exerts them on the other side about the centroid (cantilever fixed at x = 0, tip load P along +1: V1 = +P, M2 = +P (L - x)); analysis force and force x length units; the world
  frame of each part (axis, 1-axis, 2-axis) is returned so a joint can be balanced in global axes. **Measured on ccx 2.21 what works:** `*EL FILE` / `*EL PRINT` have no beam section-force key (the beam is expanded to 3D, nothing of
  the beam is printed); `*SECTION PRINT` needs a surface of the expansion, whose elements and faces have no user-visible numbers; the nodal `.frd` STRESS of the expansion cannot be integrated either (the extrapolated shear at a
  node is 3 x the true one: 4.2 against 1.25 MPa). **What is built:** the static deck prints `*EL PRINT, ELSET=<part>` `S, COORD` (stress tensor and global position of every integration point, rect / circ parts only) and at solve time
  (`fea_solve`, `@cae/beam/sectionMeans` `extractBeamSections`) the stresses are integrated over the section at each Gauss station of each element with the weights of the expansion's own isoparametric
  section (rect: the rectangle; circ: the 8-node element on the circle, its area 1.18 % under the circle's, so the circ N matches the stiffness ccx used; B31 rect 2 x 2 points, B32 3 x 3). The values at the
  Gauss stations oscillate about the beam value (one 3D element across the section: V1 reads 1454 / 432 / 1454 N for P = 1000 N at the three stations of one element), but their Gauss-weighted mean along the
  element is the element-mean value. **Only the element means (6 numbers per element and result step) are stored, as `FeResultsArtifact.beamSections`; the raw tables (27 points x 2 tables per B32 element per
  load case) are removed from the stored `dat`** (a 5000-element beam analysis would otherwise store ~270k rows per load case). The end values follow at READ time (`fea_beam_forces`, `beam/forceEnds`,
  `beam/elementLoads`) by statics from the mean and the loads known inside each element: along an element dF/dt = -q and F jumps by -P at a point force, dM/dt = (0, V2, -V1) and M jumps by -M at a point moment;
  the loads are the deck's own (`caseLoads`: nodal forces and moments by node, the gravity / linear inertial field, rho A g with A the area of the expansion's section, on every element, and per-length line loads, which the deck lumps
  on the nodes (L/6, 4L/6, L/6) but which are taken out of the nodal loads and applied as a distributed load of their part on every element, so V does not jump at the nodes). A force or moment on a B32 MID node (pointsNear / probe targets snap to the nearest node, mid nodes included) is inside its element: N, V, T jump there and the ends are exact. A mid node HELD by a support
  has an unknown reaction: that element's ends are the mean with the slope and carry `endsUnreliable` (also in the summary and `data.unreliableElements`); so does every element of a case with centrifugal /
  angular inertial terms. Accuracy against statics (`server/tests/feaBeamForces.test.ts`, box 500 x 20 x 40, 16 elements, B32 and B31, both bending planes, axial, torque, tip moment, circ d = 30), worst
  component over all element ends, forces as a fraction of the force scale (P, q L, T / L) and moments of the moment scale (P L, q L^2, T) separately: uniform members 1e-7 to 1.4e-6 (tip elements included; the .dat prints 7 digits); **FP** 1000 N on the mid node at x = 265.625 (inside element 250 - 281.25):
  1.2e-7 (V1 -1000 / 0, M2 -15 625 / 0 at the element's ends; the mean alone gave -500 / -500 and a wrong-sign moment); **FG** gravity 9810 mm/s2: 5.7e-8 (root V1 30.6 = rho g A L, tip 0; the mean-only ends gave 29.65 and
  -0.96); **FQ** per-length 1 N/mm: 1.4e-7 (root V1 500, M2 -125 000, tip 0; with the nodal lumping as point loads the root read 494.8 and V stepped by qL/6 at every node). L-frame (column 400, arm 300, 20 x 20, P = 1000 N): column N = -P, M = P B, arm V = P, M = P (B - x), and the joint's end
  forces / moments of the two parts agree in global axes to 4e-6 (P B = 300 000 N.mm). Pipe parts are NOT available (the expansion of B32R writes 16 points per element at the square's Gauss points and its bending
  stresses are not a section field: a pipe with M = 473 584 N.mm read -146 / -104 MPa where M c / I gives 91 / 77), listed under `skipped` with the reason; results solved before this version stored the sections say so
  (`FEA_BEAM_FORCES_UNAVAILABLE`, re-run `fea_solve`). Modal / buckling cases print nothing.
- **Nastran BDF (FEA-BL follow-up, built).** B31 beams (mesh order 1, rect sections) write `CBAR eid pid ga gb x1 x2 x3` (v = the section 1-axis in global axes: element y = 1-axis, element z = 2-axis) and one `PBAR pid mid A I1 I2 J`
  per part with the four stress-recovery points and K1 = K2 = 5/6 (`decks/bdf/beam.ts`); `GRID`, `SPC1` (fixed = 123456, pinned = 123), `FORCE`, `MOMENT` (applied on the beam node directly, no RBE3, split as the inp writer
  does) and the per-length line load (vector x tributary length) as for the other parts, `FORCE(SORT1,REAL) = ALL` is added to the output requests (CBAR section forces). **PBAR, not PBARL**: A = w h, I1 = h w^3 / 12,
  I2 = w h^3 / 12 (I1 = integral of y^2 dA, plane 1 = the element x-y plane), J by the rectangle series with 16 odd terms (square 0.1406 a^4, 2e-7 truncation) follow from definitions, whereas PBARL BAR needs the knowledge of which of DIM1 / DIM2 Nastran lays
  along the element y axis, which could not be checked here. B32 stays refused by name (FEA_BDF_UNSUPPORTED, "CBAR / PBAR": the mid node has no CBAR form); circ and pipe sections are always meshed B32 (ccx refuses CIRC on B31 and
  PIPE needs B32R), so PBARL ROD / TUBE are never reached and not written. Symmetry supports and remote forces on beams are refused as in the inp deck. **NOT validated:** no Nastran solver exists on this machine and no
  Nastran-format reader in the repo (the optional pyNastran `read_bdf` check in `bdfWriter.test.ts` was extended with a beam case but pyNastran is not installed here, so it did not run); the cards are checked by an independent
  fixed-field parser in `tests/unit/cae/beamBdf.test.ts` (A, I1, I2, J, orientation, ids, loads) and the numbers by closed forms; the I1 / I2 / orientation convention, the J series and a Nastran solve of the deck are unchecked.
- **Measured on CalculiX 2.21** (`server/tests/feaBeam.test.ts`, no Netgen involved; steel E 210 GPa, nu 0.3, rho 7800 kg/m^3; box 500 x 20 x 40 mm, 16 elements of
  31.25 mm, root clamped, 1000 N at the tip; `hand_check cantilever` = Euler-Bernoulli + Timoshenko shear, `cantilever_frequency` = Euler-Bernoulli):

  | Case                                                                                                                                                                                                               | FE                                | Closed form                                                                                               | Difference                                                                                                                                                                                       |
  | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | B32 tip deflection, bending in the 20 mm direction (VC-FEA-10 form)                                                                                                                                                | 7.36196 mm                        | 7.44976 mm (EB 7.44048)                                                                                   | -1.18 %                                                                                                                                                                                          |
  | B32 tip deflection, bending in the 40 mm direction                                                                                                                                                                 | 1.85686 mm                        | 1.8694 mm                                                                                                 | -0.67 %                                                                                                                                                                                          |
  | B31 (order 1), both planes                                                                                                                                                                                         | 7.43881 / 1.86579 mm              | 7.44976 / 1.8694 mm                                                                                       | -0.15 % / -0.19 %                                                                                                                                                                                |
  | B32 first bending frequency, weak / strong axis                                                                                                                                                                    | 67.503 / 134.047 Hz               | 67.055 / 134.11 Hz                                                                                        | +0.67 % / -0.05 %                                                                                                                                                                                |
  | B31 first bending frequency, weak / strong axis                                                                                                                                                                    | 67.039 / 133.644 Hz               | 67.055 / 134.11 Hz                                                                                        | -0.02 % / -0.35 %                                                                                                                                                                                |
  | tip moment 1e5 N.mm (dofs 4-6 load), B32                                                                                                                                                                           | 2.21497 mm                        | M L^2 / (2 E I) = 2.23214 mm                                                                              | -0.77 %                                                                                                                                                                                          |
  | outer-fibre stress at mid-span (probe von_mises), B32                                                                                                                                                              | 93.883 MPa                        | M c / I = 93.75 MPa                                                                                       | +0.14 %                                                                                                                                                                                          |
  | edge load 1000 N on a long edge (line load), B32                                                                                                                                                                   | 2.74995 mm                        | P L^3 / (8 E I) + shear = 2.79482 mm                                                                      | -1.61 %                                                                                                                                                                                          |
  | self weight (gravity 9810 mm/s^2), B32                                                                                                                                                                             | 0.08421 mm                        | w L^4 / (8 E I) = 0.08540 mm                                                                              | -1.40 %                                                                                                                                                                                          |
  | L-frame, rigid joint (`feaBeamFrame.test.ts`): column 400 clamped + arm 300, sections 20 x 20, 1000 N at the arm tip, B32 25 mm                                                                                    | 15.9550 mm                        | P B^3 / (3 E I) + P B^2 H / (E I) + P H / (E A) + P B / (k G A) = 16.0873 mm (Castigliano / unit load)    | -0.82 %                                                                                                                                                                                          |
  | T-joint: stem 400 clamped under the mid-span of a 600 bar (split at the joint), 1000 N at one bar end                                                                                                              | 15.9550 mm                        | the same closed form (the unloaded arm only follows the joint rotation)                                   | -0.82 % (identical to the L-frame)                                                                                                                                                               |
  | abutting boxes (arm face on the column side, joined by contact, arm moved 10 mm)                                                                                                                                   | 15.9550 mm                        | the centre-line L-frame closed form above, 16.0873 mm                                                     | -0.82 %                                                                                                                                                                                          |
  | arm missing the column axis by 1 mm (contact join), L-frame                                                                                                                                                        | 15.9593 mm                        | 16.0873 mm                                                                                                | -0.80 %                                                                                                                                                                                          |
  | tilted member (contact join, 1 / 15 mm miss along the 1-axis), twisted by the arm: transverse u_y at mid-length                                                                                                    | 0.005507 / 0.082641 mm            | M (L/2)^2 / (2 E I), M = P arm sin(tilt) = 0.005580 / 0.083668 mm                                         | -1.3 % / -1.2 % (was -0.3602 / -0.2832 mm with the stored 1-axis)                                                                                                                                |
  | modal L-frame, 1 mm miss vs aligned (no rigid-body modes), first 3 frequencies                                                                                                                                     | 43.409 / 44.666 / 116.87 Hz       | aligned frame 43.416 / 44.674 / 116.88 Hz                                                                 | -0.02 % / -0.02 % / -0.01 %                                                                                                                                                                      |
  | portal frame: two clamped columns 400, beam 400, rigid joints, 1000 N sway load                                                                                                                                    | 1.34633 mm                        | F H^3 (4 + 6k) / (24 E I (1 + 6k)) + F H / (2 k G A), k = (I/B)/(I/H) = 1 (slope deflection) = 1.36797 mm | -1.58 %                                                                                                                                                                                          |
  | **Joined members of different sections / orientations** (`feaBeamMixedFrame.test.ts`, B32 25 mm, P = 1000 N, H = 400, B = 300, bending about y; unit-load closed form with each member's own I and A)              |                                   |                                                                                                           |                                                                                                                                                                                                  |
  | L-frame, column 20 x 40 (x x y, weak about y), arm 20 x 20                                                                                                                                                         | 9.5463 mm                         | 9.6564 mm                                                                                                 | -1.14 %                                                                                                                                                                                          |
  | L-frame, column turned (40 x 20, strong), arm 20 x 20                                                                                                                                                              | 4.7748 mm                         | 4.8350 mm                                                                                                 | -1.24 %                                                                                                                                                                                          |
  | L-frame, column 20 x 20, arm 20 wide x 40 deep / the arm turned 90 degrees (40 wide x 20 deep)                                                                                                                     | 13.1813 / 14.3597 mm              | 13.2693 / 14.4746 mm                                                                                      | -0.66 % / -0.79 %                                                                                                                                                                                |
  | L-frame, column 40 x 20, arm turned (40 x 20)                                                                                                                                                                      | 3.1794 mm                         | 3.2222 mm                                                                                                 | -1.33 %                                                                                                                                                                                          |
  | rect column 20 x 40 joined to a circ arm d = 24 / circ column d = 30 joined to a rect arm 20 x 20 (I = pi d^4 / 64, A = pi d^2 / 4)                                                                                | 8.9805 / 7.4719 mm                | 9.0723 / 7.5396 mm                                                                                        | -1.01 % / -0.90 %                                                                                                                                                                                |
  | portal, columns 20 x 20, H = B = 400, sway 1000 N; beam 20 x 20 (k = 1, control) / 20 wide x 40 deep (k = 8) / 40 wide x 20 deep (k = 2); closed form = slope deflection + shear + overturning 2 F H^3 / (E A B^2) | 1.3463 / 1.0019 / 1.1583 mm       | 1.3775 / 1.0276 / 1.1891 mm                                                                               | -2.26 % / -2.51 % / -2.59 % (at 10 mm elements -0.90 % / -1.40 % / -1.57 %: mesh convergence of the one-element-across-the-section expansion, the same with equal sections)                      |
  | joint balance, L-frame column 20 x 40 + arm 20 x 20 (`fea_beam_forces`, global axes)                                                                                                                               | force 1.9e-6 P, moment 3.8e-6 P B | 0                                                                                                         | column N = -P and M = P B within 2e-3                                                                                                                                                            |
  | joint of three members (column, arm 300, arm 250 turned) clamped far away, external moment 1e5 N.mm about y on the joint: sum of member moments + load                                                             | 1e-14 .. 2.8e-6 of M              | 0                                                                                                         | shares of M 0.306 / 0.204 / 0.490 (rect column 20 x 40) vs 0.308 / 0.204 / 0.488 (4 E I / L, Timoshenko); circ column d = 30: 0.199 / 0.690 / 0.110 vs 0.200 / 0.693 / 0.107 (within 0.4 % of M) |

  | cantilever 500 x 20 x 40 under a per-length load w = 2 N/mm, B32 / B31, 16 elements | 2.74995 / 2.79298 mm | w L^4 / (8 E I) + w L^2 / (2 k G A) = 2.79482 mm | -1.61 % / -0.07 % |
  | the same beam simply supported (pins, one end also ux and rx), mid-span | 0.291997 mm | 5 w L^4 / (384 E I) + w L^2 / (8 k G A) = 0.291804 mm | +0.07 % |
  | fixed-free column 300 x 10 x 10, buckling factor x 1000 N, B32 / B31 | 4818.46 / 4798.24 N | `hand_check euler_column` 4797.72 N | +0.43 % / +0.01 % |
  | same cantilever at x = 20 000 mm (.frd 6 digits) | 7.36196 mm | 7.44976 mm | -1.18 % (identical to the origin run) |
  | part turned 90 degrees about its axis AFTER idealizing (section re-read) | 1.85686 mm | 1.8694 mm | -0.67 % (the frozen section gave -7.362 mm, 4x too soft) |
  | cylinder d = 20, L = 400, 1000 N (circ, B32) | 12.8828 mm | 12.9345 mm | -0.40 % |
  | pipe 20 x 2 (B32R) on the same cylinder | 21.7895 mm | 21.9080 mm | -0.54 % |

  All inside the functional spec's AC-1 (2 %) and AC-2 (1 %). The accuracy depends on the element count more than on the order: a scratch run of a 1 m cantilever (0.1 x 0.05 m)
  gave B32 -13 % (2 elements), -5.0 % (4), -2.3 % (8), -1.0 % (16), -0.6 % (64) against Euler-Bernoulli, B31 -1.9 % (4), -0.2 % (16): ccx expands B32 into C3D20 with ONE
  element across the section, which converges slowly with the element length; B31 (C3D8I) is closer at equal count (B31R, reduced integration, hourglasses: not written). Hence
  the adequacy warning at 2 elements is a floor, not a promise: use at least 8 - 16 elements per span for 2 % on B32, or mesh order 1 for a rectangular section.

- **Files.** `packages/domain-cae/src/beam/{geometry,section,idealize,mesh,joints,structure,deck,results,lineLoad}.ts`, `server/src/fea/beamMesh.ts`; tests `tests/unit/cae/beam{Setup,Mesh}.test.ts`,
  `server/tests/feaBeam.test.ts`, `server/tests/feaBeamFrame.test.ts`, `server/tests/feaBeamMixedFrame.test.ts` (members of different sections / orientations, rect-circ, joint balance), `tests/unit/cae/beamFrames.test.ts` (the server tests are skipped without CalculiX); section forces `beam/{sectionMeans,sectionForces,forceEnds,elementLoads,sectionRule}.ts`, `commands/beamForces.ts`, `server/tests/feaBeamForces.test.ts`, `tests/unit/cae/beamForces.test.ts`; BDF `decks/bdf/beam.ts`, `tests/unit/cae/beamBdf.test.ts`.
