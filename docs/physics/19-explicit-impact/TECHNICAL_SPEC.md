# PHY-19: High strain rate, impact and explicit dynamics (external solver hand-off) — technical specification

Gap id **EXP** · status: specification; RS-8a built 2026-10-19 (§13) · written 2026-10-15 · functional spec: [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md)
· validation: [`validation/README.md`](validation/README.md) · sources: [`validation/sources.md`](validation/sources.md)

Placement follows [`../README.md`](../README.md) §6.2 and is a **proposal** pending decision §5.1 there. The
Johnson–Cook (and EOS) **law definitions** live in PHY-02 (`model/materialModel.ts`); this pack references them by
name and owns the explicit analysis, the deck writer, the run transport and the result reader.

## 1. Current state in llull

### 1.1 Today's code (verified 2026-10-15)

| Area | What exists | Path | Limit |
| ---- | ----------- | ---- | ----- |
| Material | `Material { name, density, color, metalness, roughness, finish? }` | `packages/core/src/model/types.ts` | no elastic, plastic or rate data |
| Analyses | none; packages `core`, `domain-aec`, `kernel-manifold`, `kernel-occt`, `mcp` | `packages/` | — |
| Motion | kinematic joints, drives, `motion_study` (no forces, no deformation) | `packages/core/src/commands/motion/` | rigid kinematics only |
| Child processes | tracked children killed on shutdown | `server/src/childProcesses.ts` | reusable for the solver run |
| Python bridge | one short-lived CPython per request, timeout, queue of 2 | `server/src/pythonExchange.ts`, `server/python/llull_bridge.py` | PyDyna check could run here (CI only) |
| MCP toolsets | `core, 2d, 3d, measure, parametric, assembly, exchange, building, civil` | `packages/mcp/src/toolsets.ts` | `analysis` added by 05 |

A case-insensitive grep of `packages/`, `server/src`, `src/` (`*.ts`) for `radioss`, `johnson-cook`, `explicit dynamics`
finds no capability.

### 1.2 Baseline assumed

| From | Used here |
| ---- | --------- |
| 05 FEA (`@cae`) | `AnalysisModel` / `AnalysisCase`, `FeaTarget` (`facesNear` …), idealizations, `MeshControls` (Netgen, `hex_dominant`), probes, the artifact store and its trust model (`record_*` validated against `ctx.feaArtifacts`), `compute_margins` / `dispose_margin` (human gate), `check_analysis`, `FEA_*` codes |
| 08 MAT | `MaterialRecord`, `Provenance`, `Basis`, private libraries |
| PHY-02 | `MaterialModel` kinds referenced by name: `elastic_iso`, `johnson_cook` (A, B, n, C, ε̇0, m, Tm, Tr, valid ranges; optional failure D1–D5), requested addition `hydrodynamic_eos` (V1) |
| PHY-05 | `nonlinear_static` (not required, shares the J–C law) |
| PHY-00 | benchmark runner |

## 2. Target architecture

> **Placement erratum (coordinator, 2026-10-15).** `.dependency-cruiser.cjs` rule `plugins-and-kernels-depend-on-core-only` forbids `packages/domain-physics` importing `@cae` (or any other package). Wherever this spec says `@phys` imports or extends `@cae`, read: the plugin registers its analysis type, deck fragments and result readers through the **core analysis extension port** proposed in [`../03-thermal-analysis/TECHNICAL_SPEC.md`](../03-thermal-analysis/TECHNICAL_SPEC.md) §2; fallback: the discipline lives inside the 05 FEA package. Decision pending in [`../README.md`](../README.md) §5.


```
src/ui (explicit panel, energy chart, eps_p overlay)      server/ (transports: export_explicit_deck, explicit_run, explicit_import_results)
        │ dispatch                                           │ spawns: user-installed OpenCourant starter + engine, th_to_csv, anim_to_vtk
        ▼                                                    ▼
src/app  installDefaultPlugins() + physics explicit plugin
        ▼
packages/domain-physics/src (@phys) ── CadPlugin "physics-explicit", toolset "analysis"
   explicit/commands/   set_explicit_controls, set_initial_velocity, add_rigid_wall, delete_analysis_item, add_imposed_motion,
                        add_contact (V1), add_time_history, record_explicit_results, hand_check,
                        analysis_report, explicit_energy_check, check_explicit
   explicit/decks/      radStarterWriter.ts, radEngineWriter.ts, kWriter.ts (COULD)       (pure: model + mesh → text)
   explicit/results/    listingReader.ts, thCsvReader.ts, vtkLegacyReader.ts, energy.ts  (pure)
   explicit/quick.ts    wave speeds, CFL, mass scaling, bar impact, Taylor, J-C, scenarios (mirrors the generator)
        ▼ (public APIs, L10)
@cae (05) + packages/core/src/model/analysis.ts  (AnalysisType 'explicit_dynamics'; ExplicitSpec data type; FeSolver 'opencourant' | 'ls_dyna')
```

**Laws respected.** L1: set-up is commands; export / run / import are transports like 05's, feeding back through the
validated `record_explicit_results`. L2: `@phys` has no process or file access. L3: pure. L4: the explicit spec is part
of the `analysis` slice; fields and histories live in the 05 artifact store, the document keeps bounded summaries and
hashes. L5: zod schemas, toolset `analysis`. L6: the server forwards and spawns; deck writing and parsing are pure
functions in `@phys`. L8: steps recorded; results go stale on any input change (the 05 input hash gains the explicit
spec, ICs/BCs and laws). L9: no kernel use beyond 05 targeting. L10: plugin; core gets data types only.

**External solver policy.** OpenCourant is **not bundled** in MVP (AGPL-3.0 plus a binary `hm_reader` dependency of
unclear redistribution status, [R1]); the user installs a release or a container and sets `LLULL_OPENCOURANT`
(directory) or `LLULL_OPENCOURANT_CONTAINER` (image reference). llull never links, patches or redistributes it.
Long term (V1 / V2), decision RS1 step RS-8 adds a llull-owned explicit solver that removes this non-bundled problem for
the cases it covers; the hand-off stays the MVP path and the cross-check (§2.2).

### 2.1 Technical requirements

| Id | Pri | Requirement |
| -- | --- | ----------- |
| TR-EXP-01 | MUST | `AnalysisType` gains **`explicit_dynamics`**; `FeSolver` gains **`opencourant`** (MVP) and **`ls_dyna`** (export only, COULD). `AnalysisCase` gains optional `explicit?: ExplicitSpec`. Optional fields: rides the aerospace v3 envelope, no migration. |
| TR-EXP-02 | MUST | Plugin `physics-explicit` (`toolset: 'analysis'`); `document.validate` checks the spec (finite, units parse, end time > 0, intervals ≤ end time, rigid-wall normal non-zero, added-mass limit present when mass scaling is on). |
| TR-EXP-10 | MUST | `radStarterWriter` writes `<Run>_0000.rad`: `#RADIOSS STARTER`, `/BEGIN` (run name, input version, unit lines from the analysis unit system: `Mg mm s` for N-mm-t-s, `kg m s` for N-m-kg-s; other systems refused `EXP_UNITS_UNSUPPORTED`), `/TITLE`, `/NODE`, elements (`/BRICK`, `/TETRA4`, `/TETRA10`, `/SHELL`, `/SH3N`), `/PART`, `/PROP/…`, `/MAT/…` (elastic or `/MAT/PLAS_JOHNS`), `/FAIL/JOHNSON`, `/GRNOD`, `/INIVEL`, `/GRAV`, `/IMPVEL`, `/BCS`, `/RWALL/PLANE`, `/TH/NODE`, `/TH/RWALL`, `/TH/PART`, `/END`. Card layouts follow the pinned `hm_cfg_files` versions recorded in `solver_format_reference.json`. |
| TR-EXP-11 | MUST | `radEngineWriter` writes `<Run>_0001.rad`: `/RUN/<Run>/1` + end time, `/TFILE` + history interval, `/ANIM/DT` + start / interval, `/ANIM/ELEM/VONM`, `/ANIM/ELEM/EPSP`, `/TH/TITLE` (so `th_to_csv` can derive forces [R2]), `/PRINT`, `/VERS`, time-step and mass-scaling control cards (exact card names pinned at M2 from the cfg / manual; open question §11 Q4). |
| TR-EXP-12 | MUST | Writers are byte-deterministic (fixed number format, sorted ids, `\n` line ends); header comments carry the llull version, analysis id, input hash and mesh hash. |
| TR-EXP-13 | COULD | `kWriter` (LS-DYNA keyword) for `*KEYWORD`, `*NODE`, `*ELEMENT_SOLID`, `*PART`, `*SECTION_SOLID`, `*MAT_ELASTIC`, `*MAT_JOHNSON_COOK`, `*EOS_*`, `*INITIAL_VELOCITY`, `*RIGIDWALL_PLANAR`, `*LOAD_BODY_Z`, `*CONTROL_TERMINATION`, `*DATABASE_*`; verified by parsing with PyDyna in CI [R8]. |
| TR-EXP-20 | MUST | J–C strength view from PHY-02; rate term uses max(ε̇/ε̇0, 1) (no softening below the reference rate), matching VC-EXP-20.c; the writer maps fields to `/MAT/PLAS_JOHNS` (a, b, n, c, EPS_DOT_0, m, T_melt, T_r) [R7]. |
| TR-EXP-21 | MUST | J–C failure view → `/FAIL/JOHNSON` (D1–D5, EPSILON_DOT_0, IFAIL_SH, IFAIL_SO); llull's own damage arithmetic (quick check) is linear accumulation D = Σ Δε/ε_f. |
| TR-EXP-30 | MUST | Quick check wave speeds and CFL: c0 = √(E/ρ), cd = √(E(1−ν)/((1+ν)(1−2ν)ρ)), dt = L_e/cd; L_e per element from the mesh artifact (shortest edge for tets in MVP; open question §11 Q5 on the solver's definition). |
| TR-EXP-31 | MUST | Mass-scaling estimate: per element ρ' = M dt_target²/L_e² with M = E(1−ν)/((1+ν)(1−2ν)); added mass = Σ max(ρ' − ρ, 0) V_e; reported before export and compared with the listing's `MASS ADDED` after the run. |
| TR-EXP-32 | MUST | Bar impact: σ = ρc0v (rigid wall), ρc0v/2 (identical bars), t_c = 2L/c0, v_y = σ_y/(ρc0). |
| TR-EXP-33 | MUST | Taylor estimate σ_d = ρv²(L0 − X)/(2(L0 − L1) ln(L0/X)) as a reported quick check (form grade B [R10]); refuses X ≥ L1 or L1 ≥ L0. |
| TR-EXP-34 | MUST | Scenario arithmetic: KE = ½mv², impulse = mv (normal, no rebound), v = √(2gh), t = √(2h/g), g = 9.80665 m/s², lb = 0.45359237 kg. |
| TR-EXP-40 | MUST | `energy.ts`: error = (E_kin + E_int + E_hg + E_contact − E_kin0 − W_ext)/(E_kin0 + W_ext); hourglass ratio E_hg/E_int; contact ratio E_contact/E_int; added-mass ratio M_added/M0; each with the threshold used and its provenance. |
| TR-EXP-41 | MUST | `listingReader.ts`: parses the cycle table (`CYCLE TIME TIME-STEP ELEMENT … ERROR I-ENERGY K-ENERGY T K-ENERGY R EXT-WORK MAS.ERR TOTAL MASS MASS ADDED`) and the `NORMAL TERMINATION` marker [R1]; tolerant of extra lines (`ANIMATION FILE … WRITTEN`). |
| TR-EXP-42 | MUST | `thCsvReader.ts` reads `th_to_csv` output (titles from `/TH/TITLE`), keeping impulses and derived forces with units; `vtkLegacyReader.ts` reads `anim_to_vtk` legacy VTK ASCII for von Mises, plastic strain and deleted-element flags (field names pinned at M3). |
| TR-EXP-50 | MUST | `server/src/explicitRun.ts` runs Starter then Engine with `trackChild`, `OMP_NUM_THREADS`, `OMP_STACKSIZE`, `RAD_CFG_PATH`, `RAD_H3D_PATH`, `LD_LIBRARY_PATH` (or `PATH` on Windows) as INSTALL.md prescribes [R1]; progress = last cycle time / end time from the listing; timeout and cancel; no shell interpolation. |
| TR-EXP-51 | MUST | Each run artifact records `ToolRecord` (name, version / tag, executable sha256, licence, source URL) and the deck sha256; `record_explicit_results` refuses an artifact whose deck sha256 ≠ the current export (`EXP_RESULTS_FOREIGN`) and stores it review-only. |
| TR-EXP-60 | MUST | Agent-first contract: unit-suffixed fields, `provenance`, `unverified` (OR of law / EOS flags and grade-B sources), `reviewRequired: true`, `certificationEvidence: false`, named defaults with `source` + `defaulted`. |
| TR-EXP-61 | SHOULD | Scenario rows (failed elements per part, penetration flag, health-check fails) register as a 05 margin provider (criterion `impact_damage`, `run_health`) so `dispose_margin` / `check_analysis` handle them. |
| TR-EXP-70 | SHOULD (V1) | RS1 RS-8: `FeSolver` gains **`llull_explicit`**. The `explicit_run` transport, when the case selects it, writes a job folder (mesh artifact, `ExplicitSpec`, laws, ICs / BCs) and runs `llull-compute explicit <job-folder>` (crate `llull-explicit`) instead of OpenCourant. Output is the same artifact shape as the hand-off (energies, histories, fields, termination, `ToolRecord` with the `llull-compute` version), so `energy.ts`, `analysis_report`, `explicit_energy_check` and `record_explicit_results` are reused unchanged. |
| TR-EXP-71 | SHOULD (V1) | `llull-explicit` core: central-difference time integration, lumped (row-sum) mass, stable time step from the element characteristic length with a named safety factor, 8-node hexahedron with one-point integration and hourglass control, 4-node tetrahedron, elastic and J–C strength (PHY-02, same view as TR-EXP-20), J–C failure with element erosion (TR-EXP-21), planar rigid walls, initial velocity, gravity, imposed velocity, mass scaling as TR-EXP-31. Element formulations and hourglass form are pinned from published references before coding (§11 Q10). |
| TR-EXP-72 | SHOULD (V2) | Contact in `llull-explicit`: penalty node-to-surface and self contact, broad phase on the shared `llull-bvh`, friction; shells with J–C. |
| TR-EXP-73 | SHOULD (V1) | Device and determinism (RS1 §2 rule 3): wgpu kernels for element forces and the nodal update, with a Rust-CPU twin for every kernel; nodal force assembly and energy sums use a fixed order, so a recorded run is bit-reproducible on one device and driver; a GPU run without that guarantee says `deterministic: false` and cannot feed dispositions. |

