# PHY-16: Manufacturing process physics — technical specification

Gap id **PHY-16** · prefix **PRC** · status: specification · written 2026-10-15 · functional spec:
[`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) · validation: [`validation/README.md`](validation/README.md) · sources:
[`validation/sources.md`](validation/sources.md)

## 1. Current state in llull

| Area                                      | What exists                                                                                                                                                                                                                                                                                                        | Path                                                                                         | Limit for this gap                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Materials (today)                         | `Material { name, density, color, metalness, roughness, finish? }`                                                                                                                                                                                                                                                 | `packages/core/src/model/types.ts`                                                           | No E or yield                                                        |
| Aerospace 07 FTR (baseline)               | Plugin `sheetmetal` (`@mfg`, toolset `manufacturing`): `SheetMetalRule`, `SheetMetalPart` (flats + bends), `flat_pattern` (`data.bends[] { id, angleDeg, insideRadius, direction, ba, bd, ossb, kFactor }`), `sheet_metal_calc`, `check_sheet_metal` (`FTR_BEND_RADIUS_BELOW_MIN`, `FTR_BEND_RADIUS_NO_TABLE_ROW`) | `docs/aerospace/07-sheet-metal-machined-features/TECHNICAL_SPEC.md` §3.3, §4.2, §7.2         | No springback (07 FUNCTIONAL_SPEC §4.2 out of scope)                 |
| Aerospace 08 MAT (baseline)               | `MaterialRecord` with E, ν, Fty, … with basis / provenance / `unverified`                                                                                                                                                                                                                                          | `docs/aerospace/08-materials-standards-libraries/TECHNICAL_SPEC.md` §3.1                     | —                                                                    |
| PHY-01 / PHY-02 (baseline)                | `PropertyModel` (`model/propertyModel.ts`, `resolvePropertyModel` / `evaluatePropertyModel` / `tabulatePropertyModel`); `MaterialModel { model: MaterialLaw }` (`elastic_isotropic`, `j2_plasticity`, …) in `ConstitutiveSet`s; `add_material_model`                                                               | `docs/physics/01-property-models/`, `docs/physics/02-constitutive-models/` TECHNICAL_SPEC §3 | —                                                                    |
| Aerospace 05 / PHY-05 / PHY-06 (baseline) | Meshing, ccx, `nonlinear_static` with steps and probes, contact pairs, `*MODEL CHANGE` for contact pairs                                                                                                                                                                                                           | respective TECHNICAL_SPECs                                                                   | No element activation by layer, no inherent strain, no forming tools |
| Kernel (today)                            | `GeometryKernel.topology` faces `{ index, surface, area }`; 01 KRN adds `faceQuery?.faceDetails` (centroid, normal)                                                                                                                                                                                                | `packages/core/src/geometry/kernel.ts`; aerospace 01 TECHNICAL_SPEC §5.9                     | Face normals needed for overhang come from 01 KRN or tessellation    |

A grep of `packages/` for `springback`, `inherent strain` and `overhang` finds nothing.

**CalculiX capabilities relied on** (manual at commit `fd588701…` [R1]):

- `*MODEL CHANGE, TYPE=ELEMENT, ADD[=STRAIN FREE | WITH STRAIN] | REMOVE` — activate / deactivate elements per step; STRAIN
  FREE (default) adds elements with artificial initial strains so their stress is zero at activation; 1D/2D expanded elements
  cannot be removed in the first step (dummy first step). `TYPE=CONTACT PAIR, ADD | REMOVE`. `MECHSTRAINTORESIDUAL` turns the
  mechanical strain of the last step into residual strain.
- `*EXPANSION, TYPE=ISO | ORTHO | ANISO, ZERO=` — thermal strain α(T)(T − T_ref) − α(T0)(T0 − T_ref): used as the
  inherent-strain carrier with α = ε\* and a unit temperature increment (thermal analogy).
- `*INITIAL CONDITIONS, TYPE=STRESS | PLASTIC STRAIN | TEMPERATURE` — initial residual stress for machining distortion.
- `*ORIENTATION` for build-direction-aligned orthotropic expansion (keyword in the manual; exact use verified in VC-PRC-31).

## 2. Target architecture

```
packages/core/src/model/analysis.ts   (05) AnalysisType += 'forming_springback' | 'am_build_distortion' (V1)
                                           | 'machining_distortion' (V2); ProcessSettings types (§3)
packages/domain-physics/src/process/   (@phys; placement Proposal A of PHY-05 §2.1 / PHY-03 §2.1, pending README §5.1)
   forming/  CadPlugin 'process_forming', toolset 'manufacturing':
             springback_calc, springback_compensation, check_process
   am/       CadPlugin 'process_am', toolset 'analysis':
             am_build_setup, set_inherent_strain, add_release_step, check_am_overhang, process_report,
             am_calibrate_inherent_strain (V1), set_initial_residual_stress (V2)
             extension.ts  AnalysisTypeExtension for 'am_build_distortion' / 'machining_distortion' (layer sets,
                           *MODEL CHANGE steps, *EXPANSION carrier, release steps)
   forming/extension.ts  AnalysisTypeExtension for 'forming_springback' (reuses PHY-05 steps, PHY-06 contact)
   lib/      springback.ts, layeredBeam.ts, overhang.ts   (pure; identical to validation/generate_prc_reference.py)
```

Placement follows the shared proposal (core analysis extension port; fallback: disciplines inside the 05 FEA package),
**pending README §5.1**. Reading 07 data never imports `@mfg` (L10, `.dependency-cruiser.cjs`
`plugins-and-kernels-depend-on-core-only`): `springback_compensation` composes 07 `flat_pattern` through `execute`
(`ctx.registry`), and `check_process` relays 07 `check_sheet_metal` findings the same way. Writing a compensated flat
pattern (V2) also goes through 07 commands via `execute`, as a new feature step.

**Laws respected:** L1 (queries + analysis set-up commands; solves through 05 transports), L2, L3, L4, L5, L8 (layer sets
derived from mesh + build data on replay, not stored element lists), L9 (overhang reads exact planar faces via `ctx.kernel` when present,
kernel-optional), L10.

### 2.1 Technical requirements

| Id        | Pri         | Requirement                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-PRC-01 | MUST        | `springback.ts` implements §5.1 exactly (both the moment-curvature path and the closed form, asserted equal to 1e-12 in tests).                                                                                                                                                                                                                                                               |
| TR-PRC-02 | MUST        | Material inputs resolved from the 08 record (`E`, `nu`, yield = the property named by the caller, e.g. `Fty` or a PHY-01 `PropertyModel` evaluated at the forming temperature) or given explicitly as `{ value, unit, source }`; the resolved values and their provenance are echoed.                                                                                                         |
| TR-PRC-03 | MUST        | `springback_compensation` reads bends only through `execute(doc, 'flat_pattern', { id })` and keys results by 07 bend id; a missing 07 plugin ⇒ `PRC_SHEET_METAL_UNAVAILABLE`.                                                                                                                                                                                                                |
| TR-PRC-10 | MUST        | Compensation solves R_i by bisection on the monotone map R_i → R_f (300 iterations; success needs a final bracket (hi − lo) ≤ 1e-15·hi and                                                                                                                                                                                                                                                    | R_f(R_i) − target | ≤ 1e-9·target, else `PRC_TARGET_UNREACHABLE` with reason `not_converged`; a target at or below R_f(1e-6·T) is `below_bracket`), angle by arc-length conservation.                                                                                                                                                            |
| TR-PRC-20 | SHOULD (V1) | Layer sets: elements are assigned to layer k when their centroid height h (along the build direction, from the plate top) satisfies (k − 1)·t_L ≤ h < k·t_L; empty layers are skipped and reported. Layer steps: `*MODEL CHANGE, TYPE=ELEMENT, ADD=STRAIN FREE` of layer k, then a temperature increment of 1 on layer k's nodes only… see §5.3 for the carrier choice and its open question. |
| TR-PRC-21 | SHOULD (V1) | Before step 1, all layers are removed (`*MODEL CHANGE, REMOVE`) in a dummy step (manual restriction for expanded elements).                                                                                                                                                                                                                                                                   |
| TR-PRC-22 | SHOULD (V1) | Release steps remove the plate and / or support element sets; the plate's bottom constraint is replaced by a minimal statically determinate support on the part (3-2-1, named nodes) so the released part is not singular.                                                                                                                                                                    |
| TR-PRC-30 | MUST        | `overhang.ts`: downskin angle per tessellated facet α = ∠(n, −b) = atan2(                                                                                                                                                                                                                                                                                                                     | n × b             | , −n·b), the angle of the surface to the build plate (0° = horizontal ceiling, 90° = vertical wall; the original "90° − ∠" contradicted VC-PRC-54), for facets with n·b < 0 (b = build direction, unit), aggregated per B-rep face (area-weighted min, max, mean); bands configurable; facets with n·b ≥ 0 are not downskin. |
| TR-PRC-40 | MUST        | Agent contract (AF-10/11/31–36) on every query.                                                                                                                                                                                                                                                                                                                                               |

## 3. Data model

```ts
// core model/analysis.ts additions owned by PHY-16
export type AnalysisType = /* 05, PHY-03, PHY-05, … */ 'forming_springback' | 'am_build_distortion' | 'machining_distortion';

export interface FormingSettings {
  // 'forming_springback' (V1); uses PHY-05 NonlinearSettings for steps
  mode: 'end_rotation' | 'tools';
  endRotation?: { readonly fixedTarget: FeaTarget; readonly rotatedTarget: FeaTarget; readonly angleDeg: number };
  tools?: {
    readonly punchEntityId: EntityId;
    readonly dieEntityId: EntityId;
    readonly rigid: boolean;
    readonly strokeTarget: FeaTarget;
    readonly stroke: number;
  }; // contact via PHY-06 pairs
  measure: { readonly points: readonly Vec3[] }; // ≥ 3 points on each leg to fit angle / radius after release
}

export interface AmBuildSettings {
  // 'am_build_distortion' (V1)
  buildDirection: Vec3; // unit vector in document axes
  plateEntityId: EntityId;
  supportEntityIds: readonly EntityId[];
  layerHeight: number; // lumped layer, analysis length unit (no default)
  inherentStrain: {
    readonly exx: number;
    readonly eyy: number;
    readonly ezz: number; // build frame, z = build direction
    readonly source: string;
    readonly calibrated: boolean;
  }; // AF-31/32
  releaseSteps: readonly { readonly name: string; readonly remove: readonly ('plate' | 'supports')[] }[];
  probes: readonly { readonly name: string; readonly point: Vec3; readonly dof: 'ux' | 'uy' | 'uz' | 'magnitude' }[];
  results?: AmResultsSummary;
}
export interface AmResultsSummary {
  readonly resultsHash: string;
  readonly inputHash: string;
  readonly layers: number;
  readonly emptyLayers: readonly number[];
  readonly perStep: readonly { step: string; probe: string; value: number }[];
  readonly maxDistortion: { value: number; at: Vec3; step: string };
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
}

export interface MachiningDistortionSettings {
  // V2
  initialStress:
    | { readonly kind: 'uniform'; readonly sigma: readonly [number, number, number, number, number, number] }
    | {
        readonly kind: 'through_thickness';
        readonly direction: Vec3;
        readonly table: readonly { depth: number; sigma: readonly [number, number, number, number, number, number] }[];
      };
  stockEntityId: EntityId;
  finishedEntityId: EntityId; // removed region = stock − finished (boolean, derived)
  stressSource: string;
}

// Query result (springback_calc / compensation rows)
export interface SpringbackRow {
  readonly bendId?: string;
  readonly thickness: number;
  readonly insideRadius: number;
  readonly angleDeg: number;
  readonly u: number;
  readonly regime: 'plastic' | 'elastic';
  readonly formedRadius: number | null;
  readonly formedAngleDeg: number | null;
  readonly springbackDeg: number | null;
  readonly toolRadius?: number;
  readonly toolAngleDeg?: number;
  readonly overbendDeg?: number;
  readonly inputs: { E: Named; Y: Named; nu?: Named; stressState: 'uniaxial' | 'plane_strain' };
  readonly method: 'elastic_perfectly_plastic_pure_bending';
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
}
type Named = { readonly value: number; readonly unit: string; readonly source: string; readonly defaulted: boolean };
```

Document version: settings ride the 05 `analysis` slice (aerospace v3 envelope); no migration.

## 4. Commands

| Name                            | Kind                            | Params sketch                                                                                                                                                                                                       | Tags                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `springback_calc`               | Q (as built: `analysis`)        | `{ inputs: { thickness_mm, insideRadius_mm, angle_deg, E: {value, unit, source}, yield: {value, unit, source}, nu?, stressState: 'uniaxial' \| 'plane_strain' } \| { …, material: { recordId, yieldProperty } } }`  | → `SpringbackRow`; @invariant pure; @failure missing E / Y / source → `PRC_MATERIAL_INPUT_MISSING`; plane strain without ν → `PRC_POISSON_MISSING`; T, R ≤ 0, angle ∉ (0, 180] → `PRC_GEOMETRY_INVALID`                                                                                                                                                                       |
| `springback_compensation`       | Q (as built: `analysis`)        | `{ id?: sheet part id, targets?: [{ formedRadius_mm, formedAngle_deg }], material, stressState, nu? }`                                                                                                              | → rows keyed by bend id (via 07 `flat_pattern`) or by target; @failure no bends → `PRC_NO_BENDS`; hems and sharp bends left out with `PRC_BEND_OUTSIDE_MODEL`; R_f is monotone 0 → ∞ over u ∈ (0, ½), so every target above the search floor is reachable: below the floor or no convergence → `PRC_TARGET_UNREACHABLE` (reason), every plastic row returns `sensitivity` κ = | ∂ln R_f/∂ln Y | = 3u(2u+1)/((u+1)(1−2u)) at the solved tool u (no warning, no threshold: the caller judges; κ ≈ 1.243 for a 192 mm target at T 1.6, E 72 GPa, Y 300 MPa, tool R_i 79.5 mm) |
| `check_process`                 | Q (as built: `analysis`)        | `{ id, material, nu?, stressState, springbackThreshold?: { deg, source } }`                                                                                                                                         | → findings: `PRC_BEND_ELASTIC`, `PRC_SPRINGBACK_LARGE` (threshold explicit or warning `PRC_THRESHOLD_UNSET`), relayed `FTR_BEND_RADIUS_BELOW_MIN` / `FTR_BEND_RADIUS_NO_TABLE_ROW` (07 `check_sheet_metal` via `execute`), `PRC_MATERIAL_UNVERIFIED`                                                                                                                          |
| `am_build_setup`                | M (V1, `analysis`)              | `{ analysisId, buildDirection, plateEntityId, supportEntityIds?, layerHeight, probes? }`                                                                                                                            | @affects case.am · @invariant case type `am_build_distortion`; buildDirection unit; layerHeight > 0 explicit · @failure → `PRC_BUILD_SETUP_INVALID`                                                                                                                                                                                                                           |
| `set_inherent_strain`           | M (V1)                          | `{ analysisId, exx, eyy, ezz, source, calibrated }`                                                                                                                                                                 | @invariant source mandatory (AF-31) · @failure missing source → `PRC_INHERENT_STRAIN_SOURCE_MISSING`                                                                                                                                                                                                                                                                          |
| `add_release_step`              | M (V1)                          | `{ analysisId, name, remove: ('plate' \| 'supports')[], support321: { points: [Vec3, Vec3, Vec3] } }`                                                                                                               | @failure release without determinate support → `PRC_RELEASE_UNSUPPORTED`                                                                                                                                                                                                                                                                                                      |
| `process_report`                | Q (V1)                          | `{ analysisId }`                                                                                                                                                                                                    | → per-layer and per-release-step probe values, max distortion, curvature fit for beam-like parts, `unverified`, `reviewRequired`                                                                                                                                                                                                                                              |
| `am_calibrate_inherent_strain`  | Q (V1)                          | `{ analysisId (coupon case), measured: { probe, value, unit, source }, fit: 'scalar' \| 'orthotropic_xy', bounds }`                                                                                                 | → fitted ε\* (secant iteration over solves through the 05 transport; host-side loop) + residual; result can be stored with `set_inherent_strain` and on the 08 record as a PHY-01 property (agent's choice, explicit)                                                                                                                                                         |
| `check_am_overhang`             | Q (`analysis`, kernel-optional) | `{ id, buildDirection, bandsDeg?: number[] (named default [0, 15, 30, 45, 60, 90] as reporting bands only), threshold?: { downskinDeg, source }, plate?: { height, tolerance? }, source?: auto / mesh, maxFaces? }` | → per face: min / max / mean downskin angle, area; area per band; faces below threshold · plate: horizontal downward faces at the plate top and the part's lowest level are `onPlate`, not overhangs · @failure no threshold → result plus `PRC_OVERHANG_THRESHOLD_UNSET` (warning)                                                                                           |
| `set_initial_residual_stress`   | M (V2)                          | `MachiningDistortionSettings`                                                                                                                                                                                       | @invariant stressSource mandatory                                                                                                                                                                                                                                                                                                                                             |
| (05) ✱ `fea_mesh` / `fea_solve` | transport                       | unchanged                                                                                                                                                                                                           | layer sets built in the deck section, not in the mesh                                                                                                                                                                                                                                                                                                                         |

Descriptions follow AF-02, e.g. `springback_calc`: "Predicts the formed radius and angle of a sheet bend after the tool is
removed, for an elastic-perfectly plastic sheet in pure bending (no hardening, no thinning). Lengths in mm, angle bent
through in degrees, E and yield with units and a source (or an 08 record). Refuses missing material data; returns
regime=elastic when the bend never yields. Next: springback_compensation for tool values, or the FE route for hardening
materials."

## 5. Algorithms

### 5.1 Springback (identical to the generator)

```
k_i = 1/R_i,  k_y = 2Y/(E T)                     (uniaxial; plane strain: E' = E/(1-ν²), Y' = 2Y/√3)
if k_i ≤ k_y: regime = elastic, R_f = ∞ (PRC_BEND_ELASTIC)
M = (Y T²/6) · 1.5 · (1 − (k_y/k_i)²/3)          per unit width
Δk = M / (E T³/12);  k_f = k_i − Δk;  R_f = 1/k_f
closed form: u = R_i Y/(E T);  R_i/R_f = 4u³ − 3u + 1  (u < 1/2)   — "Gardiner (1957)" form, re-derived
θ_f = θ_i (R_i + T/2)/(R_f + T/2);  springback = θ_i − θ_f
compensation: bisection R_i ∈ (1e-6 T, R_f,target) with R_f(R_i) monotone; θ_i = θ_f (R_f + T/2)/(R_i + T/2)
```

Test-material reproduction (E 72 GPa, Y 300 MPa, T 1.6 mm — test inputs): R_i 4.8 → R_f 4.98697 mm, 90° → 87.092°;
compensation for R_f 4.8 / 90° → tool 4.62654 mm / 92.877°.

### 5.2 FE springback (V1)

Two PHY-05 steps: `form` (displacement control: end rotation of a plane-strain strip, or punch stroke with PHY-06 contact)
and `release` (rotation released by removing the prescribed DOF — ccx: new step with `*BOUNDARY, OP=NEW` keeping only the
fixed end — or tool contact removed by `*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE`). NLGEOM on. Formed radius and angle fitted
from the measure points (least-squares circle and line fits, pure TS). The pure-bending variant is compared with the
plane-strain closed form (VC-PRC-11).

### 5.3 Inherent strain, layer by layer (V1)

```
step 0 (dummy):  *MODEL CHANGE, TYPE=ELEMENT, REMOVE  all layer sets L1..Ln (and supports, if built with the part)
                 *INITIAL CONDITIONS, TYPE=TEMPERATURE  all nodes 0
for k in 1..n:   *STEP  *STATIC
                 *MODEL CHANGE, TYPE=ELEMENT, ADD=STRAIN FREE   L_k
                 *TEMPERATURE   nodes of L_k → 1 (nodes shared with L_{k−1} keep 1 already)
release steps:   *MODEL CHANGE, TYPE=ELEMENT, REMOVE  plate / supports;  *BOUNDARY OP=NEW  3-2-1 nodes
material:        *EXPANSION, TYPE=ORTHO (α1, α2, α3) = (εxx, εyy, εzz) with *ORIENTATION aligned to the build frame
```

Carrier caveat (open question §11 q2): with nodal temperatures, nodes shared between layer k − 1 and k receive T = 1 when
layer k is added, so the top face of layer k − 1 already carries inherent strain before k exists; with T = 1 applied at
activation of each layer this is the same final state for uniform ε*, but the per-layer history differs by one layer.
Alternatives are element-wise initial strain (`*INITIAL CONDITIONS, TYPE=PLASTIC STRAIN`on the new layer, or`MECHSTRAINTORESIDUAL`). The deck test VC-PRC-31 decides; the generator models the ideal (element-wise) case.

Analytic check (beam theory, generator): substrate 4 mm, 10 layers × 0.2 mm, E 200 GPa, ε\* = −0.002 (test inputs), ν = 0
in the FE comparison. Curvature after layer 1 −1.29576e-4 /mm (equals the Timoshenko bimetal form), after 10 layers
−9.20109e-4 /mm, all at once −4.44444e-4 /mm (ratio 2.07), substrate removal adds −1.11217e-3 /mm.

### 5.4 Overhang (MVP)

Facet normals from the tessellated entity (exact planar face normals from the kernel topology when available); α =
∠(n, −b) (angle to the build plate, VC-PRC-54) for facets with n·b < 0; per B-rep face, area-weighted statistics; areas per band; the threshold comparison is
done only with an explicit `threshold` (no default — machine / material rules differ; the DfAM standard is paywalled).

### 5.5 Tolerances

| Item                                                      | Value                  |
| --------------------------------------------------------- | ---------------------- |
| Analytic vs generator                                     | 1e-9 relative          |
| FE springback vs closed form (pure bending, plane strain) | 5 % on R_f (VC-PRC-11) |
| Layered beam FE vs beam theory (ν = 0)                    | 3 % (VC-PRC-30)        |
| Overhang angles                                           | 1e-6° on planar faces  |

## 6. Interop & persistence

| Format                                         | Direction | Implementation                                                                            |
| ---------------------------------------------- | --------- | ----------------------------------------------------------------------------------------- |
| Compensation table                             | out       | JSON / CSV via `--save`; 07 sheet table column extension (V1)                             |
| CalculiX INP (forming, AM, machining sections) | out       | extension deck sections (pure)                                                            |
| AM build data (layer height, direction)        | in        | plan params; no external build-file import in scope (3MF / slice files: open question q5) |

## 7. CLI / MCP / UI surfaces

- **CLI**: registry commands; `llull guide` gains a process section (springback assumptions, compensation, inherent strain
  needs calibration, overhang threshold must come from a rule).
- **MCP**: the PRC sheet queries as built are in toolset `analysis` (the `cae` plugin's; the 07 queries stay in `manufacturing`), AM and FE in `analysis` (05); each tool in exactly one toolset.
- **UI (review)**: 07 bend table columns; AM per-layer slider and distortion overlay; overhang map.

### 7.1 Stable codes (AF-11)

| Code                                  | Severity                   | When                                                                                                                                                                                                                | Offending ids / path | Remediation                                                             |
| ------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------- |
| `PRC_MATERIAL_INPUT_MISSING`          | error                      | E or yield missing or without source                                                                                                                                                                                | param path           | give values with a source or an 08 record with E and the yield property |
| `PRC_POISSON_MISSING`                 | error                      | plane strain without ν                                                                                                                                                                                              | `nu`                 | give ν                                                                  |
| `PRC_GEOMETRY_INVALID`                | error                      | T or R ≤ 0, angle ∉ (0, 180]                                                                                                                                                                                        | param path           | fix the geometry                                                        |
| `PRC_BEND_ELASTIC`                    | warning                    | R_i ≥ E T/(2Y): bend does not yield                                                                                                                                                                                 | bend id              | smaller radius or accept full springback                                |
| `PRC_SPRINGBACK_LARGE`                | warning                    | springback above the explicit threshold                                                                                                                                                                             | bend id              | consider FE route / coining                                             |
| `PRC_THRESHOLD_UNSET`                 | warning                    | no springback threshold given                                                                                                                                                                                       | —                    | give a company rule                                                     |
| `PRC_MATERIAL_UNVERIFIED`             | warning (not suppressible) | 08 values `unverified`                                                                                                                                                                                              | record id, property  | use sourced values                                                      |
| `PRC_NO_BENDS`                        | error                      | sheet part without bends / not a sheet part / only hems and sharp bends / malformed flat_pattern answer                                                                                                             | id                   | —                                                                       |
| `PRC_UNIT_INVALID`                    | error                      | E or yield unit does not parse or is not a stress                                                                                                                                                                   | param path           | use MPa, GPa, Pa, psi                                                   |
| `PRC_BEND_OUTSIDE_MODEL`              | warning                    | hem or zero-radius bend: no pure-bending row                                                                                                                                                                        | bend id              | FE route or shop value                                                  |
| `PRC_TARGET_UNREACHABLE`              | warning                    | target below the search floor or bisection not converged (`reason`)                                                                                                                                                 | bend id              | check target radius / units                                             |
| `PRC_RELAY_FAILED`                    | warning                    | `check_sheet_metal` rejected: 07 radius rules not checked                                                                                                                                                           | part id              | run check_sheet_metal                                                   |
| `PRC_SHEET_METAL_UNAVAILABLE`         | error                      | 07 plugin not installed                                                                                                                                                                                             | —                    | install the sheet-metal plugin                                          |
| `PRC_BUILD_SETUP_INVALID`             | error                      | build direction not unit, layer height ≤ 0, plate missing                                                                                                                                                           | param path           | fix the set-up                                                          |
| `PRC_LAYER_MESH_MISMATCH`             | warning                    | empty layers (mesh coarser than layer height)                                                                                                                                                                       | layer indices        | refine in build direction or lump layers                                |
| `PRC_INHERENT_STRAIN_SOURCE_MISSING`  | error                      | `set_inherent_strain` without source                                                                                                                                                                                | —                    | cite calibration or owner data                                          |
| `PRC_INHERENT_STRAIN_UNCALIBRATED`    | warning                    | `calibrated: false`                                                                                                                                                                                                 | analysis id          | run `am_calibrate_inherent_strain`                                      |
| `PRC_RELEASE_UNSUPPORTED`             | error                      | release step without determinate support                                                                                                                                                                            | step                 | give 3-2-1 points                                                       |
| `PRC_OVERHANG_THRESHOLD_UNSET`        | warning                    | no threshold for `check_am_overhang`                                                                                                                                                                                | —                    | give the machine / company rule with source                             |
| `PRC_OVERHANG_BELOW_THRESHOLD`        | fail                       | faces below the threshold without support                                                                                                                                                                           | face ids, area       | add supports or re-orient                                               |
| `PRC_OVERHANG_INPUT_INVALID`          | error                      | unknown / non-solid id, zero direction, bands not 0..90 increasing, threshold outside (0, 90] or without source                                                                                                     | param path           | fix the input                                                           |
| `PRC_REPORT_PARAMS_INVALID`           | error                      | `process_report` curvature request: < 3 probes, unknown probe, mixed components, < 3 positions                                                                                                                      | param path           | fix `curvature`                                                         |
| `PRC_CALIBRATION_INPUT_INVALID`       | error                      | `am_calibrate_inherent_strain`: probe not a displacement probe of the case, blank source, non-length unit, zero / non-finite value, bad bounds / ratios / tolerance / phase, `trials` with a repeated or zero scale | param path           | fix the input                                                           |
| `PRC_CALIBRATION_UNDERDETERMINED`     | error                      | fit `orthotropic_xy`: two unknowns, one measurement                                                                                                                                                                 | `fit`                | `scalar` with `ratios`, or two coupons                                  |
| `PRC_CALIBRATION_OUT_OF_BOUNDS`       | error                      | the root of the secant lies beyond `bounds`: found by a solve AT the bound, or at once for a bound of 0 (no strain reads 0), and no reading on the far side of the target brackets it                               | analysis id          | check unit / probe; widen only if physical                              |
| `PRC_CALIBRATION_NO_SENSITIVITY`      | error                      | the probe reading does not respond to the strain scale                                                                                                                                                              | analysis id          | move the probe, check the phase                                         |
| `PRC_CALIBRATION_NOT_CONVERGED`       | error                      | no relative residual <= tolerance within 6 solves, no progress of the secant, or a non-monotone response (a solved reading overshoots the target while the root lies inside the bounds); no scale is solved twice   | analysis id          | smaller coupon / stiffer plate, or raise tolerance                      |
| `PRC_CALIBRATION_INTERNAL`            | error                      | the host loop and `am_calibration_step` disagree (malformed step answer, loop guard): a bug, not the input                                                                                                          | analysis id          | report it                                                               |
| `PRC_CALIBRATION_CANCELLED`           | error                      | the host loop was cancelled by its caller (nothing stored)                                                                                                                                                          | analysis id          | rerun                                                                   |
| `PRC_FE_SPRINGBACK_INPUT_INVALID`     | error                      | `fe_springback_report`: unknown / misordered steps, release not load control with every multiplier 0 at its end, a rotation / displacement drive between form and release, bad fibre (< 5 nodes), no plane normal   | param path           | fix the steps / fibre / `planeNormal`                                   |
| `PRC_FE_SPRINGBACK_FIT_FAILED`        | error                      | fibre straight or no circle fits, or a node has no stored displacement                                                                                                                                              | step                 | check the form step and the fibre                                       |
| `PRC_FE_SPRINGBACK_FIT_RESIDUAL`      | warning                    | fitted circle residual above 1 % of the radius: not pure bending                                                                                                                                                    | step                 | more rotation steps, rotate about the arc pivot                         |
| `PRC_FE_SPRINGBACK_RELEASED_STRAIGHT` | warning                    | the released fibre is straight (full springback): radius null, angle 0                                                                                                                                              | step                 | none: the elastic limit                                                 |
| `PRC_FE_SPRINGBACK_STATE_MISMATCH`    | warning                    | `closedForm.stressState` does not match the part idealization                                                                                                                                                       | analysis id          | give the matching stress state                                          |
| `PRC_FE_SPRINGBACK_NLGEOM_OFF`        | warning                    | the case solves with small displacements                                                                                                                                                                            | analysis id          | `set_nonlinear_controls nlgeom true`                                    |

Relayed: 07 `FTR_BEND_RADIUS_BELOW_MIN`, `FTR_BEND_RADIUS_NO_TABLE_ROW`; PHY-05 `NLS_*`; PHY-06 `CNT_*`; 05 `FEA_*`.

### 7.2 Agent-first compliance

| AF             | Where                                                                                  |
| -------------- | -------------------------------------------------------------------------------------- |
| AF-01…05       | registry commands with units; guide section; plans                                     |
| AF-10/12/13    | `SpringbackRow`, `process_report`, overhang data; deterministic                        |
| AF-11          | §7.1                                                                                   |
| AF-20/21       | `check_process`, `check_am_overhang`; angles and areas as numbers, colour map optional |
| AF-30/31       | 07 radius table relayed; no defaults for material, inherent strain, threshold          |
| AF-32/33/35/36 | `unverified`; `reviewRequired`; method + formula in `provenance`; summary              |
| AF-34          | release of compensation data via 09 PLM approval                                       |
| AF-40/41/42    | 05 transports; `--dry-run`                                                             |

## 8. Performance & robustness budgets

| Budget                                  | Target                                                  |
| --------------------------------------- | ------------------------------------------------------- |
| `springback_compensation`, 50 bends     | < 50 ms (pure) plus the 07 `flat_pattern` time          |
| `check_am_overhang`, 200k facets        | < 500 ms                                                |
| AM build, 200 lumped layers, 100k nodes | TBD — measure (one ccx step per layer; production gate) |

## 9. Test strategy

| Layer             | Tests                                                                                                                                   | VC                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Unit              | `springback.ts` (both paths), compensation, `layeredBeam.ts`, `overhang.ts` on hand-built facets; command happy / failure / pure; codes | 10, 20, 30 (analytic), 50–54 |
| Integration (ccx) | pure-bending strip springback; layered beam with `*MODEL CHANGE`; carrier decision test                                                 | 11, 30, 31                   |
| Harness           | PHY-00 `run_benchmarks`                                                                                                                 | A-grade                      |
| Optional          | AM-Bench AMB2018-01 reproduction after the data release is read                                                                         | 40                           |

## 10. Delivery plan

| M       | Content                                                                                | Depends on                          | Effort |
| ------- | -------------------------------------------------------------------------------------- | ----------------------------------- | ------ |
| M1      | `springback_calc`, `springback_compensation`, `check_process` (07 relay), codes, guide | 07 M3 (`flat_pattern`), 08 M2       | 1.5 w  |
| M2      | `check_am_overhang`                                                                    | 01 KRN face details or tessellation | 1 w    |
| M3 (V1) | FE springback (end rotation, then tools)                                               | PHY-05 M2, PHY-06 M2                | 2 w    |
| M4 (V1) | AM inherent strain build + release + `process_report` + calibration helper             | PHY-05 M2, 05 transports            | 3 w    |
| V2      | hardening springback, compensated flat pattern via 07, machining distortion            | PHY-02 V1                           | —      |

## 11. Open questions / decisions needed

1. **Placement (decided, §13.3: plugin `cae`, toolset `analysis`)** — was: shared proposal (core analysis extension port; fallback inside the 05 FEA package), pending README §5.1;
   two plugins (`process_forming` in `manufacturing`, `process_am` in `analysis`) because a plugin has one toolset.
2. **Inherent-strain carrier** (§5.3): nodal temperature vs element-wise initial strain; decided by VC-PRC-31.
3. **Gardiner (1957)** original not fetched; the formula is derived independently — confirm the citation wording.
4. **AM-Bench** data release (per-ridge deflections, geometry, process) must be read before VC-PRC-40 becomes a gate;
   licence of the data for redistribution in fixtures to check.
5. **Build-file import** (3MF build items, slice files) — out of scope unless requested.
6. **Yield property for forming**: forming uses the annealed / W temper yield, not the final temper; which 08 property key
   and temper the agent must use is a process-owner rule to capture as data.

## 12. References

- [R1] CalculiX User's Manual — https://github.com/Dhondtguido/CalculiX/tree/fd588701edd6a92fde06e99b1bdf01f3b0f80f2c (accessed 2026-10, git)
- [R2] Aerospace 07 FTR — `docs/aerospace/07-sheet-metal-machined-features/TECHNICAL_SPEC.md`
- [R3] Gardiner 1957 (citation via search) — re-derived in `validation/generate_prc_reference.py`
- [R4] Modified inherent strain method (OSU seminar abstract, search) — https://mae.osu.edu/events/2021/03/modified-inherent-strain-method-predicting-residual-distortion-and-stress-laser
- [R5] NIST AM-Bench 2018 — https://www.nist.gov/node/1339701 (search); https://github.com/usnistgov/ambench (git, commit 77adb06c…)
- [R6] ISO/ASTM 52911-1 — catalogue search https://www.iso.org/search.html?q=52911-1 (not fetched)
- Repo: `.dependency-cruiser.cjs`, physics PHY-01/02/03/05/06 specs, aerospace 05/07/08 specs.

## 13. As built (M1 sheet springback, M3 FE springback, M4 core, 2026-11/12)

Built: M1 (`springback_calc`, `springback_compensation`, `check_process`, §13.3) and the additive-build lane of M4 (`am_build_setup`, `set_inherent_strain`, `add_release_step`, the deck, the per-phase results, the oracle and the real-ccx
test). Also built: M2 `check_am_overhang` and the M4 `process_report` (§13.4). Also built: M3 FE springback (§13.5). Also built: `am_calibrate_inherent_strain` (§13.6). Not built (open): V2 machining distortion.

| Item        | As built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Placement   | plugin `cae` (toolset `analysis`), `packages/domain-cae/src/process/`; `AnalysisType` += `am_build_distortion` and `AnalysisCase.am?: AmBuildSettings` in core (`model/analysis.ts`, `model/am.ts`); no `@phys` package exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Commands    | `am_build_setup` (direction, plate, supports, layer height; keeps strain and release steps), `set_inherent_strain` (exx, eyy, ezz in the build frame, `source` and `calibrated` mandatory), `add_release_step` (remove plate and / or supports once each, 3-2-1 points)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Probes      | not a parameter of `am_build_setup`: `add_result_probe` (u_x / u_y / u_z / u_mag) is reused; probe values are read per phase (`build`, then each release step name)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Build frame | z = build direction, x = document X made orthogonal to z (document Y when the build is within 0.9 of X), y = z x x; written as `*ORIENTATION` (VC-PRC-31: the same bar built along X reproduces the curvatures)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Layers      | build parts = parts of the case besides plate and supports; elements binned by centroid height above the plate top, `(k-1) t <= h < k t`; empty layers are skipped and reported in the deck header; at most 500 non-empty layers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Supports    | plate and supports are present from the start and never strained (they are not built layer by layer: TR-PRC-21 for supports stays open)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 3-2-1       | `support321`: P1 x y z, P2 the two axes orthogonal to the dominant axis of P1P2, P3 the axis of the largest component of (P1P2 /                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | P1P2 | ) x P1P3; always six independent rigid-body constraints (proved in the source, checked on 200 random triples); the deck snaps the points to the nearest nodes of the remaining parts and refuses shared nodes |
| Codes       | `PRC_CASE_TYPE`, `PRC_SOLVER_UNSUPPORTED`, `PRC_BUILD_SETUP_INVALID`, `PRC_BUILD_SETUP_MISSING`, `PRC_INHERENT_STRAIN_SOURCE_MISSING`, `PRC_INHERENT_STRAIN_INVALID`, `PRC_INHERENT_STRAIN_MISSING`, `PRC_INHERENT_STRAIN_UNCALIBRATED` (warning), `PRC_RELEASE_INVALID`, `PRC_RELEASE_UNSUPPORTED`, `PRC_LAYERS_TOO_MANY`, `PRC_LOADS_UNSUPPORTED`, `PRC_PART_NOT_BUILT`; with a mesh, `check_analysis` and the recorded results (`results.am.findings`) also report `PRC_LAYER_MESH_MISMATCH` (error: every empty geometric layer lies below the top one and its strain is lost; the deck header notes it too), `PRC_PROBE_ON_BUILT_NODE` (warning: the probe reads a node added with a later layer, 0.24 of the true curvature measured) and, with results, `PRC_LARGE_DEFLECTION` (warning: a phase moves more than 1 % of the largest mesh extent) |
| Data        | no inherent-strain table: the values and their `source` come from the caller, `calibrated: false` is a warning in `check_analysis` and in the command summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 13.1 Carrier decision (VC-PRC-31), measured with CalculiX 2.21

1. `*MODEL CHANGE, ADD=STRAIN FREE` needs `*STEP, NLGEOM` ("only possible for nonlinear calculations").
2. A temperature raised in the same step as the `ADD` is absorbed by the strain-free offset (a layer added and heated in one step shows no strain at all); a second
   `REMOVE` of elements that are already removed breaks the later activations (no strain at all): the deck removes every layer once, in step 1.
3. Nodal temperatures on the layer's nodes (the §5.3 sketch) cannot work: layers share their interface nodes, so a layer cannot be strained independently of its
   neighbours; with the delayed raise "node at the highest layer + 1" the first layers were strained while the next one was already stiffening the stack: the
   build curvature was 17 % low (10 layers, hex mesh, VC-PRC-30.b) and the strain history differs by one layer.
4. Adopted carrier: a GLOBAL temperature T = s after the strain step of build layer s, with one material per layer whose `*EXPANSION, TYPE=ORTHO, ZERO=0` rows are
   alpha(T) = e(T) / T, e(T) = eps clamp(T - (s - 1), 0, 1): layer s strains only while T goes from s - 1 to s, then saturates. Build steps use one increment with the minimum equal to it (no cut-back: an intermediate temperature would interpolate alpha linearly and apply a non-physical strain). Two steps per layer (activation, strain),
   so layer s + 1 is added only after layer s has its strain: this is the exact sequential model. Hex mesh, 10 layers x 0.2 mm on a 4 mm substrate, L = 40:
   curvature after the layers 0.9% below the generator (9.128e-4 against 9.2011e-4 /mm), after removing the substrate 2.0330e-3 against 2.0323e-3 /mm (0.02 %).
5. Printed displacements of nodes added with a layer start from zero at their activation: read the distortion on nodes that exist from the start (the plate
   surface) or clamp the plate during the build (the real process): a probe on the top face of a free plate read 0.24 of the curvature.
6. Large deflection (L = 160 mm, curvature 7e-4 /mm, end deflection 5 mm) makes the release step diverge in one increment and the build drift by 5 %: the
   method is for small distortions (the NLGEOM stack is only needed for the activation).

Real pipeline (`server/tests/feaAmBuild.test.ts`: Netgen conformal C3D10 size 0.3 mm, 30 x 1 mm bar, 2 mm plate + 3 x 0.5 mm layers, E 200 GPa, nu 0, eps -0.002):
the interface curvature after the build is 0.980 of the oracle, after the plate release 0.967 (tolerance 5 %); the bar built along X gives the same numbers within 2 %.

### 13.2 Oracle

`tests/helpers/layeredBeam.ts` ports §5.3 of the generator (Euler-Bernoulli, layer by layer, substrate release); `tests/unit/cae/process/oracle.test.ts` reproduces
`layered_eigenstrain.csv` to 1e-9 per layer, the total and the release, the Timoshenko bimetal form for one layer, and the all-at-once case (ratio 2.07).

### 13.3 M1: sheet springback (2026-11)

Plugin `cae` (toolset `analysis`: a plugin has one toolset, the shared proposal of §2 for a `manufacturing` toolset is not built), `packages/domain-cae/src/process/`:
`springback.ts` (pure numerics, `pow` rule: no `**` but literal squares), `springbackRows.ts` (rows), `bendMaterial.ts` (inputs), `sheetBends.ts` (07 read), one file per command.

| Item                      | As built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `springback_calc`         | `{ inputs: { thickness_mm, insideRadius_mm, angle_deg, E, yield, nu?, stressState } }`, or `material: { recordId, yieldProperty, at? }` instead of E and yield (both together is refused). `data` = the `SpringbackRow` fields (`u`, `regime`, `formedRadius`, `formedAngleDeg`, `springbackDeg`, `closedFormRatio` = 4u^3 - 3u + 1, `elasticLimitRadius`) + `inputs` (E, Y in MPa, nu, each with `source`), `method`, `warnings`, `unverified`, `reviewRequired`, `provenance`. An elastic bend: formed values `null`, warning `PRC_BEND_ELASTIC`                                                                                                                                                                                                                                                                                                                                                |
| `springback_compensation` | `{ id?, targets?, material: { thickness_mm?, E?, yield?, recordId?, yieldProperty?, at? }, nu?, stressState }`; `id` bends come ONLY from `execute('flat_pattern')` (formed radius = bend inside radius, formed angle = bend angle, rows keyed by bend id, thickness from the 07 rule when `thickness_mm` is absent; a different value is `PRC_GEOMETRY_INVALID`); `id` and `targets` may be combined. Rows: `toolRadius`, `toolAngleDeg`, `overbendDeg`, forward check `formedRadius` / `formedAngleDeg`. R_f(R_i) rises from 0 to infinity over u in (0, 1/2): every positive target above the bracket floor is reachable, so a target below the floor or one the bisection does not converge onto has null tool values, `regime: unreachable`, `reason` (`below_bracket` / `not_converged`) and `PRC_TARGET_UNREACHABLE` (never labelled elastic); every plastic row carries `sensitivity` κ = | d ln R_f / d ln Y | = 3u(2u+1)/((u+1)(1-2u)) at the solved tool u (a 1 % error of Y changes the formed radius by κ %; no warning, no threshold; the tool radius is NOT near E T/(2Y): a 192 mm target needs R_i 79.5 mm, κ 1.243). Hems (07 `hem` set) and zero-radius bends are not pure bends: they get no row and the warning `PRC_BEND_OUTSIDE_MODEL` with the bend id, the other bends are still computed; a part with only such bends is `PRC_NO_BENDS`. A malformed `flat_pattern` answer (no `lengthUnit`, a bend without id / angle / radius) is `PRC_NO_BENDS`, never skipped or defaulted |
| `check_process`           | `{ id, material, nu?, stressState, springbackThreshold?: { deg, source } }`; per bend the forward springback at the bend inside radius; findings `PRC_BEND_ELASTIC`, `PRC_SPRINGBACK_LARGE` (only with an explicit threshold), `PRC_THRESHOLD_UNSET`, `PRC_MATERIAL_UNVERIFIED`, and `FTR_BEND_RADIUS_BELOW_MIN` / `FTR_BEND_RADIUS_NO_TABLE_ROW` relayed (`relayed: true`) from `execute('check_sheet_metal')`; `status` pass / warn / fail                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Material                  | explicit `{ value, unit, source }` converted to MPa with `convertValue` (blank source, value <= 0: `PRC_MATERIAL_INPUT_MISSING`; unconvertible unit: `PRC_UNIT_INVALID`), or an 08 record read through `evaluate_property` (E and the named yield property in MPa, nu when present; `unverified` and its reasons echoed). No default for E, yield, nu or the threshold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Codes added to §7.1       | `PRC_UNIT_INVALID` (error: a stress unit that does not parse or is not a stress), `PRC_BEND_OUTSIDE_MODEL`, `PRC_TARGET_UNREACHABLE`, `PRC_RELAY_FAILED` (warnings; the last when `check_sheet_metal` is rejected, quoting its code). `check_process` also refuses a `thickness_mm` that disagrees with the 07 rule, like compensation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Not stored                | the three commands are read-only queries: no record is added to the document, so there is no stored data to validate on load                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Isolated suite            | `tests/unit/cae/process/sheetBends.test.ts` mocks the registry: `PRC_SHEET_METAL_UNAVAILABLE`, malformed answers, `PRC_RELAY_FAILED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Validation (`tests/unit/cae/process/springback.test.ts`, fixtures read from `validation/`, tolerance 1e-9 relative unless stated):

| VC              | Result                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| VC-PRC-10.a / b | `plans/prc_springback_calc.query.json`: R_f 4.98697250834 mm, theta_f 87.0921711264 deg, R_i/R_f 0.9625078125 (closed form and moment-curvature agree to 1e-12 for u in 0.01..0.49; `springback_ratio.csv` all 51 rows)                    |
| VC-PRC-10.c / d | plane strain nu 0.33: R_f 4.99260081439 mm; R_i = 192 mm: `regime: elastic`, `PRC_BEND_ELASTIC`, 191.9 mm plastic                                                                                                                          |
| VC-PRC-20.a / b | `plans/prc_springback_compensation.query.json`: tool R_i 4.62653839002 mm, 92.8768883175 deg; all five rows of `springback_compensation.csv`; the 07 bracket (T 1.6, R 4.8, 90 deg) reproduces the same tool values through `flat_pattern` |
| VC-PRC-50       | 07 bracket with a radius-table row of 6 mm: `FTR_BEND_RADIUS_BELOW_MIN` relayed, status fail                                                                                                                                               |
| VC-PRC-51       | no yield / blank source / zero value / wrong unit / missing record property: `PRC_MATERIAL_INPUT_MISSING` / `PRC_UNIT_INVALID`; a `typical`-basis record: `unverified: true`                                                               |
| VC-PRC-53       | every result `reviewRequired: true`, summary "Not approved: review required"                                                                                                                                                               |

### 13.4 M2 `check_am_overhang` and M4 `process_report` (2026-11)

Plugin `cae` (toolset `analysis`), `packages/domain-cae/src/process/`: `overhang.ts` (pure angles, bands, per-group statistics), `overhangSource.ts` (exact or mesh surface), `overhangCommand.ts`, `curvature.ts` (quadratic least squares), `reportSections.ts`, `reportCommand.ts`.

| Item              | As built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Angle             | alpha = atan2(‖n × b‖, -n.b) in degrees for n.b < 0 (the angle to the build plate, 0 = ceiling, 90 = wall; atan2 keeps 1e-6 deg near the ceiling, acos does not). The TR-PRC-30 text "90 - angle(n, -b)" contradicted VC-PRC-54 (30 deg face -> 30) and FR-PRC-11 and is corrected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Kernel            | kernel-optional, not `requiresKernel`: with `ctx.kernel` and a solid whose topology is all planar the rows are the exact faces (`face:<index>` or the kernel name, `method: exact`); otherwise (no kernel, a curved face, an instance, `source: mesh`) the world triangles of the entity grouped by facet normal to 1e-6 (`normal:<n>`, `method: mesh`, `fallback` says why). The native kernel answers `tessellateFace` null, so curved exact faces are not read from the kernel                                                                                                                                                                                                                                                                                                             |
| Params            | `{ id, buildDirection (any non-zero vector, normalised), bandsDeg? (0 first, 90 last, strictly increasing; default [0,15,30,45,60,90]), threshold? { downskinDeg in (0, 90], source }, source? auto / mesh, maxFaces? (default 100) }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Data              | `method`, `fallback`, `totalArea`, `downskinArea`, `bands[{ fromDeg, toDeg, area }]` (an edge angle belongs to the band above, 1e-9 deg slack), `faces[]` (min / max / mean angle, areas, normal, largest first), `facesTotal`, `belowThreshold { area, faceCount, faceIds }`, `findings`, `status` (pass / warn / fail), `reviewRequired`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Threshold         | explicit only: strictly below it is `PRC_OVERHANG_BELOW_THRESHOLD` (status fail, area and ids); without it `PRC_OVERHANG_THRESHOLD_UNSET` (warn) and the bands are still returned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Plate             | `plate { height, tolerance? }` (height = dot(point, b), tolerance at most 0.1 mm, checked in metres, default 1e-6 document units): a horizontal downward face is `onPlate` (area, ids; outside bands, `downskinArea` and the threshold) only when it is within tolerance of the plate top AND of the part's lowest level (a bridge or recess ceiling is never onPlate); without `plate` a flat bottom is a 0 deg ceiling. `process_report` passes, per built part, the top of the plate entity's oriented bounds along the build direction, only when the part's footprint (bounds projected orthogonally to b) lies inside the plate's; the plate footprint is approximated by its axis-aligned bounds. A face standing on a support is not recognised (support footprints are not modelled) |
| `process_report`  | `{ analysisId, curvature? { probeIds >= 3 of one u_x / u_y / u_z, axis }, overhang? { threshold?, bandsDeg? } }` on an `am_build_distortion` case with a set-up: set-up echo, layer plan, `check_analysis` AM items, and (state solved, summary re-verified against the artifact, never recomputed otherwise) each stored phase (`build`, release steps) with maxima and probe values, `maxDistortion`, per-phase beam curvature kappa of u(s) = c0 + c1 s + kappa/2 s^2 with residual rms, and `check_am_overhang` of every built part along the case build direction composed through `execute`. Per-layer values are not stored (only the end of the build and the release steps are solved phases). `unverified` for a missing / uncalibrated strain                                      |
| Not in the report | the sheet-bend commands (`springback_calc`, `check_process`) are per sheet part, not per AM case; they stay separate queries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

| VC        | Result (`tests/unit/cae/process/overhang.test.ts`, `report.test.ts`)                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VC-PRC-52 | no threshold: `PRC_OVERHANG_THRESHOLD_UNSET`, bands returned                                                                                                                                                                                 |
| VC-PRC-54 | prism with faces at 45 / 30 / 0 deg to the plate (build +Y): angles 45 / 30 / 0 to 1e-6 deg, areas to 1e-9, on the mesh path and on the exact path (scripted kernel topology; the native-kernel run on a real OCC solid is not in this lane) |
| analytic  | box tilted 30 deg: 30 / 60 deg faces of area 100; sphere lower hemisphere area 2 pi r^2 within 3 %, mean angle 1 rad; cone apex down: 45 deg, area pi r s within 1 %                                                                         |
| curvature | parabola recovered to 1e-12 (curvature, slope, offset)                                                                                                                                                                                       |

### 13.5 M3 FE springback (2026-12)

Plugin `cae`: `nonlinear/rotationDeck.ts` + the `rotation` step control (`add_analysis_step`), `process/arcFit.ts`, `feSpringback.ts`, `feSpringbackCommand.ts` (`fe_springback_report`).

- **`rotation` control**: `{ kind: "rotation", target, axisPoint (document units), axis (any non-zero), angleDeg (TOTAL, |angle| <= 360), ...increments }`. The deck writes one `*BOUNDARY` row per node of the target and per component the rotation can move (a component is left out when the axis is exactly a coordinate axis) with u = R(angle)(x - c) + c - x (mesh nodes, `lengthToAnalysis` on the axis point). The components written depend on the target part, not on the axis value: a solid target gets all three (the one along the axis as 0), a plane_stress / plane_strain target dof 1 and 2 only and needs an axis parallel to z (`NLS_CONTROL_INVALID` otherwise, at the command and in the deck); a rotation together with an imperfection is refused in the deck. Release = the next step of another control kind: the constraints are restated with `OP=NEW`, so only the clamp holds. Rotation steps of the same target continue the drive whatever the pivot or axis, so a bend can move its pivot from step to step (values ramp from the previous step).
- **Path**: the displacements ramp linearly inside a step, a chord and not a rotation. One ramp of the whole 38 degree test bend moves the end face on a chord that shortens the strip by 2.3 %: the slender strip buckles (Newton diverges even with 1e-6 increments). Split the bend into rotation steps, each ending on an exact pure-bending state (own pivot, curvature k/n, arc length kept): the chord between consecutive states is short and the strip is never compressed.
- **Core change**: `SolutionControl` gains the `rotation` variant (`model/analysis.ts`); `nonlinear_static` cases now accept `plane_stress` / `plane_strain` parts (CPS / CPE elements, their own writable element set in the deck builder); shells stay refused (at `set_part_idealization`, in the deck builder and at file load) and so does a contact pair on a part that is not solid (`FEA_PART_INVALID` in `add_contact_pair` / `update_contact_pair` and in the deck: on CPS / CPE the face labels 1 and 2 mean front and back). Stored form checked by `nonlinearValueProblems` (finite axis point, non-zero axis, |angle| <= 360).
- **`fe_springback_report`** `{ analysisId, formStep, releaseStep, fibre { from, to, tolerance }, planeNormal?, closedForm? { thickness_mm, E + yield | material, nu, stressState } }`, read-only, `reviewRequired`: the fibre is the mesh nodes within `tolerance` of a straight segment of the undeformed mesh (>= 5), at the stored last increment of each step the deformed position is mesh + DISP; Kasa circle refined by Gauss-Newton on the geometric residual (exact to 1e-9 on synthetic arcs), angle = sum of the signed steps about the centre. Data in mm / degrees: `formed` / `released` { radius, centre, angleDeg, residualRms, residualRelative }, `springbackDeg`, `radiusRatio`, `closedForm` { releasedRadius, releasedAngleDeg, closedFormRatio, u, regime, radiusDifference } with `R_i` := the fitted formed radius (the fibre must be the mid-surface): this is the moment-curvature closed form at the mid-surface curvature, `springback_calc` takes the inside radius. The release step must be load control with every multiplier 0 at its end. A collinear released fibre (full elastic springback) gives radius null, angle 0 and `PRC_FE_SPRINGBACK_RELEASED_STRAIGHT`; a `closedForm.stressState` that does not match the parts (plane*strain parts: plane_strain, else uniaxial) gives `PRC_FE_SPRINGBACK_STATE_MISMATCH`. The fibre segment in the data is in mm like every length. Items carry the `PRC_FE_SPRINGBACK*\*`codes.`nonlinear_report` echoes the rotation fields of a step and the snap-back indicator counts rotation steps whose |angleDeg| grows as advancing.

VC-PRC-11, real CalculiX 2.21 (`server/tests/feaSpringback.test.ts`): plane-strain strip L 40 x T 2 mm, 160 CPE8 (0.5 mm layers), E 70 GPa, nu 0.33, yield 300 MPa elastic-perfectly plastic (test inputs, not an alloy claim), clamped at x = 0, end face rotated to a mid-surface radius of 60 mm (u = 0.132, R_i/R_f = 0.613 by the closed form), NLGEOM, 4 rotation steps then a release step:

| Quantity (4 steps)                 | FE         | Closed form (E/(1 - nu^2), 2Y/sqrt(3)) | Difference            |
| ---------------------------------- | ---------- | -------------------------------------- | --------------------- |
| formed R (target 60 mm)            | 59.824 mm  | -                                      | -0.29 % of the target |
| released R_f                       | 97.821 mm  | 97.519 mm                              | +0.31 % (limit 5 %)   |
| released angle (formed 38.319 deg) | 23.433 deg | 23.508 deg                             | -0.32 %               |
| springback                         | 14.887 deg | 14.811 deg                             | -                     |

An 8-step run (not in the suite, run time) gave R_f 97.999 mm vs 97.671 mm (+0.34 %): the result does not depend on the number of steps once the chord is short. The plane-strain yield factor 2/sqrt(3) of the closed form is not exactly the FE initial yield (sigma_z = nu sigma_x while elastic), which does not show above 0.4 %. Open: punch / die with PHY-06 contact and `*MODEL CHANGE` tool removal (the second V1 route of §5.2), hardening materials, a mesher-made (Netgen) strip.

### 13.6 `am_calibrate_inherent_strain` (PRC-b, 2026-12)

Plugin `cae`: `process/calibration.ts` (pure secant) and `calibrationCommand.ts` (registry command `am_calibration_step`, read-only); host `server/src/fea/feaCalibrate.ts` (the loop), tool schema in `@protocol/feaTools` (toolset `analysis`).

- **Split (L6)**: the spec row is realised as a host tool plus a stateless registry command. `am_calibrate_inherent_strain { analysisId, measured { probe, value, unit, source }, fit, bounds, ratios?, phase?, tolerance?, timeoutS? }` (CLI `llull am_calibrate_inherent_strain`) loops on a PRIVATE copy of the document (the `levelHost` of `run_convergence_study`): `set_inherent_strain` with the trial -> the real `fea_solve` transport -> the probe reading of `process_report` -> `am_calibration_step { ..., trials [{ scale, value }] }`, which answers `solve` (the next scale and strain) or `done` (the fit) or refuses. All numbers (secant, bounds, tolerance, cap, result shaping) are the plugin's; the server only loops. The case must be meshed already (`fea_mesh`) and carry the probe (`add_result_probe`); the live document is never changed.
- **Model**: epsilon\* = s (rx, ry, rz), `ratios` default (1, 1, 1). Linear elasticity makes the probe reading linear in s with u(0) = 0, so the origin is a free first point: the first solve is at half the bound of larger magnitude (the midpoint of the bounds when 0 is not inside them, so every solved scale is inside), the second lands on the root of a linear response (secant through the origin and that point), then the secant runs through the last two solves. The layer activation on the deformed stack adds a small nonlinearity: 2 to 3 solves in practice; the cap is `MAX_CALIBRATION_SOLVES` = 6 (`PRC_CALIBRATION_NOT_CONVERGED`). Stop rule: relative residual |reading - measured| / |measured| <= `tolerance` (default `DEFAULT_CALIBRATION_TOLERANCE` = 1e-3, a named llull choice).
- **Bounds**: explicit `bounds { min < max }` of the scale, with |scale x ratio| < 0.1 (the `set_inherent_strain` limit). A root beyond them is solved once AT the bound (so the refusal is measured, not extrapolated) and then refused `PRC_CALIBRATION_OUT_OF_BOUNDS`, unless a solved reading on the far side of the target brackets the root inside the bounds: then `PRC_CALIBRATION_NOT_CONVERGED` (non-monotone response; no scale is ever solved twice); a root beyond a bound equal to 0 is refused at once (no strain reads 0: no solve at the origin); `trials` must hold distinct non-zero scales (`PRC_CALIBRATION_INPUT_INVALID`); a flat probe `PRC_CALIBRATION_NO_SENSITIVITY`.
- **Units**: `measured.unit` is any length unit of the 08 grammar, converted to the case unit system (`mm` / `m` / `in`); `trials[].value` and `data.residual` are in that analysis unit. `phase` defaults to the last phase of the case (`build` or a release step name): a coupon is measured after it is cut off the plate.
- **`orthotropic_xy` is refused** (`PRC_CALIBRATION_UNDERDETERMINED`): exx and eyy are two unknowns and the spec's single `measured` is one equation. Not invented: use `fit: scalar` with the known `ratios`, or calibrate two coupons built along different axes. A two-measurement form (two probes, 2 x 2 linear system from two solves) is the open extension.
- **Result** (`data`, action `done`): `fitted { exx, eyy, ezz }`, `scale`, `residual { value, relative, unit }`, `iterations`, `history [{ scale, value, residual }]`, `measured`, `tolerance`, `unverified: true` (one coupon, one probe, this mesh and layer lumping; the measured value is the caller's), `reviewRequired: true`, and `store`: the `set_inherent_strain` call (`calibrated: true`, `source` = the measurement) the agent makes explicitly. Nothing is stored and nothing goes to the 08 record by itself.
- **Verification**: `tests/unit/cae/process/calibration.test.ts` (secant, refusals, purity), `server/tests/feaCalibrate.test.ts` (loop with a fake solve: stop rule, refusals, live document untouched; and real CalculiX 2.21 on the hand-built tet bar of the unit fixtures, no Netgen needed because the mesh is given). Real run: a "measurement" = the tip u_z after the plate cut of a solve at exx = -0.002 (0.00564155 mm); the loop recovered exx = -0.00199997 (1.7e-5 relative) in 3 solves.