### 2.2 Stack amendment (RS1, 2026-10-18)

Decision [RS1](../../decisions/RS1-native-compute.md) step **RS-8** (GPU, long term V1 / V2) plans a llull-owned explicit
solver, `llull-explicit`, run as `llull-compute explicit` (TR-EXP-70…73). Why: the only open target today is AGPL-3.0 with a
closed `hm_reader` dependency (§11 Q2), so llull cannot bundle it and macOS has no build (§11 Q3); an own solver in the
bundled binary (RS1 §2 rule 5, MIT / Apache dependencies only, rule 7) makes impact screening work offline on every desktop.

| Item | MVP (unchanged) | RS-8 (V1 / V2) |
| ---- | --------------- | -------------- |
| Solver | user-installed OpenCourant / container, hand-off | `llull-compute explicit` (bundled); hand-off kept as an alternative and as the cross-check |
| Method | Radioss Starter / Engine | central difference, lumped mass, hex8 (one-point + hourglass), tet4, J–C + erosion, rigid walls (V1); contact on `llull-bvh`, shells (V2) |
| Device | solver's own (OpenMP / MPI) | wgpu with a Rust-CPU twin; fixed-order reductions for recorded runs |
| Results path | readers → artifact → `record_explicit_results` | same artifact shape, same record, same health checks |
| Reference | analytic quick checks (VC-EXP-10…12, 32), OpenCourant runs (VC-EXP-50, 51) | the same, plus native vs reference VC-EXP-67 |

Risks recorded for RS-8: the **element library** (hourglass control, tet locking, shells) is where explicit codes differ most;
**contact** is the hardest part to make robust and fast; the **V&V cost** is large (each element, law and contact form needs
its own benchmark, and open published results are scarce). Mitigation: V1 ships solids and rigid walls only, every case also
runs through the hand-off where OpenCourant is installed, and results stay `reviewRequired` and `certificationEvidence: false`.

## 3. Data model

```ts
// packages/core/src/model/analysis.ts (05) — members added by this pack
export type AnalysisType = 'static' | 'modal' | 'buckling' /* 05 */ | 'explicit_dynamics' /* PHY-19 */;
export type FeSolver = 'calculix' | 'nastran' /* 05 */ | 'opencourant' | 'ls_dyna' /* PHY-19; ls_dyna export-only */ | 'llull_explicit' /* PHY-19 V1, RS1 RS-8 */;

export interface ExplicitSpec {
  readonly endTimeS: number;
  readonly animationIntervalS: number;
  readonly historyIntervalS: number;
  readonly precision: 'double' | 'single_extended';
  readonly minTimeStepS?: number;                       // run stops (or flags) below it
  readonly timeStepScale?: { readonly value: number; readonly source: string };   // never defaulted silently
  readonly massScaling: { readonly mode: 'none' }
    | { readonly mode: 'selective'; readonly targetTimeStepS: number; readonly maxAddedMassRatio: number };
  readonly gravity?: Vec3;                              // analysis units (mm/s^2 for N-mm-t-s)
  readonly initialVelocities: Record<string, { readonly entityId: EntityId; readonly velocity: Vec3 }>;
  readonly rigidWalls: Record<string, { readonly name: string; readonly point: Vec3; readonly normal: Vec3;
                                        readonly friction: number; readonly moving?: { readonly velocity: Vec3; readonly massKg: number } }>;
  readonly imposedMotions: Record<string, { readonly target: FeaTarget; readonly dof: 'x' | 'y' | 'z';
                                            readonly kind: 'velocity'; readonly curve: readonly (readonly [number, number])[] }>;
  readonly contacts: Record<string, { readonly kind: 'self' | 'surface_to_surface'; readonly master?: FeaTarget;
                                      readonly slave: FeaTarget; readonly friction: number }>;   // V1
  readonly timeHistories: Record<string, { readonly name: string; readonly kind: 'node' | 'part' | 'rigid_wall';
                                           readonly target: string; readonly quantities: readonly string[] }>;
  readonly scenario?: ExplicitScenario;
}

export type ExplicitScenario =
  | { readonly kind: 'bird_strike'; readonly massKg: number; readonly massSource: string;      // e.g. "14 CFR 25.571(e)(1): 4 lb"
      readonly speedMS: number; readonly speedSource: string; readonly substitute: { readonly densityKgM3: number; readonly densitySource: string;
      readonly lengthOverDiameter: number } }
  | { readonly kind: 'drop_test'; readonly heightM: number; readonly heightSource: string; readonly orientation: Vec3 };

// 05 ResultsSummary gains (bounded: ≤ 500 points per history, ≤ 32 histories)
export interface ExplicitResultsSummary {
  readonly tool: ToolRecord; readonly deckSha256: string;
  readonly termination: 'normal' | 'abnormal' | 'timeout' | 'cancelled';
  readonly cycles: number; readonly finalTimeS: number; readonly minTimeStepS: number;
  readonly energy: { readonly errorFinal: number; readonly errorMaxAbs: number; readonly hourglassRatioMax: number;
                     readonly contactRatioMax: number; readonly addedMassRatioMax: number };
  readonly maxVonMises: { readonly value: number; readonly unit: string; readonly at: Vec3; readonly entityId: EntityId };
  readonly maxPlasticStrain: { readonly value: number; readonly at: Vec3; readonly entityId: EntityId };
  readonly failedElements: Record<EntityId, { readonly count: number; readonly firstTimeS?: number }>;
  readonly maxStrainRatePerS?: number; readonly maxTemperatureK?: number;      // for the range guard
  readonly histories: Record<string, { readonly quantity: string; readonly unit: string; readonly tS: readonly number[]; readonly values: readonly number[] }>;
}
export interface ToolRecord { readonly name: 'OpenCourant' | string; readonly version: string; readonly sourceUrl: string;
  readonly executablesSha256: Record<string, string>; readonly licence: string }

// @phys/explicit/lawView.ts — read-only view from the PHY-02 johnson_cook model
export interface JohnsonCookView {
  readonly A: number; readonly B: number; readonly n: number; readonly C: number; readonly m: number;   // stresses in the analysis unit system
  readonly refStrainRatePerS: number; readonly TmK: number; readonly TrK: number;
  readonly failure?: { readonly D: readonly [number, number, number, number, number] };
  readonly validRange: { readonly strainRatePerS: readonly [number, number]; readonly temperatureK: readonly [number, number] };
  readonly provenance: { readonly sourceId: string; readonly basis: string; readonly grade?: 'A' | 'B' | 'C' };
  readonly unverified: boolean; readonly unverifiedReasons: readonly string[];
}
```

`set_part_idealization` (05) gains `sph` with `particleSpacing` (V1). Ids: rigid walls `rw-<step>.<k>`, initial velocity
`iv-…`, time histories `th-…`, contacts `ct-…` (step-scoped, L8).

## 4. Commands

Plugin `physics-explicit`, toolset `analysis`. ✱ = transport (05 pattern, not a registry command).

| Name | Kind | Params sketch | Tags |
| ---- | ---- | ------------- | ---- |
| (05) `create_analysis` | mutating (extended) | `analysisType: 'explicit_dynamics'`, `solver: 'opencourant' \| 'ls_dyna'` | @invariant explicit needs one of these solvers → else `EXP_SOLVER_UNSUPPORTED` |
| `set_explicit_controls` | mutating | `{ analysisId, endTime: {value, unit}, animationInterval, historyInterval, precision?='double', minTimeStep?, timeStepScale?: {value, source}, massScaling?: {mode, targetTimeStep?, maxAddedMassRatio?}, gravity?: {vector, unit} }` | @affects case.explicit · @invariant intervals ≤ end time; selective mass scaling requires `maxAddedMassRatio` · @failure `EXP_CASE_TYPE`, `EXP_TIME_INVALID`, `EXP_MASS_SCALING_LIMIT_MISSING` |
| `set_initial_velocity` | mutating | `{ analysisId, entityId, velocity: {vector, unit} }` | @affects explicit.initialVelocities · @failure part not in the case → `EXP_TARGET_NOT_IN_CASE` |
| `add_rigid_wall` / `delete_analysis_item` | mutating | `{ analysisId, name, point, normal, friction?=0, moving?: {velocity, mass} }` | @failure zero normal → `EXP_RIGID_WALL_INVALID` |
| `add_imposed_motion` | mutating | `{ analysisId, name, target: FeaTarget, dof, curve: [[tS, value]...], unit }` | @failure non-monotonic time → `EXP_CURVE_INVALID` |
| `add_contact` (V1) | mutating | `{ analysisId, name, kind, master?, slave, friction?=0 }` | @failure unresolved targets (05 codes) |
| `add_time_history` | mutating | `{ analysisId, name, kind: 'node'\|'part'\|'rigid_wall', target? (node), partId? (part), wallId? (rigid_wall: rw- id or name), quantities[], intervalS? }` | bounded to 32 per case and to 100 000 intervals per series |
| `set_explicit_scenario` | mutating | `{ analysisId, kind: 'bird_strike'\|'drop_test', … }` (all inputs with `source`) | @invariant bird mass from rule id or explicit; speed and height always explicit · @failure `EXP_SCENARIO_INPUT_MISSING` |
| `record_explicit_results` | mutating (validated, 05 §4.1 trust model) | `{ analysisId, summary: ExplicitResultsSummary }` | @invariant artifact exists in the store, sha256 matches, summary recomputed equal, deck sha256 = current export · @failure `EXP_RESULTS_FOREIGN` (review-only) or 05 `FEA_ARTIFACT_NOT_FOUND` / `FEA_SUMMARY_MISMATCH` |
| `hand_check` | query | `{ check?: 'wave_speed'\|'critical_time_step'\|'mass_scaling'\|'bar_impact'\|'taylor_dynamic_yield'\|'johnson_cook_flow'\|'johnson_cook_failure', scenario?: 'bird_strike'\|'drop_test', inputs, material? }` → value(s) with units, formula, inputs, provenance, `unverified` | @invariant identical to `generate_explicit_reference.py` within 1e-12 · @failure `EXP_INPUT_MISSING`, `EXP_LAW_OUT_OF_RANGE` |
| `analysis_report` | query | `{ analysisId, histories?: string[], maxPoints?=500 }` → §5.5 | @invariant refuses stale / missing (05 codes); `reviewRequired`, `certificationEvidence: false` |
| `explicit_energy_check` | query | `{ analysisId \| historyCsv?, hourglassLimit?, contactLimit?, energyErrorLimit?, addedMassLimit? }` | @invariant hourglass limit named default 0.10 [R13]; others no default → warnings |
| `check_explicit` | query | `{ analysisId }` → pass / warn / fail items | AF-20; runs 05 `check_analysis` items first |
| ✱ `export_explicit_deck` | transport | `{ analysisId, format: 'opencourant'\|'ls_dyna', path? }` → `{ files: [{ path, sha256 }] }` | refuses stale mesh, incomplete materials, unsupported units |
| ✱ `explicit_run` | transport | `{ analysisId, threads?, mpiRanks?, timeoutS?=3600 }` | exports, runs Starter + Engine, converts outputs, stores the artifact, dispatches `record_explicit_results`; `EXP_TOOL_MISSING` when not installed |
| ✱ `explicit_import_results` | transport | `{ analysisId, dir }` | reads listing + TH + animation files of a run made elsewhere; deck hash check |
| ✱ `explicit_result_field` | transport (read) | `{ analysisId, field: 'von_mises'\|'eps_p'\|'failed', time: number\|'last' }` | per-vertex scalars for UI/MCP rendering; nothing stored |

## 5. Algorithms

### 5.1 Deck generation

1. Resolve the 05 mesh artifact (hex-dominant or tet), part idealizations and materials; refuse inverted elements
   (05 `FEA_MESH_INVERTED`).
2. Map element types: C3D8 → `/BRICK`, C3D4 → `/TETRA4`, C3D10 → `/TETRA10`, S4 → `/SHELL`, S3 → `/SH3N`
   (cfg files for `/BRICK`, `/TETRA4`, `/TETRA10` seen in `hm_cfg_files` [R1]).
3. One `/PART` + `/PROP` + `/MAT` per (part, material); `/FAIL/JOHNSON` attached to the material id when the law has
   failure data.
4. Node groups (`/GRNOD/NODE`) for every target (initial velocity, imposed motion, rigid-wall slave nodes, histories).
5. Engine file: run time, outputs, `/TH/TITLE`.
6. Header comments with hashes; files sorted and written with fixed formats (`%20.12g`-style within 20-character fields
   for the 2025 cfg layouts).

### 5.2 Quick checks

Formulas of TR-EXP-30…34 and the generator. Example (steel-like test material, VC-EXP-10/11/12): c0 = 5047.54 m/s,
cd = 5856.36 m/s, dt(2 mm) = 3.415e-7 s, σ(10 m/s) = 396.23 MPa.

### 5.3 Run (TR-EXP-50)

```
dir = tmp/<analysisId>/<deckSha8>
write <Run>_0000.rad, <Run>_0001.rad
env: OPENCOURANT_PATH, RAD_CFG_PATH=$OPENCOURANT_PATH/hm_cfg_files, RAD_H3D_PATH=…/extlib/h3d/lib/<os>,
     OMP_STACKSIZE=400m, OMP_NUM_THREADS=<threads>, LD_LIBRARY_PATH (Linux) / PATH (Windows) += extlib/hm_reader/<os>
spawn starter_<os>_gf -i <Run>_0000.rad -np <ranks>           (trackChild, timeout)
spawn engine_<os>_gf -i <Run>_0001.rad   | mpiexec -n <ranks> engine_<os>_gf_ompi -i <Run>_0001.rad
tail <Run>_0001.out → progress (TIME / endTime); stop on timeout / cancel (SIGKILL)
on exit: require "NORMAL TERMINATION"; run th_to_csv on T01, anim_to_vtk on A### (OpenCourant exec dir)
parse (pure readers), build the artifact, store, dispatch record_explicit_results
```

Container variant: `docker|podman run --rm -v <dir>:/work -e OMP_NUM_THREADS ghcr.io/opencourant/opencourant starter -i …`
then `engine -i …` (image names per INSTALL.md [R1]).

### 5.4 Energy and health (TR-EXP-40)

Status rules: `fail` if termination ≠ normal, |energy error| > `energyErrorLimit` (when given), added-mass ratio >
`maxAddedMassRatio`, or (scenario) impulse deviates from m·v by more than the scenario tolerance; `warn` if hourglass or
contact ratio > limit, any limit unset, minimum time step < `minTimeStepS`. Each item lists the threshold, its source and
`defaulted`.

### 5.5 `analysis_report` data shape

```json
{
  "analysisId": "an-7.1", "state": "solved", "unitSystem": "N-mm-t-s",
  "tool": { "name": "OpenCourant", "version": "latest-20261011", "licence": "AGPL-3.0-or-later",
            "sourceUrl": "https://github.com/OpenCourant/OpenCourant", "executablesSha256": { "starter_linux64_gf": "…", "engine_linux64_gf": "…" } },
  "deckSha256": "…", "termination": "normal", "cycles": 465, "finalTimeS": 1.6e-4, "minTimeStepS": 3.4e-7,
  "energy": { "errorFinal": -0.001, "hourglassRatioMax": 0.02, "contactRatioMax": 0.0, "addedMassRatioMax": 0.0,
              "limits": { "hourglass": { "value": 0.1, "source": "rule of thumb, validation/sources.md S13", "defaulted": true },
                          "energyError": null, "addedMass": null } },
  "maxVonMisesMPa": { "value": 401.0, "atMm": [5, 5, 0] }, "maxPlasticStrain": { "value": 0.0, "atMm": [0, 0, 0] },
  "failedElements": {},
  "histories": { "wall_impulse": { "quantity": "force_z", "unit": "N", "points": 465 } },
  "quickChecks": [{ "check": "bar_impact", "sigmaPa": 396232255.123, "ratioRunToClosedForm": 1.01 }],
  "unverified": false, "reviewRequired": true, "certificationEvidence": false,
  "reviewReason": "impact response supports structural and certification decisions",
  "summary": "Bar impact run finished normally; energy error −0.1 %; wall stress within 1 % of ρc₀v. Computed by llull, not approved — needs a qualified engineer."
}
```

### 5.6 Numerical tolerances

| Item | Value |
| ---- | ----- |
| Quick checks vs generator | 1e-12 relative |
| Deck numbers | 12 significant digits, re-read equality 1e-12 |
| Listing parse | exact string → float |
| Run vs closed form | 3 % (bar plateau, duration), 0.5 % (drop kinematics), 5 % (bird impulse) — llull acceptance |

## 6. Interop & persistence

| Format | Direction | Implementation | Licence of dependency |
| ------ | --------- | -------------- | --------------------- |
| OpenCourant / Radioss `.rad` (Starter `_0000`, Engine `_0001`) | out | `@phys/explicit/decks` (pure TS) | — (format only) |
| LS-DYNA `.k` (COULD) | out | `kWriter.ts`; PyDyna parse check in CI | PyDyna MIT (test only) |
| Engine listing `_0001.out` | in | `listingReader.ts` | — |
| Time history (T01) → CSV | in | OpenCourant `th_to_csv` (user install) + `thCsvReader.ts` | Tools MIT |
| Animation (A###) → VTK legacy | in | `anim_to_vtk` + `vtkLegacyReader.ts` | Tools MIT |
| Solver | runtime | user-installed OpenCourant / container | AGPL-3.0-or-later; `hm_reader` binary status open |
| Document | persist | `analysis.cases[*].explicit` + bounded `ExplicitResultsSummary`; fields in the 05 artifact store | — |

## 7. CLI / MCP / UI surfaces

- **CLI**: registry commands as `llull <command>`; transports as `llull export_explicit_deck … --save`, `llull explicit_run`,
  `llull explicit_import_results dir=…` (05 pattern, no subcommand group). `llull guide` gains an explicit section: unit
  systems allowed, how the time step is set by the smallest element, why mass scaling needs a limit, the health checks,
  the scenario inputs that must come from the owner.
- **MCP**: toolset `analysis`; prompt `impact_screening` (quick check → set-up → export / run → report → check).
- **UI** (review only): explicit panel, energy and history charts, `eps_p` / failed-element overlays, tool card.
- **render_view**: 05's `analysisId` + `field` gain `eps_p`, `failed`, and `time`.

### 7.1 Stable error and check codes (AF-11)

| Code | Severity | When | Ids / path | Remediation |
| ---- | -------- | ---- | ---------- | ----------- |
| `EXP_CASE_TYPE` | error | explicit command on a non-explicit case | analysis id | `create_analysis analysisType=explicit_dynamics` |
| `EXP_SOLVER_UNSUPPORTED` | error | explicit case with another solver | analysis id | `solver: opencourant` |
| `EXP_UNITS_UNSUPPORTED` | error | unit system other than N-mm-t-s / N-m-kg-s | analysis id | set document units mm or m |
| `EXP_TIME_INVALID` | error | end time ≤ 0 or an interval > end time | param path | fix times |
| `EXP_MASS_SCALING_LIMIT_MISSING` | error | selective mass scaling without `maxAddedMassRatio` | param path | give the limit (owner / company rule) |
| `EXP_TARGET_NOT_IN_CASE` | error | IC / wall / history on a part not in the case | entity id | `set_part_idealization` first |
| `EXP_RIGID_WALL_INVALID` | error | zero normal or friction < 0 | wall name | fix the wall |
| `EXP_CURVE_INVALID` | error | imposed-motion curve not increasing in time | param path | sort the curve |
| `EXP_MATERIAL_INCOMPLETE` | error | part without elastic constants / law, or J–C without ε̇0 | entity, record | complete the PHY-02 model |
| `EXP_LAW_OUT_OF_RANGE` | error (query) / fail (check) | strain rate or temperature outside the law range | element ids or path, extreme value | supply a law valid there |
| `EXP_LAW_UNVERIFIED` | warning (not suppressible) | law / EOS unverified or grade B | record id | confirm constants against the primary source |
| `EXP_NO_EXCITATION` | fail | no IC, imposed motion, gravity or load | analysis id | add one |
| `EXP_SMALL_TIME_STEP` | warning | element dt < `minTimeStepS` or 1e-3 × median | element ids | remesh the small elements |
| `EXP_ADDED_MASS_HIGH` | fail | added-mass ratio > limit | part ids | refine time step target or remesh |
| `EXP_HOURGLASS_HIGH` | warning | hourglass / internal > limit | part ids | finer mesh, other hourglass control, fully integrated elements |
| `EXP_CONTACT_ENERGY_HIGH` | warning | contact / internal > limit | contact ids | check penetration, friction |
| `EXP_ENERGY_ERROR_HIGH` | fail | \|energy error\| > `energyErrorLimit` | analysis id | inspect the listing; smaller time step |
| `EXP_ENERGY_LIMIT_UNSET` | warning | energy-error or added-mass limit not given | analysis id | ask the owner / company rule |
| `EXP_ABNORMAL_TERMINATION` | fail | no `NORMAL TERMINATION` | log tail | read the listing |
| `EXP_TOOL_MISSING` | error | OpenCourant / container not found, or `llull-compute` absent when the case uses `llull_explicit` (generic `NATIVE_TOOL_MISSING`) | tool | install a release or container; set `LLULL_OPENCOURANT`; or install the desktop bundle |
| `EXP_RUN_TIMEOUT` | error | timeout reached | analysis id | longer timeout or coarser mesh |
| `EXP_RESULTS_FOREIGN` | warning | imported results from a different deck hash | analysis id | re-export and re-run; review-only |
| `EXP_SCENARIO_INPUT_MISSING` | error | bird speed / drop height / source missing | param path | ask the owner for the value and its source |
| `EXP_FAILED_ELEMENTS` | fail | scenario with eroded elements | part ids, counts | qualified reviewer disposition |
| `EXP_IMPULSE_MISMATCH` | fail | rigid-wall impulse vs m·v beyond tolerance | wall name | check bird model, contact, output interval |
| `EXP_INPUT_MISSING` | error | quick check without an input | key | supply it with its unit |
| (05) `FEA_HUMAN_GATE`, `FEA_RESULTS_STALE`, `FEA_MESH_INVERTED` | — | reused | — | — |

### 7.2 Agent-first compliance

| AF | Where |
| -- | ----- |
| AF-01/02/03 | registry commands + 05-style transports; descriptions state units; guide section |
| AF-04 | `{value, unit}` on every time, speed, height, gravity |
| AF-05 | whole set-up in one plan (`validation/plans/*`) |
| AF-10/12 | `analysis_report` §5.5; decks and fields only via `--save` / artifact store |
| AF-11 | §7.1 |
| AF-13 | deterministic decks (TR-EXP-12) |
| AF-20 | `check_explicit` |
| AF-21 | energies, ratios, histories, failed-element counts as numbers |
| AF-22 | `render_view field=eps_p` |
| AF-23 | validation CLI harness |
| AF-30 | health thresholds and range guards as data with sources |
| AF-31 | FR-EXP-22 (only the hourglass limit has a named default) |
| AF-32 | FR-EXP-24 |
| AF-33 | FR-EXP-23 (+ `certificationEvidence: false`) |
| AF-34 | 05 `dispose_margin` on `impact_damage` / `run_health` rows |
| AF-35 | `provenance` in quick checks and reports; `ToolRecord` |
| AF-40 | progress from the listing, `--timeout`, re-run cached by deck hash |
| AF-41 | `EXP_TOOL_MISSING` with install hint; export works offline |
| AF-42 | `--dry-run` on set-up commands |

## 8. Performance & robustness budgets

| Budget | Target |
| ------ | ------ |
| Quick check | ≤ 5 ms |
| Deck export, 200k elements | ≤ 5 s, streaming writer |
| Listing / CSV parse | ≥ 50 MB/s |
| Run | solver-bound; llull overhead ≤ 2 s plus converters — TBD measure on the reference desktop (bar plan) |
| Run, `llull_explicit` (V1) | bar and drop plans on GPU and CPU twin, wall time recorded — TBD measure (VC-EXP-67) |
| Summary | ≤ 500 points × 32 histories in the document |
| Robustness | every failure is a no-op with a code; killed runs leave no results; a foreign result is never used for dispositions |

## 9. Test strategy

| Layer | Tests | VC |
| ----- | ----- | -- |
| Unit (`tests/unit/physics/explicit/*`) | every command happy / failure / `is pure`; quick checks vs `expected_results.json`; energy checker on the CSV fixture; listing parser on the synthetic listing; writer golden text on a one-element model; determinism | 01, 02, 10–12, 20–22, 30–32, 40–42, 56, 57, 60–65 |
| Contract | `toToolSchemas()` snapshot; plugin validate / restore | 01 |
| Golden | the four plans once commands exist | 01 |
| Integration (`server/tests`, needs OpenCourant) | Starter acceptance, bar and drop runs, import, range guard | 50–55, 66 |
| CI Python | PyDyna parse of `.k` (COULD) | 54 |
| Quality (`quality:physics`) | VC-EXP-50/51 table | 50, 51 |
| Native (`npm run native:check`; `server/tests` with `llull-compute`, V1) | `llull-explicit` element patch and single-element tests, energy balance, GPU vs Rust-CPU twin where an adapter exists; bar and drop plans against the analytic values and OpenCourant | 10–12, 32, 67 |

Coverage 90/85/90/90 extends to `packages/domain-physics/src/**`.

## 10. Delivery plan

| M | Content | Depends on | Effort |
| - | ------- | ---------- | ------ |
| M1 | `quick.ts`, `hand_check`, `energy.ts`, `listingReader.ts`, unit tests | PHY-02 J–C types | 1 w |
| M2 | `AnalysisType` / `FeSolver` members, `ExplicitSpec`, set-up commands, `.rad` writers, determinism tests, `export_explicit_deck` | 05 M2 (mesh artifact), PHY-02 | 2.5 w |
| M3 | `explicit_run` (local + container), converters, readers, `record_explicit_results`, `analysis_report`, `explicit_energy_check`, `check_explicit`, integration VC-50…55 | M2, OpenCourant install on CI | 2.5 w |
| M4 | plans to golden, CLI harness, guide, MCP prompt, UI review overlays | M3 | 1.5 w |
| V1 | contacts, SPH bird with EOS (PHY-02 addition), scenario templates, shells with J–C | PHY-02 EOS | 3 w |
| V2 | LS-DYNA `.k` export + PyDyna check, blade-out templates, composites | 06 CMP, PHY-08 | 3 w |
| RS-8a (V1) | `llull-explicit` on the Rust-CPU twin: central difference, lumped mass, hex8 + hourglass, tet4, elastic + J–C, rigid walls, energies; `llull_explicit` solver option in `explicit_run`; VC-EXP-67 on bar and drop | M3, RS-0 (`solver/` workspace), §11 Q10 | 6 w |
| RS-8b (V1) | wgpu kernels with fixed-order reductions, J–C failure and erosion, mass scaling; GPU vs CPU-twin tests | RS-8a | 5 w |
| RS-8c (V2) | penalty contact on `llull-bvh`, self contact, friction, shells with J–C; drop-test template on the own solver | RS-8b | 5+ w |

MVP ≈ 7.5 w. RS-8 ≈ 16+ w (RS1 estimate), outside the MVP.

## 11. Open questions / decisions needed

1. **Solver dependency.** OpenCourant is weeks old after the OpenRadioss takedown [R1][R3]. Accept it as the default
   target, or design the writer against the Radioss format only and treat any compatible engine as a user choice?
2. **Licensing.** AGPL-3.0-or-later solver plus the binary `hm_reader` "recovered from a community-donated source
   checkout" [R1]: legal decision before any bundling or cloud hosting (AGPL network clause). RS1 RS-8 (own solver, §2.2)
   avoids the question for the cases it covers; the hand-off path still needs it.
3. **macOS.** No macOS build listed [R1]: container-only, remote run, or unsupported?
4. **Engine control cards** for time-step scale, minimum time step and mass scaling: pin exact card names and defaults from
   the cfg files / manual at M2 (not verified here).
5. **Characteristic length** per element type used by the Engine (for llull's pre-run dt estimate).
6. **EOS / substitute-bird model** as a PHY-02 law kind (`hydrodynamic_eos`): PHY-02 owner to accept; bird density and EOS
   values need a primary source (Wilbeck reports not reached [R14]).
7. **J–C constants**: a human extracts Lesuer / Kay tables with locators [R9]; until then no constants in any public library.
8. **Hourglass default** 0.10 is a rule of thumb [R13]: keep it as a named default or require it explicitly? **Decided 2026-10-19 (§13.2):** kept as a named default (`defaulted: true`, source S13), the only energy-check limit with a default.
9. **Results artifact size** for large animation sets: cap and down-sampling policy (05 cap 512 MB).

10. **Own solver formulations (RS1 RS-8).** Which published hex8 hourglass formulation, tet4 variant and contact algorithm
    to implement, and which open benchmarks prove each (the V&V cost)? To decide before RS-8a; no formulation is coded from
    memory. **Decided 2026-10-19 (§13.1)** for RS-8a (hex8, tet4, laws, walls, step); contact is deferred to RS-8c.

## 12. References

- [R1] OpenCourant — https://github.com/OpenCourant/OpenCourant/tree/b19ec63f372474aa52dbbff41bd2e5288cf5b04e (accessed 2026-10)
- [R2] OpenCourant Tools — https://github.com/OpenCourant/Tools/tree/c58c805696f7364f0efe80b5dd1585f70670232e (accessed 2026-10)
- [R3] Phoronix (2026-10-04) — https://phoronix.com/news/OpenRadioss-OpenCourant (accessed 2026-10, search)
- [R4] Altair Radioss help — https://help.altair.com/hwsolvers/rad/topics/solvers/rad/starter_input_r.htm (accessed 2026-10, search)
- [R6] Johnson & Cook (1985) — https://doi.org/10.1016/0013-7944(85)90052-9 (citation)
- [R7] Radioss cfg `/MAT/PLAS_JOHNS`, `/FAIL/JOHNSON` — in [R1]
- [R8] PyDyna 0.12.1 — https://pypi.org/project/ansys-dyna-core/0.12.1/ (accessed 2026-10)
- [R9] Lesuer DOT/FAA/AR-00/25; Kay DOT/FAA/AR-03/57 — https://www.osti.gov/biblio/15006359 (accessed 2026-10, search)
- [R10] Taylor (1948) — https://doi.org/10.1098/rspa.1948.0081 (citation)
- [R13] Energy-balance practice — https://ftp.lstc.com/anonymous/outgoing/jday/faq/energy_balance (accessed 2026-10, search)
- [R14] Wilbeck — https://apps.dtic.mil/sti/pdfs/ADA061313.pdf (accessed 2026-10, search)
- Others ([R5], [R11], [R12]): [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) §11 and [`validation/sources.md`](validation/sources.md).
- [RS1] Native compute programme — [`../../decisions/RS1-native-compute.md`](../../decisions/RS1-native-compute.md) (step RS-8)
- L1 llull: `.claude/rules/architecture.md`, `.claude/context/command-layer.md`, `packages/core/src/model/types.ts`, `packages/mcp/src/toolsets.ts`, `server/src/childProcesses.ts`, `docs/aerospace/05-fea-cae-handoff/TECHNICAL_SPEC.md`.

## 13. As built: RS1 RS-8a (2026-10-19)

RS-8a is built: the minimal PHY-19 slice it needs (data model, set-up commands, record and queries, `explicit_run` transport) and the
crate `llull-explicit` behind `llull-compute explicit`. The OpenCourant / Radioss hand-off (M2–M4) is **not** built: `FeSolver` carries
`opencourant` for forward compatibility and `create_analysis` refuses it with `EXP_SOLVER_UNSUPPORTED`.

### 13.1 Decision Q10: formulations and their sources

Rule followed: no formulation was coded from memory. Each row names the source that was read (accessed 2026-10-19, PDFs downloaded and
read as text). Sources:

- [E1] Sierra/SolidMechanics 4.50 Theory Manual, SAND2018-10680, Sandia National Laboratories, September 2018:
  https://www.osti.gov/servlets/purl/1475099.
- [E2] LS-DYNA Theory Manual R14 (LSTC / Ansys, 2023):
  https://ansyshelp.ansys.com/public/Views/Secured/Doc_Assets/Release/v242/LS-DYNA_Manual_Theory_R14.pdf.
- [E3] LS-DYNA Keyword User's Manual Vol. I R14 (same path, `LS-DYNA_Manual_Volume_I_R14.pdf`).
- [E4] LS-DYNA Keyword User's Manual Vol. II R14 (`LS-DYNA_Manual_Volume_II_R14.pdf`).

Caveat: the LS-DYNA R14 PDFs lose many math glyphs in text extraction. Equation numbers, prose, tables, defaults and operator structure
were read; single symbols were restored from the standard form and checked by the tests of §13.4. [E1] extracted cleanly.

| Item | As coded | Source (locator) |
| ---- | -------- | ---------------- |
| Time integration | `a^n = M⁻¹(F_ext − F_int)`, `v^{n+½} = v^{n−½} + ½(Δt^{n−½} + Δt^{n+½}) a^n`, `x^{n+1} = x^n + Δt^{n+½} v^{n+½}`; start-up `Δt^{−½} = 0` | [E1] §12.3 Eqs. 12.8–12.11; same scheme [E2] §27.2 Eqs. 27.6–27.10 |
| Mass | lumped row-sum `m_I = ρ∫N_I dV`: 2×2×2 Gauss for hex8 (exact for the trilinear map), `ρV/4` for tet4 | row-sum lumping as named in TR-EXP-71; quadrature exactness is tested |
| hex8 gradient | mean-strain `B_iI = ∫N_I,i dV` in closed form; nodal permutations Table 15.2; `V = (1/3) Σ x_I B_xI` | [E1] §15.1.2 Eq. 15.21, Table 15.2, Eq. 15.12 (after Flanagan & Belytschko 1981, IJNME 17:679–706) |
| hex8 node order | 1–4 bottom face counter-clockwise, 5–8 above | [E2] Fig. 4.1 |
| Hourglass | Flanagan–Belytschko viscous (LS-DYNA type 2): `γ_α = Γ_α − (1/V)(Γ_α·x_i)B_i`, `g_iα = v_iI γ_αI`, `f_iI = −a_h g_iα γ_αI`, `a_h = Q_hg ρ V^{2/3} c / 4`; dissipated power `a_h Σ g²` is the hourglass energy | [E2] §4.3 Table 4 (Γ), Eqs. 4.49, 4.53, 4.55; default `Q_hg` 0.10 and the 0.15 caution: [E3] *HOURGLASS |
| tet4 | constant strain, one point: `B_I = V∇N_I` from edge cross products | [E2] §4.6 Eq. 4.102 (shape functions); gradient algebra checked by the identity `Σ x_iI B_jI = V δ_ij` in the tests |
| Stress update | hypoelastic, Jaumann rotation first (`r_ij = (σ_ip ω_pj + σ_jp ω_pi)Δt`), then `Δσ = Δt(λ tr D I + 2μD)` with D and ω at the mid-step configuration | [E2] §21.1 Eqs. 21.3–21.7 |
| Plasticity | J2 radial return: trial deviator, `σ̄* = √(3/2 s*:s*)`, `σ̄* − 3GΔε_p = σ_y(ε_p + Δε_p, Δε_p/Δt)` solved by bisection (the residual decreases strictly), `s = (σ_y/σ̄*) s*` | [E2] §22.3 Eqs. 22.3.14–22.3.16 (Krieg & Key 1976, cited there) |
| Johnson–Cook strength | `σ_y = (A + Bε_pⁿ)(1 + C ln max(ε̇_p/ε̇_0, 1))`, plastic strain rate (LS-DYNA VP = 1); isothermal at the transition temperature (T* = 0) in RS-8a, with `(1 − T*ᵐ)` and adiabatic heating since RS-8 (§13.9) | [E2] §22.15 Eq. 22.15.1, [E4] *MAT_015; rate clamp TR-EXP-20 (llull convention: the clamp is not in the extractable [E2]/[E4] text) |
| Johnson–Cook failure, erosion (RS-8b) | `ε_f = max([D1 + D2 exp(D3 σ*)][1 + D4 ln max(ε̇_p/ε̇_0, 1)], EFMIN = 1e-6)`, σ* = mean stress / von Mises after the return (tension positive, the 1985 convention of the validation generator; LS-DYNA takes |D3| with its own pressure sign); `D += Δε_p/ε_f`; at `D ≥ 1` the element carries no stress, no hourglass or bulk force and leaves the step computation; its nodes keep their mass | [E2] §22.15 Eqs. 22.15.2–22.15.4; EFMIN [E4] *MAT_015; T* = 0 (isothermal) in RS-8b, the `(1 + D5 T*)` term since RS-8 (§13.9) |
| Stable step | element eigenvalue bound: `ω²_max = λ_max((1/V) C^½ H C^½)`, `H = Σ_I B_I B_Iᵀ / m_I` (6×6 Mandel; cyclic Jacobi); effective length `h = 2c/ω`; `Δt_e = h / (Q + √(Q² + c²))`, `Q = C_lin c + C_quad h |ε̇_kk|` for `ε̇_kk < 0`; `Δt = α min Δt_e`, α default 0.90 | [E1] §12.3.1 Eqs. 12.13–12.16 ("the maximum element eigenvalue is an upper bound on the maximum global eigenvalue", `ω = 2c/h`); [E2] §25.1 Eqs. 25.1–25.3; [E3] *CONTROL_TIMESTEP TSSFAC 0.90 |
| Bulk viscosity | `q = ρ l (C_quad l ε̇_kk² − C_lin c ε̇_kk)` for `ε̇_kk < 0`, `l = V^{1/3}`, added to the pressure in the momentum and energy equations; defaults quadratic 1.5, linear 0.06 | [E2] §24.2 Eq. 24.15; [E3] *CONTROL_BULK_VISCOSITY (Q1 = 1.5 quadratic, Q2 = 0.06 linear) |
| Rigid wall | stonewall: a node whose next position crosses the plane while moving into it loses its normal velocity (frictionless) | [E2] §29.15 Eqs. 29.100–29.102 |
| Wall force, wall energy | force = removed normal momentum per step, averaged over each history interval; wall energy `½ m (v_pred·n)(v^{n−½}·n)` = work of that reaction over the central-difference step, so a node resting on the wall dissipates nothing | **derived** here from momentum and work, not quoted ([E2] says only that the stonewall energy is reported) |
| Mass scaling (selective) | per element at t = 0: density × `(Δt_target / (α Δt_e))²` where the element step is short (the step scales with √ρ) | TR-EXP-31 intent; the quick check keeps the spec's `ρ' = M Δt² / L_e²` estimate |

**Deviation from [E2] §25.1, measured.** `L_e = V/A_max` (hex8) with α = 0.9 is not a bound for elements with free faces. A free 3 × 2 × 1
hex plate grew from round-off by about 1.5× per cycle with no viscosity and no hourglass control. The element eigenvalue bound of [E1]
replaces it; the free-plate test (`rigid_translation_and_spin_are_stress_free`) now stays at round-off. Q still uses LS-DYNA Eq. 25.3,
whose linear term switches on fully for any negative trace (round-off included): a conservative 6 % shorter step on undeformed meshes.

**Not verified from the primary papers** (paywalled; the rows above rely on [E1]/[E2], which cite them): Flanagan & Belytschko 1981 and
1984; Johnson & Cook 1983 / 1985; Krieg & Key 1976; Hughes & Winget 1980; Belytschko–Liu–Moran (2000); MacNeal & Harder 1985. FB's
stiffness hourglass form (LS-DYNA types 4 / 5) and its eigenvalue estimate were therefore not built.

**Tet4 variant.** Constant strain only. Volumetric locking of tet4 in nearly incompressible plastic flow is a known limit. Hex8 is
llull's own mesh for impact (structured_hex); tet4 reads the 05 Netgen mesh.

**Contact (RS-8c).** Decided 2026-10-20 from [E2] Ch. 29 (rendered pages): penalty node-to-segment with Coulomb friction (§13.7).

### 13.2 Decision Q8: hourglass limit

`explicit_energy_check` keeps the 0.10 hourglass / internal limit as a **named default** (`{value: 0.1, source: 'S13 rule of thumb',
defaulted: true}`), which the caller can override. It is the only limit with a default: energy-error and added-mass limits stay without
default and warn `EXP_ENERGY_LIMIT_UNSET` (FR-EXP-22). The hourglass *coefficient* (`Q_hg`) is a separate named default, 0.10 from [E3],
set by `set_explicit_controls`.

Known effect: after a body separates, the internal energy falls toward zero, so the hourglass ratio can exceed 0.10 late in a run
(validation bar at ν = 0.3: 0.49 at the end) even though the hourglass energy is 0.2 % of the initial energy. The check then warns;
the reviewer reads the history.

### 13.3 As built: data, commands, transport, job

| Piece | Where | Notes |
| ----- | ----- | ----- |
| `AnalysisType` `explicit_dynamics`, `FeSolver` `llull_explicit` / `opencourant` | `packages/core/src/model/analysis.ts` | `opencourant` is refused (`EXP_SOLVER_UNSUPPORTED`) |
| `ExplicitSpec`, `ExplicitResultsSummary`, `FeExplicitArtifact` | `packages/core/src/model/explicit.ts` | spec on `AnalysisCase.explicit`; results on `explicit.results`, not 05 `ResultsSummary` |
| Plugin `explicit` (toolset `analysis`) | `packages/domain-cae/src/explicit/` | `set_explicit_controls`, `set_initial_velocity`, `add_rigid_wall`, `delete_analysis_item`, `set_johnson_cook_failure` (D1–D5 + source per material, no default), `record_explicit_results`, `analysis_report`, `explicit_energy_check`, `hand_check` |
| Laws | `explicit/laws.ts` | E, ν from 05 `elasticConstants`; Johnson–Cook from the default PHY-02 constitutive set (`j2_plasticity` + `johnson_cook` isotropic + optional `rate_johnson_cook`); other plastic laws `EXP_MATERIAL_UNSUPPORTED` |
| Mesh | `explicit/mesh.ts` | `structured_hex {size}` on unrotated boxes (llull grid, hex8), or `fea_mesh` (C3D4 of the 05 artifact, tet4); other blocks `EXP_MESH_UNSUPPORTED` |
| Trust | `explicit/trust.ts`, `record.ts` | 05 §4.1 model: summary recomputed from the artifact; input hash `explicitInputHash` (parts, laws, spec, mesh hash) |
| Transport `explicit_run {analysisId, timeoutS?, device?}` | `server/src/native/explicitRun.ts`, `explicitJobFiles.ts`, registered in `tools.ts` | `EXP_TOOL_MISSING` (+ `NATIVE_TOOL_MISSING`) without the binary; `EXP_RUN_TIMEOUT`, `EXP_SOLVER_FAILED` |
| Solver | `solver/crates/llull-explicit` (`hex8`, `tet4`, `stability`, `material`, `solver`, `job`) | `llull-compute explicit <folder>`; contract in `job.rs` |

Time histories (EXP-TH): see §13.11.

Not built from §3 / §4: `imposedMotions`, `contacts`, (energies and wall forces are always written),
`set_explicit_scenario`, moving walls, wall friction, `check_explicit`, the deck writers and readers, `explicit_import_results`,
`explicit_result_field`. The validation plans still use `solver: opencourant` and `add_time_history`; they stay drafts until M2–M4.

**Job contract** (`job.rs`). Input: `job.json` + little-endian arrays (`nodes.f64`, `hex8.u32`, `tet4.u32`, `elmat.u32`, `velocity.f64`),
consistent units. Output: `result.json` (termination, cycles, final time, minimum step, masses, energy rows
`[t, kinetic, internal, hourglass, wall, externalWork]`, wall force histories) and `fields.f64` (per element: von Mises, plastic strain,
failed flag, centroid). Events: one `progress` per percent of the end time; `EXP_GPU_FALLBACK` warning for a GPU request.

**Determinism (RS1 §2 rule 3).** Element work runs in parallel (rayon); every assembly and energy sum runs in element order, so outputs are
bit-identical across runs and thread counts (tested with 1 thread vs the pool). Records come from this CPU path (`device: cpu`,
`deterministic: true`).

**Codes added to §7.1:** `EXP_CONTROLS_MISSING`, `EXP_PARAM_INVALID`, `EXP_RIGID_WALL_NOT_FOUND`, `EXP_MATERIAL_UNSUPPORTED`,
`EXP_MESH_UNSUPPORTED`, `EXP_MESH_MISSING`, `EXP_RESULTS_MISSING`, `EXP_RESULT_STALE`, `EXP_ARTIFACT_NOT_FOUND`, `EXP_SUMMARY_MISMATCH`,
`EXP_SOLVER_FAILED`, `EXP_GPU_FALLBACK` (warning).

### 13.4 Verification (RS-8a)

Measured 2026-10-19, Rust CPU path. Closed form: ρc₀vA = 39 623 N, 2L/c₀ = 79.246 µs.

| VC | Test | Measured | Tolerance |
| -- | ---- | -------- | --------- |
| VC-EXP-67a (bar, ν = 0, hex8 2 × 2 × 80) | `benchmarks.rs` `vc_exp_67a_elastic_bar_on_a_rigid_wall_nu_zero` | plateau 39 643 N (+0.05 %); contact 79.28 µs (+0.05 %); rebound 10 m/s; max \|energy error\| 0.51 % | 3 %; 3 %; 3 %; 2 % |
| VC-EXP-67a (plan bar, ν = 0.3) | `vc_exp_67a_validation_plan_bar_nu_0_3_within_the_pack_tolerance`; server `explicitRunNative.test.ts` (commands → `explicit_run` → record → report, 4 × 4 × 80) | plateau 39 646 N (+0.06 %); contact 80.26 µs (+1.3 %); energy error 0.43 % | VC-EXP-50: 3 % / 3 % |
| VC-EXP-67a (tet4, ν = 0, Kuhn split) | `tet4_bar_matches_the_closed_form` | plateau 39 644 N (+0.05 %); contact 79.17 µs (−0.10 %) | 5 % |
| VC-EXP-67b (drop) | `vc_exp_67b_free_fall_reaches_the_floor_at_the_closed_form_time_and_speed` (10 mm drop) | v_z = √(2gh) within 0.5 %; kinetic energy = gravity work to 1e-6 | VC-EXP-51: 0.5 % |
| Patch / objectivity | `rigid_translation_and_spin_are_stress_free`; hex8 identities (`Σ x_iI B_jI = V δ_ij`, `γ_α·x_i = 0`, unit-cube `B = ±¼`) | translation at round-off; 1 mrad spin < 0.5 MPa (E θ²/2 = 0.1 MPa) | — |
| Plasticity | `johnson_cook_bar_yields_at_the_wall_and_caps_the_elastic_wave`; `radial_return_lands_on_the_johnson_cook_surface` | von Mises ≤ flow stress everywhere; plastic only near the wall | 1e-9 rel |
| Failure / erosion (RS-8b, TR-EXP-21) | `material.rs` `johnson_cook_damage_erodes_when_the_plastic_strain_reaches_the_failure_strain` (erodes at ε_p = D1 when D2 = 0; VC-EXP-21.a ε_f = 1.74690296571 at 1/3); `johnson_cook_failure_erodes_the_elements_at_the_wall_and_the_run_continues`; server `explicitRunNative.test.ts` (100 m/s, `failedElements` > 0) | as stated | 1e-9 |
| Mass scaling | `selective_mass_scaling_raises_every_element_to_the_target_step` | 4× step → 15× added mass, step = target | 1e-9 |
| Determinism | `runs_are_bit_identical_across_repeats_and_thread_counts`; server test (same artifact hash twice) | bit-identical | exact |
| Job contract | `tests/job.rs` | outputs hashed, events, refusals | exact |
| VC-EXP-10/11/12/20/21 | `tests/unit/cae/explicit/quickCheck.test.ts` (`hand_check`) | generator values | 1e-9 |

Test material constants are synthetic (validation pack inputs, Q7): no Johnson–Cook constants are published in any library.

### 13.5 Remaining (RS-8b, RS-8c)

- **RS-8b:**
  - wgpu kernels: **built 2026-10-20** (§13.6).
  - Johnson–Cook failure and erosion: **built 2026-10-19** on the CPU path (`set_johnson_cook_failure`, §13.1). D1–D5 stay in the
    explicit set-up: PHY-02 has no failure-law slot (§13.9).
  - Temperature (adiabatic heating) for T*: **built 2026-10-20** (§13.9).
- **RS-8c:** penalty contact on `llull-bvh`, self contact and Coulomb friction, Belytschko–Tsay shells with Johnson–Cook: **built
  2026-10-20** (§13.7, §13.8).
- **Hand-off MVP (M2–M4):** deck writers, readers, OpenCourant run, import. RS1 lists the hand-off as the alternative path, not RS-8
  work: out of scope of RS-8 (unchanged plan).

### 13.6 As built: RS-8b GPU kernels (2026-10-20)

`solver/crates/llull-explicit/src/explicit.wgsl` + `gpu.rs` (feature `gpu`; `llull-compute --features gpu`). Per cycle:

1. `kick`: per-node velocity, stonewalls, positions.
2. `element`: hex8 / tet4 kinematics, Jaumann + J–C return + failure, bulk viscosity, hourglass, element eigen step.
3. `gather`: per-node internal force over a precomputed node → (element, local node) incidence in element order.
4. `min_step`: one-workgroup fixed tree.
5. `commit`: external work, x ← x_new, v ← v_new.

| Topic | As built |
| ----- | -------- |
| Precision and operations | f64 throughout (wgpu `SHADER_F64`; an adapter without it is a reason, not an error). exp / log / pow run in f32 because SPIR-V GLSL.std.450 has no 64-bit form: Johnson–Cook terms, `V^{1/3}`, `V^{2/3}`. No atomics. |
| Host step control | Same as the CPU path. One f64 read-back per cycle (the minimum step). History samples read the per-node / per-element accumulators and add them in node / element order. |
| `device` handling | `gpu` or `auto` runs the kernels when the binary has the feature and the adapter has `SHADER_F64`; otherwise the CPU twin runs with warning `EXP_GPU_FALLBACK` (reason in the message). `result.json` records `device` and `adapter`. |
| Determinism | Two GPU runs are bit-identical on one device and driver (`deterministic: true`; tested in the crate and through `explicit_run`). They are **not** bit-identical to the CPU twin, which stays the reference (RS1 §2 rule 3). |

**GPU vs CPU twin** (`tests/gpu.rs`, RTX 4080 Laptop, Vulkan), relative to the peak:

| Case | Agreement | Asserted |
| ---- | --------- | -------- |
| Elastic bar (2 × 2 × 80 hex8) | same cycle count; wall force 1.8e-9, velocity 2.5e-9, von Mises 1.6e-9 | 1e-7 |
| tet4 bar | 6.8e-9 | 1e-7 |
| Johnson–Cook erosion | same 8 eroded elements, wall force 1.3e-8 | wall force 1e-3; plastic-strain gap ≤ 4 % of ε_f |
| Through `explicit_run` (`explicitRunNative.test.ts`) | wall force < 1e-7, same artifact hash twice | as stated |

Erosion is a threshold event: the f32 rate log can move a D = 1 crossing by one step (one plastic increment, 7.3e-4), after which the
eroding front differs locally. Hence the looser bounds for that case.

**Wall time (VC-EXP-67, measured):** 10 240 hex8, 754 cycles, release build: CPU twin 35.5 s, GPU 4.96 s (including set-up).
Reproduce with `cargo test --release --features gpu --test gpu -- --ignored --nocapture`.

### 13.7 As built: RS-8c penalty contact (2026-10-20)

Source: [E2] Ch. 29, with every equation read from rendered page images (PDF pages 650–690), plus [E3] for keyword defaults. Code:
`solver/crates/llull-explicit/src/contact.rs` (the CPU path, and the host part of the GPU cycle since RS-8, §13.9).

| Item | As built | Source |
| ---- | -------- | ------ |
| Surfaces | exterior faces of the solid elements of the parts (hex8 quads, tet4 triangles), oriented outward | [E2] §29.6 (segments) |
| Search | `llull-bvh` box tree over the master segments, rebuilt every cycle; new query `Bvh::overlapping` (all boxes within a radius, ascending) | the manual re-sorts every 10–15 cycles (§29.12); every cycle is conservative |
| Contact point | `∂r/∂ξ·(t − r) = ∂r/∂η·(t − r) = 0`: 3 least-squares, then ≤ 10 Newton iterations; `MAXPAR` 1.025 | Eqs. 29.10–29.13; [E3] *CONTACT MAXPAR |
| Penalty | `l = n·(t − r) < 0`; `f_s = −l k n` on the slave, `−φ_i f_s` on the master nodes; `k = f_si K A²/V` (solids), `f_si` = SLSFAC 0.1 (named default), stiffness = min(master, slave) | Eqs. 29.14–29.18; [E3] *CONTROL_CONTACT SLSFAC, PENOPT |
| Kinds | `surface_to_surface` (both ways, symmetric); `nodes_to_surface` (one way, slaves → master); `self` | [E3] *CONTACT Remark 4; [E2] p. 29-15 (type 5); §29.13 |
| Self exclusion | a node never contacts a segment of an element it belongs to | stricter than [E2] §29.12.1 (segments containing the node) |
| Friction | `F_y = μ\|f_n\|`, `Δe = r^{n+1}(ξ^{n+1}) − r^{n+1}(ξ^n)`, `f* = f^n − kΔe`, return to `F_y f*/\|f*\|`, `μ = μ_d + (μ_s − μ_d)e^{−c\|v\|}` | Eqs. 29.25–29.31 |
| Contact energy | `−Σ f_c·½(Δx^{n−½} + Δx^{n+½})`; enters the energy balance (`contact` column, `contactRatioMax`, optional `contactLimit`) | central-difference work, same form as the wall energy; [E2] Eq. 29.23 is the solver's own form |

**Deviations from the printed equations, flagged.**
- The printed Newton Hessian term is `r·r,ξη`; the exact `(r − t)·r,ξη` is used.
- The printed least-squares right-hand side `r − t` is applied with the descent sign.
- The printed `n × [t − r]` in Eq. 29.14 is a dot product.
- Projecting the old friction force and the slip onto the current tangent plane is llull's choice; the manual does not say.

**Selection rule (llull, measured necessary).**
- A penetration counts only when it is deeper than 1e-9 × the master element's thickness `V/A` and shallower than half of it.
- The segment a node touched last cycle keeps it while still penetrated; otherwise the shallowest penetration wins.
- Without the round-off tolerance, the edge nodes of two colliding bars picked the coplanar side faces of the other bar. Only about 22 % of the momentum transferred, and the bars passed through each other.
- Symmetric contact of a body sliding on a flat surface lets the surface nodes in its bottom plane catch its leading face. Use `nodes_to_surface` with the sliding body as slave, the usual set-up for that case.

**Verification** (`tests/contact.rs`, `tests/unit/cae/explicit/contact.test.ts`, `server/tests/explicitRunNative.test.ts`):

| Case | Closed form | Measured | Asserted |
| ---- | ----------- | -------- | -------- |
| Two identical bars, ν = 0, 10 m/s, 0.1 mm gap | velocities exchange (A → 0, B → 10 m/s); momentum conserved | A 142 mm/s, B 9 858 mm/s; momentum to round-off; energy error 1.4e-4; contact energy left 1.3e-4 of KE₀ | exchange 5 %, momentum 1e-6 |
| Self contact on the same bars (one part) | the two-surface answer | same mean velocities to 1e-6 | 1e-6 |
| Translating one-element-thick plate with self contact and friction | stress free, no contact | contact energy 0, von Mises < 1e-6 MPa | as stated |
| Coulomb block, μ = 0.5, v₀ = 0.15 m/s, gravity, fixed plate, `nodes_to_surface` | stopping distance v₀²/(2μg) = 2.294 mm, then at rest | 2.294 mm, 0.00 mm/s (v₀ = 0.5 m/s: 25.493 vs 25.493 mm) | 5 %; < 2 % of v₀ |
| Two boxes through commands (`add_contact`, `explicit_run`) | σ = ρc₀v/2 = 198 MPa in the struck bar half a contact time after impact | plateau within 10 %, energy error < 3 % | 10 %, 3 % |

The Coulomb block is the classical result that the Abaqus 2017 Verification Manual problem "Friction models in Abaqus/Explicit" checks:
deceleration μg, stop at v₀²/(2μg), t = v₀/(μg) (abaqus-docs.mit.edu 2017, simaver-c-expfricmodels, page summary read).

**Fixed DOFs.** `fixed` (u8 per DOF, velocity held at 0) is part of the job contract and is used by the friction benchmark. The 05 supports
map onto it since RS-8 (§13.9).

**Drop-test template on the own solver.** `validation/plans/exp_drop_box_llull.plan.json` builds the VC-EXP-51 set-up from built
commands: 50 mm aluminium-like box 1.2 m above a rigid floor, gravity, `structured_hex` 12.5 mm, `llull_explicit`.
`explicitRunNative.test.ts` runs it through `explicit_run`: first floor contact within 0.5 % of √(2h/g) = 0.4947 s; kinetic energy
and gravity work before contact equal ½m(gt)² within 0.5 %.

### 13.8 As built: RS-8c Belytschko–Tsay shells (2026-10-20)

Source: [E2] Ch. 9 (pp. 9-1 to 9-11), §13.4, §22.3 and §25.3, read from rendered pages; [E3] *SECTION_SHELL, *CONTROL_SHELL and
*HOURGLASS for defaults. Code: `solver/crates/llull-explicit/src/shell.rs` (element) and `shells.rs` (time-loop driver). CPU path, and
the host part of the GPU cycle since RS-8 (§13.9).

| Item | As built | Source |
| ---- | -------- | ------ |
| Frame | corotational `ê3 = (r31 × r42)/\|…\|`, `ê1 = (r21 − (r21·ê3)ê3)/\|…\|`, `ê2 = ê3 × ê1`, at the mid-step geometry; stresses live in it, so no Jaumann rotation | Eqs. 9.1–9.6 |
| Rates | one point at the centre: `d̂x = B1 v̂x + ẑ B1 θ̂y`, `d̂y = B2 v̂y − ẑ B2 θ̂x`, `2d̂xy = B2 v̂x + B1 v̂y + ẑ(B2 θ̂y − B1 θ̂x)`, `2d̂xz = B1 v̂z + ¼Σθ̂y`, `2d̂yz = B2 v̂z − ¼Σθ̂x` | Eqs. 9.22a–g |
| `B1`, `B2` | `∂N/∂x̂`, `∂N/∂ŷ` at ξ = η = 0 from the centre Jacobian. A unit test proves it equals the closed form `(1/2A)[ŷ24, ŷ31, ŷ42, ŷ13]` that the research reconstructed | Eqs. 9.18–9.22; the closed form is not printed in [E2] |
| Thickness | Gauss–Legendre, `points` 1–5 (default 2, NIP) | [E3] *SECTION_SHELL |
| Resultants, forces | `f^R = Σwσ̂`, `m^R = −Σwẑσ̂`; nodal forces / moments Eqs. 9.25–9.30 with κ = 5/6 | Eqs. 9.23–9.30; κ = 5/6 is the SHRF value [E3] suggests for isotropic materials (its default is 1) |
| Hourglass | Belytschko–Tsay: `τ_I = h_I − (h·x̂_a)B_aI`, rates Eqs. 9.33–9.35, `Q̇` Eqs. 9.36–9.38 with r = 0.1 (QM default, QB = QW = QM), `Q^{n+1} = Q^n + ΔtQ̇` (Eq. 9.39, implemented as printed), forces Eqs. 9.40–9.42 | [E2] §9.4. The manual calls these "viscosity stresses" but Eq. 9.39 integrates them like a stiffness (flagged) |
| Plane stress | `Δε̂zz` from the elastic estimate (Eq. 22.3.18); when the point yields, secant iterations on it around the J2 / Johnson–Cook return (Eqs. 22.3.20–22.3.22, tolerance 1e-4, ≤ 10) | [E2] §22.3; *CONTROL_SHELL MITER |
| Time step | `L_s/c`, `L_s = A/max(L1..L4)`, `c = √(E/(ρ(1 − ν²)))` | Eqs. 25.13–25.15 |
| Mass, inertia | `ρAt/4` per node; rotary inertia `αM`, `α = max(t²/12, A/8)`; angular velocities by central difference on the lumped scalar inertia; rotational kinetic energy in the balance | Eqs. 13.51–13.57 (mid-surface specialisation) |

Built since (§13.9): warping stiffness, shells in contact, shell erosion. Not built: Lobatto points, shell thickness change.

**Set-up.** `set_explicit_shell {analysisId, entityId, shell, points?}` marks an unrotated box part whose smallest dimension is at
most 1/4 of the others. It is meshed on its mid-surface across the two largest dimensions under `structured_hex`; `fea_mesh` with shells
is `EXP_MESH_UNSUPPORTED`. The job contract adds `shell4`, `shellThickness`, `shellPoints` and `fixedRotation`;
`result.json` `elements` adds `shell4`.

**Verification:**

| Case | Closed form | Measured | Asserted |
| ---- | ----------- | -------- | -------- |
| Cantilever strip 100 × 10 × 1 mm, ν = 0, 20 × 2 shells, root fixed, gravity applied suddenly | Euler–Bernoulli f₁ = (1.8751²/2π)√(EI/(ρAL⁴)) = 81.54 Hz (standard beam theory, not read from a source this session) | 82.03 Hz (+0.6 %) from twice the first kinetic-energy minimum; energy error 6.9e-6 | 3 % |
| Membrane stretch (unit test) | σxx = E/(1−ν²)·ε, σyy = νσxx, σzz = 0 | exact to 1e-6 | 1e-6 |
| Spinning strip (1 mrad) | stress free | < 0.5 MPa (E θ²/2 = 0.1) | 0.5 MPa |
| Johnson–Cook membrane, plane stress | von Mises = flow stress, σzz = 0 | within 1e-3 | 1e-3 |
| Shell plate falling flat on the floor (`exp_shell_plate_llull` plan through `explicit_run`) | wall impulse = m·v | 0.03925 N·s = m·v | 2 % |

### 13.9 As built: RS-8 completion (2026-10-20)

Sources read from rendered pages of [E2] (LS-DYNA R14 Theory Manual) and the [E3]/[E4] keyword manuals, unless the row says otherwise.

| Item | As built | Source |
| ---- | -------- | ------ |
| Adiabatic heating | `ΔT = β σ_y Δε_p / (ρ c_p)` per point, explicit in T after each J2 return (`σ_y Δε_p` = plastic work per volume of the radial return); flow stress × `(1 − T*ᵐ)`, `T* = (T − T_r)/(T_m − T_r)` clamped to [0, 1]; failure strain × `(1 + D5 T*)`; start at the J–C transition temperature (job `initialTemperature` overrides) | [E4] *MAT_107 Eq. 107.21 and its TQC entry ("portion of plastic work converted into heat (normally taken to be 0.9)"); [E2] Eq. 22.15.1 |
| β | `DEFAULT_TAYLOR_QUINNEY` = 0.9, named (AF-31); `set_adiabatic_heating {analysisId, material, taylorQuinney?, enabled?}` | [E4] *MAT_107 TQC |
| c_p | the material's PHY-01 cp model, in the case unit system, through the thermal module's `propertyTable`; a T-table is read at each point's temperature every update since §13.10; none -> `EXP_MATERIAL_NO_CP` | llull rule |
| Shell erosion | a shell whose every thickness point reached J–C damage 1 carries no force or moment and leaves the step computation; its nodes keep their mass and inertia (the hex rule of §13.1 per point, the element once all points failed) | llull rule, consistent with §13.1 |
| Warping stiffness (BWC) | the Belytschko–Leviathan projection `P = I − R(RᵀR)⁻¹Rᵀ` on the 24 element-frame nodal velocities before the rates and on the forces / moments after (internal power invariant). R: 3 rigid rotations about the centroid (translations `e_a × x̂_I` are orthogonal to the rigid translations there) and 4 nodal drills about the shared, area-weighted nodal normals. Job `shellWarping`, default on (LS-DYNA's BT default is off) | [E2] §11.6 Eq. 11.28; [E3] *CONTROL_SHELL BWC = 1 with PROJ = 1 ("the full projection", recommended in its Remark 1); nodal-normal drills: Belytschko–Leviathan elements carry nodal fibers, and the Radioss theory page states the drill projection about the nodal normal (help.altair.com, One-Point Quadrature Shell Element, read through a page summary) |
| Shells in contact | every shell of a contact part is a two-sided mid-surface segment, offset by half its thickness; slave nodes carry half the largest thickness of their shells; penetration `\|g\| − (h_m + h_s)` against shells, `g − h_s` against solid faces; shell segment stiffness `k = f_si K A / max(shell diagonal)` | [E2] §29.8.2, Figs. 29.11–29.13, Eq. 29.19 |
| GPU path | fixed DOFs: a mask in the kick kernel. Contact and shells: a deterministic hybrid cycle in this round (host routines on read-back positions), replaced by WGSL kernels in §13.10. Heating, (1 − T*ᵐ) and D5 in the kernels | llull design (RS1 §2 rule 3: no float atomics, fixed-order gathers) |
| 05 supports | `buildExplicitJob` maps `fixed` (translations; and rotations of shell nodes), `pinned` (translations) and `displacement` dofs of 0 onto the job's fixed DOFs: the box face of the part nearest each `facesNear` point (structured hex) or the nearest node to each `pointsNear` point, else the `fea_mesh` node set `C_<id>`. Edge / plane targets -> `EXP_CONSTRAINT_UNSUPPORTED`; symmetry and motion histories since §13.10 | 05 constraint model |
| Artifact | `fields.f64` carries 7 values per element (temperature after the failed flag); `fe_explicit` gains `temperature`, the summary `maxTemperature` (K) | — |

**Decision: D1–D5 stay in the explicit set-up.** PHY-02's `ConstitutiveSet` has the slots elastic, hyperelastic, plastic, viscoelastic,
creep and rate, and no failure slot. Adding one is a PHY-02 schema change outside RS-8, so the constants stay in
`set_johnson_cook_failure` (always with their source, Q7).

**Left open by this round, closed in §13.10:** the BWC fiber coupling and transverse shear, the WGSL contact and shell kernels, symmetry
supports and prescribed motion, temperature-dependent c_p in the run.

**Verification:**

| Case | Closed form / reference | Measured | Asserted |
| ---- | ----------------------- | -------- | -------- |
| Heating, uniform plastic flow, T_m far | `ΔT = βAε_p/(ρc_p)` | relative error < 1e-9 | 1e-9 |
| Heating with linear softening (m = 1, T_m = 600 K) | `T − T_r = (T_m − T_r)(1 − exp(−βAε_p/(ρc_p(T_m − T_r))))` | within 2e-3 | 2e-3 |
| Twisted beam (MacNeal–Harder geometry: L 12, b 1.1, t 0.32, 90°, E 29e6, ν 0.22), 12 × 2 shells, sudden uniform load along the tip width | static work `w²/(4E)∫(L−s)⁴c(s)ds + w²L³/(3κGA)` (unit-load integration over the rotating section; the same integration for a tip load gives 5.426e-3 vs the MacNeal–Harder 5.424e-3 [MacNeal & Harder 1985, values read through the Altair SimSolid verification page]); time mean of the external work over whole periods | projected +1.79 %, plain BT +80.5 % ([E2] Fig. 9.2: BT fails, BWC does not) | 5 %; plain ≥ 4× the error |
| Warped element in rigid rotation | force free | plain 5.0e-3, projected 2.7e-6 (straight-line path stretch) | projected < 1e-3 plain |
| Two shell plates (t = 1, centre gap 3 mm, 10 m/s) | contact at `(d − t)/v` = 2e-4 s (mid-surfaces: 3e-4 s); momentum conserved | onset 2.007e-4 s; momentum to 1e-9 | onset within one history interval (1 µs) |
| Shell plate on a hex block | contact at `(d − t/2)/v` = 1.5e-4 s | 1.505e-4 s; momentum to 1e-9 | as above |
| Shell erosion (strip pulled at 1000/s, ε_f = 0.01) | eroded shells carry no stress, past ε_f | 2 of 16 eroded | — |
| 05 supports in the job (unit) | the nodes of the face / point / node set, the right dofs; refusals | as asserted | exact |
| GPU vs CPU twin | fixed DOFs; shells (cantilever, no solids); heating; contact | 1.4e-9; 2.7e-15; 3.9e-8 K of a 16 K rise; bar mean velocity 3.3e-4 of v, contact energy 3.5e-4 | 1e-7; 1e-9; 1e-4 of the rise; 1e-3 |
| Native e2e (`explicitRunNative.test.ts`) | a held, heated plastic bar through commands heats; the GPU path matches the CPU twin's temperatures | — | 1e-4 of the rise |

Contact GPU tolerance: contact is a threshold event, like erosion. The edge nodes of one bar lie on the plane of the other bar's side
faces, within the round-off cut (1e-9 of the segment depth, ~2.5e-9 mm), while the twins' positions differ by ~1e-8 mm, so such a pair can
flip at impact (the first energy row apart is the first contact row). Raising the cut is no fix: a block resting under gravity penetrates
less than 1e-6 of the depth (the friction benchmark fails with 1e-6). The physical quantities are bounded instead, and the GPU run conserves
momentum on its own (1e-9).

**Timing** (`tests/gpu.rs`, ignored tests, sequential, RTX 4080 Laptop, Vulkan): two bars in contact, 20 480 hex8, 286 cycles: CPU twin
49.2 s, GPU hybrid 4.49 s; the RS-8b bar, 10 240 hex8, 754 cycles: CPU twin 29.9 s, GPU 3.79 s (WGSL contact: §13.10).

### 13.10 As built: RS-8 closing round (2026-10-20)

RS-8 is complete with this round: nothing of the RS1 RS-8 row stays open. Sources as in §13.9 (rendered [E2] pages unless stated).

| Item | As built | Source |
| ---- | -------- | ------ |
| WGSL shell kernels | `explicit_shell.wgsl`: angular-velocity kick; nodal normals (per-shell diagonal cross product, shell-ordered per-node gather); one thread per shell porting `shell.rs` / `bwc.rs` / `projection.rs` (frame, gradients, 7 × 7 Gauss–Jordan projection, fibers, edge shear, plane stress through `update_point`, hourglass, erosion); forces into the element force slots after the solids so the existing fixed-order gather adds them; moments by a shell-ordered gather | llull port of §13.8–§13.9 |
| WGSL contact kernels | `explicit_contact.wgsl`: one thread per slave (pass-major, the CPU order) on its candidate list: projection (Gauss–Newton then Newton), MAXPAR, offsets, the kept / shallowest selection, penalty, Coulomb friction state; a per-node gather over host-built entries (the slave's own force, then −φ_k f of each slave whose selected segment holds the node) in the order `Contacts::forces` adds them | llull port of §13.7, §13.9 |
| Candidate search | stays on the host BVH (`Contacts::candidates`) with the margin 2δ, δ = ¼ of the contact reach; `min_step` reduces the largest node motion since the search and the host searches again once it passes δ: a pair within reach now was within reach + 2δ at the search, so the lists contain every candidate of the CPU search at every cycle | llull rule (coordinator's option: host search, uploaded with a safety margin) |
| BWC fibers | nodal fibers = the shared nodal normals; z-linear rates `b^c v̂ + b (ω × p)` (Eqs. 9.55–9.59); `b^c` = the exact centre derivative of the fiber-shifted gradients (the printed leading term of Eq. 9.60 over 2A plus the change of the area; the manual leaves "the details" to the Belytschko papers); power-conjugate forces (`S = ∫ẑσ` on `b^c`, moments `p × c`), element stiffness symmetric to 1e-12 | [E2] §9.6 Eqs. 9.55–9.60 |
| BWC transverse shear | tangential shear per side `(ŵ_J − ŵ_I)/L + ½(θ_I + θ_J)·r(t)` (Eq. 9.65), corners from their two sides solved on the side tangents (Eqs. 9.63–9.64; equal to the printed projection sum on rectangles), centre value with N_I = ¼ (Eqs. 9.61–9.62); signs fixed so a rigid rotation is strain free (the printed ones follow Fig. 9.4) | [E2] §9.6 Eqs. 9.61–9.65 |
| Symmetry supports | 05 `symmetry`: the translation normal to its plane, plus the two in-plane rotations on shell nodes; the plane is the box face of the target (structured hex) or the axis on which the fea_mesh node set is flat; otherwise `EXP_CONSTRAINT_UNSUPPORTED` | llull mapping of the 05 constraint |
| Imposed motion | `add_imposed_motion / delete_analysis_item` (§3 `imposedMotions`, §4): velocity or displacement curve `[[t s, value], …]` of one dof on box-face / near-point nodes, case units, piecewise linear and constant outside, one motion per dof; counts as excitation. Solver: after the fixed dofs, `v^{n+½} = v(t^n + Δt/2)` or `(u(t^{n+1}) − (x^n − x^0))/Δt`; the reaction work `m(v_imposed − v_pred)/(½(Δt_prev + Δt)) · ½(Δt_prev v^{n−½} + Δt v^{n+½})` enters the external work; in the WGSL kick too. A non-zero 05 static displacement is refused with a pointer to it | spec §3 / §4; TR-EXP-71 "imposed velocity" |
| c_p(T) | the PHY-01 cp(T) table in K goes to the job (`specificHeatTable`) and is interpolated linearly at each point's temperature every update (clamped at its ends), CPU and WGSL (`cp_table`) | §13.9 heating |

**Not part of RS-8** (decided at close, not open RS-8 work): rounded shell edges in contact ([E2] §29.8.3 describes them as LS-DYNA
behaviour, not a contact-algorithm requirement) and shell thickness change ([E2] §29.8.2: "accounted for if and only if the shell thickness
change option is flagged in the input"); both are options for a later physics-19 row. The OpenCourant / Radioss hand-off (PHY-19 M2–M4) is
the alternative path of RS1, outside RS-8.

**Built later (RS-PHY19, both opt-in job flags, default false, CPU path; a GPU request falls back with `EXP_GPU_FALLBACK`):**
`shellThicknessChange`: `t^{n+1} = t^n exp(dt · mean_z d̂zz)`, `d̂zz` the plane-stress through-thickness rate of each point (`−ν/(1−ν)(d̂xx + d̂yy)`
elastic; when the point yields, the converged plane-stress secant root (σzz = 0 after the return mapping, elastic part included;
`−(d̂xx + d̂yy)` is its upper bracket; the secant stops after 10 iterations or at 1e-4 relative)), used by the shell internal force and the contact half thickness; mass is kept.
`shellRoundedEdges`: a free shell edge (shared with no other shell) contacts as a half cylinder of radius `t/2 + slave half thickness`, force
radial from the nearest edge point, joining the flat slab continuously at the segment boundary. [E2] §29.8.2 / §29.8.3 give the flag and the
behaviour but no formulas: both models are llull's. Mass and rotary inertia stay at their initial values; t is capped at 2 t0. The flags
(with `shellWarping`, default on) are `set_explicit_controls` options (`shellWarping`, `shellThicknessChange`, `shellRoundedEdges`; absent = solver
default) passed into `job.json` by `explicitJobFiles`; with `shellThicknessChange` `result.json` has `shellThickness` (final thickness per shell), the
artifact and summary `shellThickness` per shell part `{shells, minRatio, maxRatio}` (t / t0), shown by `analysis_report` view `explicit` as `result.shellThickness`. Free edges are
fixed at start-up: they are not recomputed when a neighbour shell erodes.

**Verification:**

| Case | Closed form / reference | Measured | Asserted |
| ---- | ----------------------- | -------- | -------- |
| Linear c_p(T) (`c0 + c1(T − T_r)`) | `ΔT = (−c0 + √(c0² + 2c1βAε_p/ρ))/c1` | 1.79561 K vs 1.79552 K (5e-5); constant c_p would give 2.146 K | 1e-3 |
| Bar pulled at 10 m/s by an imposed velocity (ν = 0) | `σ = ρ c0 v` = 396.23 MPa behind the front | 396.17 MPa; energy balance 0.6 % with the reaction work | 2 % |
| Same, displacement form `u = v t` | the same run | identical to 1e-6 of σ | 1e-6 |
| Half hex bar on a wall, symmetry plane x = 5 | `F_full = 2 F_half` | 5e-15 of the peak | 1e-9 |
| Half shell cantilever, symmetry plane y = 5 (uy, rx, rz held) | the full strip | tip speed and internal energy to ~3e-13 | 1e-6 |
| Twisted beam, BWC (projection + fibers + edge shear), both loads | beam-theory static work (§13.9), time mean over ~20 periods | tip-width load −2.24 %, tip-normal load +1.23 % (projection only: −0.32 % / +2.74 %; plain BT +82.9 % / +25.8 %) | 5 % |
| `fiber_gradients`, `edge_shear` (unit) | finite differences; rigid rotations strain free; linear fields exact; rectangle = one-point form | 1e-7 / 1e-12 | as measured |
| GPU vs CPU twin, WGSL kernels | friction (Coulomb block, 4 ms); shell plate on a block; twisted beam (BWC); plastic shell strip with erosion; imposed motion; c_p table | 2.9e-6 of v; 2.9e-9; 1.8e-14 of the tip speed; 1.2e-15, same eroded set; 7.7e-10; 4.6e-8 K of 16 K | 1e-4; 1e-3; 1e-9; 4 % of ε_f, same set; 1e-7; 1e-4 of the rise |
| Two-bar contact twin | as §13.9 (threshold event at coplanar edges) | bar mean velocity 3.3e-4, contact energy 3.5e-4 (unchanged from the hybrid) | 1e-3 |
| Native e2e | a bar pulled by `add_imposed_motion` through commands and the job contract | von Mises behind the front = ρ c0 v | 5 % |
| 05 supports and imposed motions (domain-cae unit, `supports.test.ts`, `heating.test.ts`) | the plane / face / node-set dofs; curves in case units; refusals; is pure | as asserted | exact |

**Timing** (`tests/gpu.rs`, ignored, sequential, RTX 4080 Laptop, Vulkan): two bars in contact, 20 480 hex8, 286 cycles: CPU twin 43.1 s,
GPU (WGSL contact) 2.69 s (the hybrid of §13.9 took 4.49 s); the RS-8b bar, 10 240 hex8, 754 cycles: CPU twin 28.5 s, GPU 3.88 s.

### 13.11 As built: time histories (EXP-TH, 2026-11)

`add_time_history {analysisId, name, kind: node|part|rigid_wall, target? (node: facesNear / pointsNear through `feaTargetSchema` + `targetProblem`), partId?, wallId? (an `rw-` id or the wall name, stored as the id), quantities[], intervalS?}` (`explicit/timeHistoryCommand.ts`) stores `ExplicitSpec.timeHistories` / `timeHistoryOrder` (ids `th-<step>.<k>`; at most 32; unique names; no repeated quantity; `intervalS` in (0, endTime] and endTime / interval ≤ 100 000, absent = the case `historyIntervalS`, never written as a default; the same cap holds for `set_explicit_controls` historyInterval, the Rust `check()` / controls (`NATIVE_JOB_INPUT`) and the slice load, which also rejects duplicate names, repeated quantities and a wall history whose `wallId` is not in the case). `delete_analysis_item` removes a `th-` id; deleting a wall drops its wall histories. Slice validation in `explicit/model.ts`. The requests are part of `explicitInputHash`: a change makes a recorded run stale. Not written as Radioss `/TH/*` cards (no deck writer exists; OpenCourant stays refused): the native path is the target.

| Kind | Quantities (analysis units) | Definition |
| ---- | --------------------------- | ---------- |
| node | `displacement` (from the initial position), `velocity`, `acceleration` (3 components) | unweighted mean over the target's mesh nodes (a `facesNear` face, or the nodes nearest `pointsNear`) |
| part (solid elements) | `kinetic_energy`, `internal_energy`, `mass`, `momentum` (3) | element-owned lumped masses (an exact partition of the model mass), stress work of the part's elements (hourglass energy excluded), mass after mass scaling; a part meshed as shells is refused `EXP_TIME_HISTORY_INVALID` |
| rigid_wall | `normal_impulse`, `normal_force`, `energy` | cumulative momentum the model gave the wall (≥ 0); impulse gained since the previous sample / spacing (0 at t = 0, whose impulse already holds the first step); cumulative stonewall energy of that wall |

Units: length, length/s, length/s², mJ or J, t or kg, `N*s` (momentum, impulse), N.

**Solver** (`llull-explicit/src/history.rs`; job field `timeHistories` with nodes resolved host-side to mesh node ids, part index, wall index; `deny_unknown_fields` kept). **Sampling rule:** samples sit at the exact integer multiples `k · interval` (k = 0 … end time; interval per request, default the controls' history interval). The solver's states exist at its steps; the value at `k · interval` is the LINEAR INTERPOLATION between the two integer-step states that bracket it (never a nearest-step snap, never extrapolated), so a constant-velocity displacement is `v · t` to round-off. The integer-step state at `t^n` is `x^n`, `v^n = ½(v^{n−½} + v^{n+½})` (`v^0` = the initial velocity), `a^n = (v^{n+½} − v^{n−½}) / (½(Δt^{n−½} + Δt^{n+½}))`; the last state is the end time. Several samples may fall inside one step. Output `histories.json` `{version, series: [{name, quantity, components, times[], values[]}]}` (components numbers per time) with its sha256 in the `done` event; `result.json` gains the manifest `histories` `[{name, quantity, components, samples}]` (both absent without a request, so existing outputs are byte-identical). Recording is the CPU path: a `device: gpu` request with histories runs the CPU twin and warns `EXP_GPU_FALLBACK`.

**Host.** `buildExplicitJob` resolves the requests (`explicit/historyJob.ts`; unresolvable target, vanished part or wall, shell part -> `EXP_TIME_HISTORY_INVALID`); `explicitJobFiles` writes them into `job.json`; `explicit_run` reads `histories.json` (sha-checked like the other outputs) into the `fe_explicit` artifact (`histories`: id, name, quantity, components, unit, t, values); the recorded summary carries `histories` per request id with each quantity `recorded` (samples, peak |value|) or **`EXP_TIME_HISTORY_NOT_RECORDED`** when the solver output has no series for it (a binary that does not record them, or a missing file: never silently empty). Read-only query `explicit_time_history {analysisId, history (id or name), quantity?, offset?, limit?}` pages a series (at most 2000 samples a call, `total` = full count, vectors as [x, y, z] rows) from the artifact re-verified against the recorded summary; without a trusted run it returns the state and problem and no series. An older `llull-compute` rejects a job that carries `timeHistories` (`NATIVE_JOB_INPUT`), so the case fails loudly rather than silently ignoring the request.

**Verification.** Rust: free flight (displacement = v·t, acceleration 0, kinetic energy and momentum constant), an elastic bar on a rigid wall (wall impulse = Δ momentum = 2 m v within 3 % at ν = 0; stonewall energy ≥ 0 and non-decreasing; impulse(T) = impulse(0) + ∫ force dt (impulse(0) = 0 unless the wall is in contact at t = 0); internal energy peaks at the initial kinetic energy and is released), sub-step and multi-step intervals, job outputs, refusals (`tests/history.rs`, `tests/job.rs`). TS: `tests/unit/cae/explicit/timeHistory.test.ts`, `timeHistoryRun.test.ts`; real binary: `server/tests/explicitRunNative.test.ts` (impulse within 6 % of 2 m v at ν = 0.3 and within 1 % of the momentum change). Open: the Radioss `/TH/*`, `/TFILE`, `/TH/TITLE` deck cards and a `th_to_csv` reader (no writer or OpenCourant path exists); GPU recording (owner / GPU lane).

**EXP-TH-b (2026-11): shell parts and contacts.** `kind: part` accepts a part meshed as shells: `kinetic_energy` (translations `½ m v²` plus rotary inertia `½ I ω²`, ω = mean of the two half-step values, I the solver's stabilised `m · max(t²/12, A/8)` per corner, the one the energy history uses), `momentum`, `mass` (`ρ A t`), `internal_energy` (the shells' stress work, hourglass excluded) and the shell-only extremes over the part's shells at the sampled state: `von_mises_max` (largest over the thickness points and the two skins `±t/2`, extrapolated linearly (elastically, not capped at the flow stress: it overstates a yielded skin) from the two outer points: a 2-point rule otherwise under-reports a bending skin by 42 %), `plastic_strain_max` (largest at the thickness points), `membrane_resultant_max` (larger principal in-plane force per unit width `Σ w σ`, unit force / length), `bending_moment_max` (larger principal moment per unit width `−Σ w z σ`, unit N); a shell-only quantity on a solid part is refused `EXP_TIME_HISTORY_INVALID` (command, job, slice). New `kind: contact` with `contactId` (an `ct-` id or the name): `normal_force` (sum over the contact's active slave nodes of the penalty normal force MAGNITUDES, ≥ 0, instantaneous at the integer step: NOT interval-averaged like the wall force; the final sample holds the last step's force), `normal_impulse` (cumulative `∫ Σ|F_n| dt` over the kick intervals, at least the momentum transferred normal to the interface and equal to it for a flat interface (1x1 chain 1e-5, 2x2 bars 7e-4); the kick of step n counts half at `t^n`, so the impulse matches the momentum of `v^n`), `energy` (cumulative work taken by the contact springs and friction: the contact column of the energy history split per contact), net penalty work, so it can be negative. Same request schema, `histories.json` and read path; job field `contact` = index into the job contacts; deleting a contact drops its histories. Only the requested contacts keep (sparse) per-contact force entries (the run is otherwise byte-identical). `set_explicit_shell shell:false` is refused (`EXP_TIME_HISTORY_INVALID`, naming the th- ids, document unchanged) while a history of that part records a shell-only quantity: refusing keeps every recorded request visible instead of dropping it silently. Tests (`solver/crates/llull-explicit/tests/history_shell_contact.rs`): rigid shell flight (mass, momentum, KE to 1e-9, stress 0); uniform stretch at ν = 0 (N = E ε t and σ = E ε to 1 %); cantilever (part KE / IE equal the energy history to 1e-9, element moment between 0.3 and 2.5 times the static root moment); two bars (contact impulse = momentum of the struck bar to 1e-4, peak force within 5 % of ρ c v A / 2, energy = the contact column to 1e-9 of the initial KE); two shell plates (momentum lost by one = contact impulse to 1e-6).

**EXP-TH-c (2026-11): per-element shell histories.** `kind: element` with `partId` (a part meshed as shells) and exactly one of `pointsNear` (preferred: 1 to 16 points in document units, each selecting the shell of the part whose centroid is nearest, repeats dropped, resolved at job build) or `elementIds` (advanced: 1 to 16 distinct shell indices `i + nu * j` of the part's `nu × nv` grid, i along the in-plane axis u, j along v, both ascending from the box minimum; thin axis z: u = x, v = y; thin x: u = y, v = z; thin y: u = z, v = x; the grid is stored with the request and a later change of the mesh refuses the job build with `EXP_TIME_HISTORY_INVALID` "the mesh of '<part>' changed (was nu×nv, now …): re-add the history"). Over 16 -> `EXP_TIME_HISTORY_TOO_MANY_ELEMENTS`; a solid part, a repeat, both or neither list, an index outside the grid -> `EXP_TIME_HISTORY_INVALID`. Shell parts of a case share one `points` count (`set_explicit_shell` refuses a mix: the series width depends on it); the reader rejects a series whose width is not listed shells × numbers per shell. Element local axes (corotational): e3 = unit((x3−x1)×(x4−x2)), e1 = edge 1→2 projected on the plane, e2 = e3×e1, bottom = −e3, top = +e3; M = −Σ w z σ, so tension at the top face is a negative moment. Quantities, element local axes, per unit width: `membrane_force` `[N11, N22, N12] = Σ w σ` (force / length), `bending_moment` `[M11, M22, M12] = −Σ w z σ` (force), `von_mises` (bottom skin `−t/2`, each thickness point bottom to top, top skin `+t/2`; skins elastically extrapolated from the two outer points exactly as the part extreme, one point: the skins equal it), `plastic_strain` (each thickness point). A sample holds the listed elements one after the other: `components` = listed shells × (3, 3, points + 2, points) (at most 128). Same `histories.json`, `explicit_time_history` (page limited to 6000 numbers a call per quantity, `perElement` and `elementIds` returned), units, `set_explicit_shell shell:false` guard. The part extremes are computed from the same per-shell functions (`Shells::von_mises_profile`, `plastic_profile`, `resultants`). `set_explicit_controls` resets the time histories (existing behaviour). A part removed from the case fails the job build (`EXP_TIME_HISTORY_INVALID`), as for kind part. Tests: `solver/crates/llull-explicit/tests/history_element.rs` (uniform stretch N11 = E ε t, σ = E ε; pure bending M11 = E t³ κ / 12 per width to 1e-9 with zero membrane force and skin = 6 M / t²; part extremes = extremes over all 16 elements to 1e-12; bit-identical solution), `tests/unit/cae/explicit/timeHistoryElement.test.ts`.
