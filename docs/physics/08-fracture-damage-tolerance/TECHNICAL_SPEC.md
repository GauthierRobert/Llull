# PHY-08: Fracture mechanics & damage tolerance — technical specification

Gap id **FRC** · status: specification · written 2026-10-15 · functional spec: [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md)
· validation: [`validation/README.md`](validation/README.md) · sources: [`validation/sources.md`](validation/sources.md)

`[Rn]` ≡ register id `Sn`. Placement follows physics README §6.2 (proposal pending README §5.1).

## 1. Current state in llull

| Area                  | What exists                                                                                                                                                                                                                                                                                                     | Path                                                                              | Limit for fracture                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Fracture / crack code | None: `grep -ril "crack\|stress.intensity\|paris" packages/` finds only two unrelated civil earthworks files (`packages/domain-aec/src/civil/earthworks/earthworks{Math,Commands}.ts`)                                                                                                                          | —                                                                                 | Everything is new                                                                                    |
| Material              | `Material { name, density, color, metalness, roughness, finish? }`; 08 MAT adds records; PHY-02 adds `materialModels`                                                                                                                                                                                           | `packages/core/src/model/types.ts` (line 639)                                     | No toughness or da/dN data                                                                           |
| FE                    | (aerospace 05) static linear analysis, Netgen meshing (`llull-mesh`), CalculiX, FRD reader, artifact store, `ctx.feaArtifacts`, idealizations `solid` / `plane_stress` / `shell`                                                                                                                                | `docs/aerospace/05-fea-cae-handoff/TECHNICAL_SPEC.md` §3                          | No crack seam, no plane strain, no singular elements, no J / K extraction                            |
| CalculiX              | `*CRACK PROPAGATION` (separate deck, S3-shell crack triangulation, K from uncracked stresses with shape factors F = 2/π, 2/π(1.04 + 1.1 s²), 1.12(1 − 0.02 s²), Richard K_eq, Paris-type law with threshold, critical and R corrections, 8 `*USER MATERIAL` constants); `*HCF`; plane-strain elements CPE6/CPE8 | CalculiX manual [R9] (commit fd588701)                                            | No contour / J / interaction integral keyword in the manual: K from FE must be llull post-processing |
| Fatigue               | (PHY-07) load histories, rainflow, `durability` slice                                                                                                                                                                                                                                                           | `docs/physics/07-fatigue/TECHNICAL_SPEC.md` §3.2                                  | Growth reuses histories and counting                                                                 |
| Signatures            | (09 PLM) `ctx.caller`, `ctx.signatures`, `record_signature`                                                                                                                                                                                                                                                     | `docs/aerospace/09-plm-configuration-traceability/TECHNICAL_SPEC.md` TR-PLM-07/16 | Used by the acceptance gate                                                                          |

## 2. Target architecture

> **Placement erratum (coordinator, 2026-10-15).** `.dependency-cruiser.cjs` rule `plugins-and-kernels-depend-on-core-only` forbids `packages/domain-physics` importing `@cae` (or any other package). Wherever this spec says `@phys` imports or extends `@cae`, read: the plugin registers its analysis type, deck fragments and result readers through the **core analysis extension port** proposed in [`../03-thermal-analysis/TECHNICAL_SPEC.md`](../03-thermal-analysis/TECHNICAL_SPEC.md) §2; fallback: the discipline lives inside the 05 FEA package. Decision pending in [`../README.md`](../README.md) §5.

```
src/ui (DT table, crack glyphs, acceptance dialog)        server/ (transports: export_crack_growth file write; V1 ccx crack deck run)
        ▼ dispatch
src/app installDefaultPlugins() + fracturePlugin (after caePlugin, fatiguePlugin)
        ▼
packages/domain-physics/src/fracture   (@phys/fracture) — CadPlugin "fracture", toolset "durability"
   commands/  define_crack, update_crack, delete_crack, create_crack_growth_case, update_crack_growth_case,
              delete_crack_growth_case, set_damage_tolerance_factors, stress_intensity, crack_growth_rate,
              compute_crack_growth, compute_residual_strength, compute_inspection_interval, compute_k_from_fe (V1),
              check_damage_tolerance, dispose_damage_tolerance_result (human gate)
   ksolutions/ centerThrough.ts, edgeThrough.ts, newmanRaju.ts (surface, corner, at hole — V1), registry.ts (validity ranges)
   growth/     laws.ts (paris, walker, forman, nasgro, table), closure.ts, integrate.ts (cycle-by-cycle, block, adaptive)
   residual/   residualStrength.ts, critical.ts
   fe/         interactionIntegral.ts (2D domain form, V1 3D), cracktip.ts (q-function rings), seam.ts (05 mesh extension)
   ccx/        crackPropagationDeck.ts (V1 hand-off writer / reader)
        ▼ core public API + @cae + @phys/fatigue public API (histories, counting)
packages/core/src/model/materialModel.ts  (PHY-02) — growth / toughness variants §3.1
packages/core/src/model/durability.ts     (PHY-07) — PHY-08 adds cracks, crackGrowthCases
```

**Laws.** L1 every change a command, results are queries; L2 `@phys` uses public APIs only, processes in `server/`;
L3 pure; L4 `durability` slice only, FE fields in the 05 artifact store; L5 zod + toolset `durability`; L6 server spawns
only (V1 ccx crack run); L8 ids `cr-<step>.<k>` (crack), `cg-<step>.<k>` (growth case), results recomputed; L9 no kernel
for handbook cracks; V1 crack seam is a 05 mesh-time operation in `llull-mesh` (shape boundary unchanged); L10 plugin.

**Technical requirements**

| Id        | Pri         | Requirement                                                                                                                                                                                                           |
| --------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TR-FRC-01 | MUST        | Plugin `fracture` in `packages/domain-physics`, toolset `durability` (shared with PHY-07); document extension validates the PHY-08 members of `durability`.                                                           |
| TR-FRC-02 | MUST        | Growth / toughness data are PHY-02 `MaterialModel` variants (§3.1); `@phys/fracture/models.ts` builds a read-only view converted to SI-mm or US units with basis, provenance, `unverified`. No material storage here. |
| TR-FRC-10 | MUST        | Through-crack K: centre `β = √sec(πa/W)` valid for 2a/W ≤ 0.7 (llull limit, stated as a llull choice, OQ-FRC-05); edge Tada (any a/b < 1 per [R2]) and polynomial (a/b ≤ 0.6).                                        |
| TR-FRC-11 | MUST        | Newman-Raju surface crack (tension) per §5.2, limits 0 < a/t < 1, 0.2 ≤ a/c ≤ 2, c/b < 0.5; results `unverified` with reason `K_SOLUTION_UNCONFIRMED` until OQ-FRC-01 closes.                                         |
| TR-FRC-20 | MUST (V1)   | Interaction integral, 2D domain form, linear elastic isotropic, plane stress / strain, ≥ 3 rings; K from I with E' (§5.4); J = (K_I² + K_II²)/E' reported.                                                            |
| TR-FRC-21 | SHOULD (V1) | CalculiX crack hand-off: map llull Paris-type model to the 8 constants ((da/dN)\_ref, ΔK_ref, m, ε, ΔK_th, δ, K_c, w) with C = (da/dN)\_ref / ΔK_ref^m [R9]; read back `KEQ`, `DADN`.                                 |
| TR-FRC-30 | MUST        | Constant-amplitude integration with closed-form Paris check (§5.5).                                                                                                                                                   |
| TR-FRC-31 | MUST        | Spectrum integration: cycle-by-cycle on the PHY-07 counted (or sequential) cycles; block mode with adaptive Δa/a ≤ 1 % and RK4 in ln a; agreement with VC-FRC-05/07 ≤ 0.1 %.                                          |
| TR-FRC-32 | MUST        | Laws §5.3 with explicit conventions (Walker γ form, NASGRO f source). Rate outside the model's ΔK / R data → `FRC_RATE_EXTRAPOLATED` warning, never silent.                                                           |
| TR-FRC-40 | MUST        | Residual strength and critical size §5.6.                                                                                                                                                                             |
| TR-FRC-41 | MUST        | Threshold / interval §5.7; factors explicit.                                                                                                                                                                          |
| TR-FRC-50 | MUST        | Agent-first result contract identical in shape to PHY-07 §5.7 (`factors`, `reviewRequired`, `unverified`, `provenance`, `disposition`); dispositions through the 09 signature port, bound to `dtInputHash`.           |

## 3. Data model

### 3.1 Material-model variants PHY-02 must include (`model/materialModel.ts`)

```ts
interface CrackGrowthConditions {
  readonly stressRatio?: number | 'per_curve';
  readonly environment?: string;
  readonly temperature?: Quantity;
  readonly orientation?: 'L-T' | 'T-L' | 'L-S' | 'T-S' | 'S-L' | 'S-T' | 'isotropic';
  readonly thickness?: Quantity;
  readonly testStandard?: string; // e.g. "ASTM E647-23b" as given by the source
  readonly dKRange?: { readonly min: number; readonly max: number; readonly unit: string }; // data coverage
}
type CrackGrowthMaterialModel =
  | {
      kind: 'da_dn_paris';
      C: number;
      m: number;
      units: 'm/cycle|MPa*m^0.5' | 'in/cycle|ksi*in^0.5';
      dKth?: number;
      conditions: CrackGrowthConditions;
    }
  | {
      kind: 'da_dn_walker';
      C: number;
      m: number;
      gamma: number;
      gammaNegativeR?: number;
      convention: 'dK_over_(1-R)^(1-gamma)';
      units: string;
      conditions: CrackGrowthConditions;
    }
  | { kind: 'da_dn_forman'; C: number; n: number; Kc: number; units: string; conditions: CrackGrowthConditions }
  | {
      kind: 'da_dn_nasgro';
      C: number;
      n: number;
      p: number;
      q: number;
      threshold: { dK0: number; Cth_pos?: number; Cth_neg?: number; a0?: number } | { dKth: number };
      toughness: { Kc: number } | { KIc: number; Ak: number; Bk: number; t0?: number };
      closure:
        | { kind: 'newman'; alpha: number; smaxOverSigma0: number }
        | { kind: 'table'; points: ReadonlyArray<readonly [R: number, f: number]> }
        | { kind: 'none' };
      units: string;
      conditions: CrackGrowthConditions;
    }
  | {
      kind: 'da_dn_table';
      families: ReadonlyArray<{ stressRatio: number; points: ReadonlyArray<readonly [dK: number, dadN: number]> }>;
      interpolation: 'log_log';
      units: string;
      conditions: CrackGrowthConditions;
    }
  | {
      kind: 'fracture_toughness';
      KIc?: Quantity;
      Kc?: ReadonlyArray<{ thickness: Quantity; value: Quantity }>;
      state: 'plane_strain' | 'plane_stress' | 'thickness_table';
      orientation?: CrackGrowthConditions['orientation'];
      testStandard?: string;
    };
```

The NASGRO-specific field names (`dK0`, `Cth_pos`, `Ak`, `Bk`, `alpha`, `smaxOverSigma0`) are proposals: the exact
threshold and toughness sub-models of the NASGRO equation must be confirmed against a primary NASGRO document before
PHY-02 freezes them (OQ-FRC-02).

### 3.2 Durability slice additions (`model/durability.ts`, PHY-07 owns the file, PHY-08 adds members)

```ts
export type CrackGeometry =
  | { kind: 'center_through'; a: Quantity; W: Quantity; t: Quantity } // a = half-length, W = full width
  | { kind: 'edge_through'; a: Quantity; b: Quantity; t: Quantity; form: 'tada' | 'polynomial' }
  | { kind: 'surface_semi_elliptical'; a: Quantity; c: Quantity; t: Quantity; b: Quantity; loading?: 'tension' | 'bending' } // b = half-width (Newman-Raju)
  | { kind: 'corner_quarter_elliptical'; a: Quantity; c: Quantity; t: Quantity; b: Quantity } // b = plate WIDTH W (ENG-5: built, tension)
  | { kind: 'through_at_hole'; a: Quantity; r: Quantity; W: Quantity; t: Quantity; sides: 1 | 2 } // V1
  | { kind: 'fe_seam'; analysisId: string; entityId: string; front: readonly Vec3[]; planeNormal: Vec3 }; // V1
export interface Crack {
  readonly id: string;
  name: string;
  geometry: CrackGeometry;
  location?: FeaTargetRef; // where it sits on the part (glyph, 05 stress pick-up)
  referenceStress: { source: 'history' } | { source: 'fe'; analysisId: string; loadCase: string; measure: 'normal_to_crack' };
}
export interface CrackGrowthCase {
  readonly id: string;
  name: string;
  crackId: string;
  material: { recordId: string; growthModelId: string; toughnessModelId: string; FtyBasis?: string };
  histories: { historyId: string; scale: number }[]; // PHY-07 histories (stress in MPa or load factors x reference)
  sequence: 'cycle_by_cycle' | 'rainflow_blocks';
  integration: { maxDaOverA: number }; // default 0.01, named
  retardation: 'none'; // MVP named default
  growth: { aInitial: Quantity; aDetectable?: Quantity; aTarget?: Quantity; cInitial?: Quantity };
  residualStrengthStress?: Quantity; // stress for a_crit (explicit)
  factors: {
    scatterThreshold?: { value: number; source: string };
    scatterInterval?: { value: number; source: string };
    profile?: 'none' | 'nasa_std_5019';
    marginalBand?: number;
  };
  dispositions: Record<
    string,
    {
      item: 'threshold' | 'interval' | 'life';
      inputHash: string;
      decision: 'accepted' | 'rejected';
      justification: string;
      signatureId: string;
    }
  >;
}
// DurabilityModel gains: cracks, crackOrder, crackGrowthCases, crackGrowthCaseOrder
```

V1 adds the 05 idealization member `{ kind: 'plane_strain'; thickness; sourceFacesNear }` (CalculiX CPE6/CPE8, deck keyword
`*SOLID SECTION` with thickness) as a PHY-08 contribution to 05's `Idealization` union, and a mesh control
`crackSeams: { crackId }[]`.

## 4. Commands

Plugin `fracture`, toolset `durability`.

| Name                                                 | Kind                     | Params sketch                                                                                                                                                                                                                 | Tags                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `define_crack` / `update_crack` / `delete_crack`     | mutating                 | `{ name, geometry, location?, referenceStress? }`                                                                                                                                                                             | @affects durability.cracks · @invariant dims > 0, a < t for part-through, a < W/2 (centre) · @failure → `FRC_CRACK_INVALID`; delete in use → `FRC_CRACK_IN_USE` |
| `create_crack_growth_case` / `update_…` / `delete_…` | mutating                 | `{ name, crackId, material, histories, sequence?, integration?, growth, residualStrengthStress?, factors? }`                                                                                                                  | @invariant models exist and units consistent · @failure `FRC_MODEL_MISSING`, `FRC_UNITS_MISMATCH`                                                               |
| `set_damage_tolerance_factors`                       | mutating                 | `{ caseId, scatterThreshold?, scatterInterval?, profile?, marginalBand? }`                                                                                                                                                    | @invariant factors ≥ 1 with source · @failure `FRC_FACTOR_INVALID`                                                                                              |
| `stress_intensity`                                   | query                    | `{ crackId \| geometry, stress: {value, unit}, phiDeg? }` → `data { KMPaSqrtM, beta, validity: {inRange, limits, accuracy, source}, unverified, provenance }`                                                                 | read-only                                                                                                                                                       |
| `crack_growth_rate`                                  | query                    | `{ material, growthModelId, dK: {value, unit}, R }` → `data { dadNMPerCycle, extrapolated, convention }`                                                                                                                      | read-only                                                                                                                                                       |
| `compute_crack_growth`                               | query                    | `{ caseId, samples?=200 }` → `data { lifeCycles, stopReason: 'fracture'\|'net_section_yield'\|'target'\|'geometry_limit'\|'runout', aFinalM, curve: [{N, aM, KmaxMPaSqrtM}] (bounded), factors, reviewRequired, unverified }` | @failure `FRC_INITIAL_CRITICAL`, `FRC_RESULTS_STALE`                                                                                                            |
| `compute_residual_strength`                          | query                    | `{ crackId \| caseId, sizes?[] , stress? }` → `data { curve: [{aM, sigmaKMPa, sigmaNetYieldMPa, residualMPa, governing}], aCriticalM?, governing }`                                                                           | read-only                                                                                                                                                       |
| `compute_inspection_interval`                        | query                    | `{ caseId }` → `data { thresholdCycles?, intervalCycles?, inUnit, aCriticalM, factors, reviewRequired, disposition }`                                                                                                         | @failure `FRC_SCATTER_FACTOR_UNSET`, `FRC_DETECTABLE_SIZE_UNSET`                                                                                                |
| `compute_k_from_fe` (V1)                             | query                    | `{ analysisId, crackId, method: 'interaction_integral'\|'j_integral', rings?=4 }` → `data { front: [{s, KI, KII, KIII, J}], ringSpreadPct, state }`                                                                           | reads `ctx.feaArtifacts` · @failure `FRC_NO_CRACK_SEAM`, `FRC_CONTOUR_SPREAD`, `FRC_RESULTS_STALE`                                                              |
| `check_damage_tolerance`                             | query                    | `{ caseId }` → pass / warn / fail items                                                                                                                                                                                       | AF-20                                                                                                                                                           |
| `dispose_damage_tolerance_result`                    | mutating, **human gate** | `{ caseId, item, decision, justification, signature }`                                                                                                                                                                        | @invariant 09 signature verified, bound to `dtInputHash` · @failure `FRC_HUMAN_GATE`                                                                            |
| ✱ `export_crack_growth`                              | transport                | `{ caseId, format: 'csv'\|'json', content: 'a_N'\|'K_a'\|'residual', path }`                                                                                                                                                  | writes with `--save` only                                                                                                                                       |
| ✱ `fea_crack_propagation` (V1)                       | transport                | `{ analysisId, crackId }`                                                                                                                                                                                                     | writes the ccx crack deck (TR-FRC-21), runs ccx, returns `KEQ`/`DADN` summary (review-only cross-check)                                                         |

## 5. Algorithms

### 5.1 Through cracks (TR-FRC-10)

K = β σ √(πa). Centre: β = √sec(πa/W) [R1]; edge (width b): Tada
β = √((2b/πa) tan(πa/2b)) · [0.752 + 2.02(a/b) + 0.37(1 − sin(πa/2b))³] / cos(πa/2b) (0.5 % any a/b), polynomial
β = 1.122 − 0.231(a/b) + 10.55(a/b)² − 21.71(a/b)³ + 30.382(a/b)⁴ (0.5 % for a/b ≤ 0.6) [R2]. Both edge forms
differ by < 1 % over 0.1 ≤ a/b ≤ 0.6 (generator assertion). Reference: VC-FRC-01, 02.

### 5.2 Newman-Raju surface crack (TR-FRC-11) — transcription to be confirmed (OQ-FRC-01)

K = S √(πa/Q) F(a/c, a/t, c/b, φ), Q = 1 + 1.464 (a/c)^1.65 (a/c ≤ 1) [R5]; F = [M1 + M2 (a/t)² + M3 (a/t)⁴] g f*φ f_w with
M1 = 1.13 − 0.09 a/c, M2 = −0.54 + 0.89/(0.2 + a/c), M3 = 0.5 − 1/(0.65 + a/c) + 14 (1 − a/c)^24,
g = 1 + [0.1 + 0.35 (a/t)²](1 − sin φ)², f*φ = [(a/c)² cos²φ + sin²φ]^¼, f*w = [sec(πc/(2b) √(a/t))]^½. Q, M1 and the
M2 denominator appear in search extracts of [R5] and FITNET; M3, g, f*φ, f_w are from the implementer's knowledge and
must be checked against TM-83200 before use as a gate (VC-FRC-04 is grade C). a/c > 1 branch: V1, same check.

As built (ENG-5): `ksolutions` is `fracture/kSolutions.ts`. Both aspect branches are implemented. For a/c > 1: Q = 1 + 1.464 (c/a)^1.65, M1 = √(c/a)(1 + 0.04 c/a),
M2 = 0.2 (c/a)^4, M3 = −0.11 (c/a)^4, g = 1 + [0.1 + 0.35 (c/a)(a/t)²](1 − sin φ)², f_φ = [(c/a)² sin²φ + cos²φ]^¼, f_w as above (grade C, written from the
implementer's knowledge like the a/c ≤ 1 terms; NTRS still unreachable). Published validity enforced by named refusals: 0 < a/t < 1, 0.2 ≤ a/c ≤ 2, c/b < 0.5 (b = plate
HALF-width), φ ∈ [0°, 180°]; `define_crack` / `update_crack` / `stress_intensity` refuse with `FRC_CRACK_INVALID` (message names each violated ratio), `phiDeg` outside [0, 180]
with `FRC_PARAMS_INVALID`. `stress_intensity` returns `front[]` (K every 15° from the surface point to 180°). Bending and corner cracks: see "ENG-5 bending and corner" below; hole cracks are not built.
No a/c < 0.2 extrapolation (the paper's a/c → 0 edge-crack-like limit is outside the fitted range and is refused, not approximated).
Checks that do not need the paper text (`tests/unit/cae/fracture/newmanRaju.test.ts`): Q against the exact ellipse integral E(k)² to 0.15 % over a/c 0.2…2 (the paper quotes 0.13 %);
the two branches of F join at a/c = 1 to < 0.5 % for all φ and a/t; limits F(a/c = 1, a/t = 0, φ = 90°) = 1.04 and the surface-point ratio g(0) = 1.1. The tabulated values of the paper
(and VC-FRC-04, generated by the same transcription) are NOT an independent confirmation: OQ-FRC-01 stays open and results keep `FRC_K_SOLUTION_UNCONFIRMED`.

### 5.3 Growth laws (TR-FRC-32)

| Law    | da/dN                                                              | Notes                                                                                             |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Paris  | C ΔK^m                                                             | [R6]; CalculiX writes the same law as (da/dN)\_ref (ΔK/ΔK_ref)^m [R9]                             |
| Walker | C [ΔK / (1 − R)^(1−γ)]^m                                           | convention stored; py-fatigue writes its intercept with a different exponent grouping (OQ-FRC-04) |
| Forman | C ΔK^n / [(1 − R) K_c − ΔK]                                        | infinite at K_max = K_c                                                                           |
| NASGRO | C [((1 − f)/(1 − R)) ΔK]^n (1 − ΔK_th/ΔK)^p / (1 − K_max/K_crit)^q | [R7]; f = Newman function, table or R; ΔK ≤ ΔK_th → 0; K_max ≥ K_crit → fracture                  |
| Table  | log-log interpolation in ΔK, linear in R between families          | outside the table → `FRC_RATE_EXTRAPOLATED`                                                       |

Newman closure f (as commonly quoted with the NASGRO equation, grade C): A0 = (0.825 − 0.34α + 0.05α²)
[cos(π S_max/(2σ0))]^(1/α), A1 = (0.415 − 0.071α) S_max/σ0, A3 = 2A0 + A1 − 1, A2 = 1 − A0 − A1 − A3;
f = max(R, A0 + A1R + A2R² + A3R³) for R ≥ 0, f = A0 + A1R for −2 ≤ R < 0.

### 5.4 Interaction integral (TR-FRC-20, V1)

For a 2D crack tip with local axes (x₁ along the crack), domain form over rings of elements around the tip with a smooth
weight q (1 at the tip, 0 on the outer ring):
I^(1,2) = ∫_A [σ_ij ∂u_i^aux/∂x₁ + σ_ij^aux ∂u_i/∂x₁ − σ_ik ε_ik^aux δ_1j] ∂q/∂x_j dA, with Williams auxiliary fields
for pure mode I and II; K_I = (E'/2) I^(1,I), K_II = (E'/2) I^(1,II), E' = E (plane stress) or E/(1 − ν²) (plane strain);
J = (K_I² + K_II²)/E' [R10]. Evaluated at Gauss points of the 05 artifact (element stresses and displacement gradients
re-computed from nodal displacements in `@phys`, not from averaged FRD stresses). Ring spread = (max − min)/mean over
rings 2…n; > 5 % → `FRC_CONTOUR_SPREAD`. The crack seam (duplicate nodes on the crack faces) is made at mesh time in
`llull-mesh` by fragmenting the face with the crack line (OCCT) and duplicating its nodes (Netgen has no crack plugin, OQ-FRC-06); ring refinement uses the 05 `refinements` mechanism (size ≈ a/50 at the tip).

As built (ENG-5 core): `compute_k_from_fe` (`fracture/computeKFromFe.ts`) runs the 2D domain form of the interaction integral
(`interactionIntegral.ts`, Williams auxiliary fields in `williams.ts`, CPS3/4/6/8 shape functions in `planeElements.ts`) in TypeScript:
a few thousand Gauss points per ring, far inside the 0.5 s budget, so no sidecar. q is 1 within k d0 of the tip and falls linearly to 0
at (k + 2) d0 (d0 = largest node distance of the tip elements); K is the mean of rings 2..n and the spread is taken on the dominant mode.
It reads the stored DISP field of a verified solved analysis and refuses with `FRC_ANALYSIS_NOT_FOUND`, `FRC_RESULTS_STALE`,
`FRC_RESULTS_MISSING`, `FRC_MESH_UNSUPPORTED`, `FRC_TIP_NOT_FOUND`, `FRC_NO_CRACK_SEAM`, `FRC_CONTOUR_SPREAD`. Verified on exact
fields: pure Williams K_I / K_II and the Westergaard centre crack (K_I = sigma sqrt(pi a)) to <= 0.2 % on every ring, rotated mixed mode
(inclined crack, K_I = sigma sqrt(pi a) cos^2 b, K_II = sigma sqrt(pi a) sin b cos b) to <= 1 %. Not built yet: the `fe_seam` crack
geometry and the seam in `llull-mesh` (the mesh must already carry the seamed crack), the 3D front (K_III, per-node values), the
`crackId` / `method: j_integral` parameters and the CalculiX NAFEMS R0020 run (AC-3), retardation, surface cracks.

Thermal strain (ENG-5c, extended by ENG-5 CTE): a thermo_static analysis whose temperature field strains a material is supported, plane stress,
isotropic stiffness (an orthotropic stiffness: see "As built (orthotropic stiffness, ENG-5)" below). The material may have an isotropic or an in-plane orthotropic CTE (`cte` / `thermalStrain` models of directions 1 and 2;
direction 3 is required by the deck rules and unused in plane stress), constant or temperature dependent. With eps_th the in-plane thermal strain,
the Hooke step uses the mechanical strain eps - eps_th, and the divergence of the integrand without q, sigma^aux_ij eps_th_ij,1 (equilibrium and the
mechanical-strain symmetry of C cancel the rest; valid for ANY eigenstrain field when C is constant over the domain and symmetric; isotropy of the stiffness is needed only because the Williams auxiliary fields are the isotropic ones, which the orthotropic branch replaces), gives the extra domain term
I += integral sigma^aux_ij eps_th_ij,1 q dA (Shih, Moran & Nakamura 1986, J with thermal strain; Walters, Paulino & Dodds 2005 for the
interaction form).

As built (ENG-5 CTE):

- The temperature is taken at the nodes of the stored field (uniform / expression / table / thermal result) and interpolated to each Gauss point by the
  element shape functions, as the solver does; the strain is evaluated at the Gauss-point temperature (`fracture/thermalExpansion.ts`).
- Table basis: the CTE is the SECANT CTE about the reference, alpha_s(T), eps_th = alpha_s(T) (T - T_ref) per material axis. The table is the same one the
  solver deck gets (`thermomech/cte.ts` `secantExpansion`, `orthoCte.ts`): instantaneous or secant source models are converted by PHY-01 / PHY-04 and sampled
  at <= 10 K steps, linear between rows. So the K integral and the solver use one strain law.
- T-dependent CTE: eps_th,1 = (d eps_th / dT) T,1 = (alpha_s + (T - T_ref) d alpha_s / dT) T,1, with d alpha_s / dT the slope of the secant table row
  (piecewise constant, zero outside the table). The d alpha_s / dT part is essential (a constant-alpha_s term for the manufactured field below is 130 x worse).
- Orthotropic CTE: eps_th = R diag(alpha_s1, alpha_s2)(T - T_ref) R^T, material axis 1 at angle psi from the crack axis (axes = document X / Y unless
  `set_material_orientation`; the orientation must lie in the model plane and agree across the mesh parts of the material), the Hooke strain and the
  term sigma^aux_ij (d eps_th_ij / dT) T,1 are evaluated in the crack frame.
- Validity: the isotropic branch uses the Williams auxiliary fields, exact for an isotropic C. An orthotropic CTE with an isotropic stiffness stays valid
  (the identity above needs C constant and symmetric, not the CTE isotropic). An orthotropic STIFFNESS given as an `elastic_orthotropic` / `elastic_transversely_isotropic` default set takes the anisotropic
  branch ("As built (orthotropic stiffness, ENG-5)"); one given as directional E / nu / G property models is refused (`FRC_THERMAL_IN_DOMAIN`, "orthotropic stiffness": no nu / G pairing of the directions is defined).
- E / nu that depend on temperature over the field range (the deck writes an `*ELASTIC` table) make C vary in the domain: the identity misses a dC/dx1 term, so K is refused `FRC_THERMAL_IN_DOMAIN` ("C is not constant in the domain"); E and nu are read at the property temperature only when they are constant over the range.
- Refused `FRC_THERMAL_IN_DOMAIN`: E / nu depending on temperature, an orthotropic stiffness given as directional property models or whose parameters are not literal constants (any material with a thermal strain), an orthotropic CTE with a direction missing (TMC_CTE_ORTHO_INCOMPLETE), material directions out of the
  plane, a rotated part without an orientation, parts of one material with different orientations, a CTE without a usable basis or outside its validity,
  a field that cannot be resolved. `data.thermal` = { alphaPerK, alpha2PerK (secant CTE along axes 1 / 2 at the field extreme farthest from T_ref),
  orthotropic, temperatureDependent, referenceK, minK, maxK }.
- Plane strain (CPE elements): the eigenstrain is (1 + nu) alpha dT in plane for an isotropic CTE, alpha_i + nu alpha_3 for an orthotropic one; see "As built (plane strain)" below.
- Fixtures (CPS8, 10 cells, K_ref = 50 sqrt(pi) MPa sqrt(mm) in the numerics file): constant alpha with a linear gradient and free expansion
  u = alpha G (x^2/2 - y^2/2, x y): |K|/K_ref = 1.1e-4, unchanged from the pin (the term is essential: without it K is ~3e3 times larger). Manufactured
  T-dependent solution: alpha_s(T) = c + d (T - T_ref) with T chosen so that eps_th = F x exactly (harmonic: compatible, stress-free), K = 0 truth:
  |K_I|/K_ref = 1.8e-4 (10 cells), 6.3e-5 (20 cells), versus 2.3e-2 for the constant secant c. Orthotropic (alpha1 = 8e-6, alpha2 = 16e-6): uniform dT
  and linear gradient free expansion, material axes at 0 and 30 degrees, and a crack frame at 40 degrees with axes at 70 degrees: |K|/K_ref < 1e-6 (uniform),
  < 5e-4 (gradient); the same gradient with the axes 90 degrees off is >= 20 x worse. Linearity: K(alpha_s = c + d dT) - K(0) = [K(c) - K(0)] + [K(d dT) - K(0)]
  to 1e-9. Command-level: uniform free expansion with a rising CTE (secant 11.4e-6 about 20 degC at 120 degC), orthotropic CTE with and without a
  material orientation, K = 0 to 1e-6. Uniform dT has an irreducible 1e-7 K_ref residual from the singular-field quadrature (not roundoff).
  A restrained (non-free) expansion fixture or an exact analytic K for a gradient with a real stress field is not fixtured.
- Left: temperature-dependent E / nu inside the ring (E and nu are taken at the property temperature), a restrained-expansion analytic K. (Orthotropic stiffness: built, see below.)

As built (plane strain, ENG-5):

Derivation (isotropic stiffness E, nu; 3D state with total eps_33 = 0, auxiliary eps_33^aux = 0):

- Williams auxiliary fields: the plane-stress formulas with the Kolosov constant kappa = 3 - 4 nu (plane stress: (3 - nu) / (1 + nu)); the in-plane stresses are the same functions of
  (r, theta), the strains come from the plane-strain compliance eps_ij = (1 + nu)/E [(1 - nu) sigma_ij - nu sigma_kk delta_ij] (`williams.ts`, `hooke`).
- K <-> J: E' = E / (1 - nu^2), J = (K_I^2 + K_II^2) / E', K = (E'/2) I^(1,mode) (the same domain integral as plane stress).
- Out-of-plane stress: sigma_33 = nu (sigma_11 + sigma_22) - E alpha_3 dT (the second term only with a thermal strain). It does NOT enter the interaction integral:
  the interaction strain energy is sigma_ij eps^aux_ij summed over 3D indices, eps^aux_33 = 0 and eps_33 = 0, so only the in-plane contraction remains, the same expression
  as in plane stress with the plane-strain Hooke law. (sigma_33 is therefore not computed.)
- Thermal strain: with the mechanical strain eps^m = eps - eps_th (3D) and eps_33 = 0, eps^m_33 = -alpha_3 dT; the in-plane Hooke law of the 3D state is
  sigma_ij = C^ps_ijkl (eps_kl - eps_th_kl - nu alpha_3 dT delta_kl), with C^ps the plane-strain stiffness (lambda eps_33^m = -lambda alpha_3 dT = -C^ps (nu alpha_3 dT delta)).
  So the 2D problem is plane-strain elasticity with the in-plane eigenstrain eps*\_ij = eps_th_ij + nu alpha_3 dT delta_ij, and the plane-stress derivation of the
  thermal domain term holds with eps* (valid for any eigenstrain field when C is constant): I += integral sigma^aux_ij eps*\_ij,1 q dA. Isotropic CTE: eps* = (1 + nu) alpha dT delta
  (the Shih, Moran & Nakamura 1986 / Walters, Paulino & Dodds 2005 factor); orthotropic in-plane CTE: eps* = R diag(alpha_1, alpha_2) R^T dT + nu alpha_3 dT delta with alpha_3 the CTE of
  the out-of-plane direction 3 (the material axes lie in the plane). The temperature-dependent case uses the secant tables of every direction, and
  the rate d eps*/dT = d eps_th/dT + nu d(alpha_s3 (T - T_ref))/dT delta.

Built: an idealization kind `plane_strain` (`set_part_idealization idealization: plane_strain`, the same z = 0 face, thickness and sourceFacesNear as `plane_stress`) writes CPE3 / CPE4 / CPE6 / CPE8
(`llull-mesh` `shell.rs` prefix `CPE`, the deck's expected prefix `CPE`, boundary dofs 1-2, no pressure, `*SOLID SECTION` thickness as plane stress), read back through the same expanded-node
mapping (`PLANAR_TYPES`), mesh quality, VTU and singularity screens. `compute_k_from_fe` takes the state from the element family of the 2D blocks (CPS = plane stress, CPE = plane strain;
one state per mesh, a mesh mixing both is refused `FRC_MESH_UNSUPPORTED`) and reports `data.state`. The thermal strain of a plane-strain analysis adds the out-of-plane CTE (`PlaneThermal.outOfPlane`); the integral
refuses a thermal model whose state disagrees with the material (`FRC_THERMAL_IN_DOMAIN`), an orthotropic stiffness without a nu / G pairing, E / nu depending on temperature, an incomplete orthotropic CTE as in plane stress. Generalised plane strain
(eps_33 != 0) and axisymmetric elements are not supported and not read (CPE5 / CAX\* blocks are not 2D blocks for this command: `FRC_MESH_UNSUPPORTED`).

Verification (no mesher needed: the mesh is hand-built, the deck is the real writer's, the solve is CalculiX 2.21):

- Exact fields, `tests/unit/cae/fracture/computeKPlaneStrain.test.ts`: mixed-mode Williams (K_I = 1.5, K_II = -0.7, plane strain) on CPS3 / 4 / 6 / 8 shapes to 3 % / 1 % / 1 % / 0.5 % on every ring,
  Westergaard plane-strain centre crack through the command on CPE3 / 4 / 6 / 8 (CPE8 0.5 %), J = K^2 (1 - nu^2) / E to 1e-9; the plane-stress kappa on the plane-strain field misses K by more than 2 %.
  Thermal free expansion (eigenstrain (1 + nu) alpha dT, uniform, cooling, rising CTE: K / K_ref < 1e-6; linear gradient < 5e-4; the plane-stress eigenstrain on the same field is more than 1e-2); orthotropic CTE
  (8e-6, 16e-6 in plane, 30e-6 out of plane; axes at 0 and 30 degrees, uniform and gradient) K / K_ref < 1e-6 / 5e-4.
- Real solve, `server/tests/feaFracturePlaneStrain.test.ts` (skipped without ccx): single-edge-cracked strip, plane strain, b = 20 mm, a/b = 0.5, length 4 b, 100 MPa end loading (a statically equivalent end force, equal nodal split on the end nodes of the CPE8 edge, not a consistent traction; Saint-Venant at h/b = 2 makes the tip insensitive) (the NAFEMS R0020 2.1 geometry of
  validation/sources.md S4, long strip so the stress-controlled closed form applies), CPE8 hand-built mesh with the seam; handbook Tada form (S2, `k_solutions_table.csv`) beta = 2.8266 -> K_I = 50.10 MPa sqrt(m).
  Cells of 1 mm: 48.79 (-2.61 %); 0.5 mm: 49.43 (-1.33 %): first order in h (quadratic elements without quarter-point tip elements); Richardson extrapolation 50.08 (-0.05 %), inside the 0.5 % of the closed form.
  K_II / K_I < 1 %, ring spread < 0.01 %. A one-element CalculiX CPE4 under uniform dT confirms the solver's own thermal law: u = (1 + nu) alpha dT L and sigma_zz = -E alpha dT (eps_33 = 0).

As built (orthotropic stiffness, ENG-5): anisotropic auxiliary fields (`orthotropicPlane.ts`, `complex.ts`, `orthotropicMaterial.ts`).

Sources: Sih, Paris & Irwin (1965) Int. J. Fracture Mech. 1, 189-203 (near-tip fields of a rectilinearly anisotropic body, energy release rate coefficients); Lekhnitskii, Theory of Elasticity of an Anisotropic Body
(characteristic equation, p_k / q_k); the interaction integral with these fields: Kim & Paulino (2003) CMAME 192, 1463-1494 and Int. J. Numer. Meth. Engng 58, 1639-1657; Wang, Yau & Corten (1980) Int. J. Fracture 16, 247-260
(M-integral of an anisotropic body). The formulas were written from the implementer's knowledge, not from the papers (no access in the container); each one is verified numerically, not by citation (below). The energy release coefficients c11 and c22 are
the Sih-Paris-Irwin forms; c12 was derived here from the crack-closure integral and is verified against the contour J-integral of the fields.

- Material: the default constitutive set's `elastic_orthotropic` (E1, E2, E3, nu12, nu13, nu23, G12, G13, G23) or `elastic_transversely_isotropic` (expanded by `resolveOrthotropicConstants`) law, constants in MPa at the analysis property temperature.
  Material axis 1 at angle psi from the crack axis x1 (axes = document X / Y unless `set_material_orientation`, whose only home is `thermomech.orientations`: thermo_static / coupled cases; a rotated part without one is refused `FRC_PARAMS_INVALID`
  naming TMC_ORIENTATION_REQUIRED, an axis out of the plane too), material axis 3 = the out-of-plane axis.
- Branch by material kind, never by a limit: an isotropic set / property models take the Williams path unchanged (bit-identical, pinned by the existing suites and `computeKOrthotropic.test.ts`); an orthotropic set whose constants are isotropic to a relative 1e-9
  (E, nu equal on all axes, G = E / 2 (1 + nu)) is read as isotropic with E1, nu12 (the anisotropic fields are singular at mu1 = mu2); every other orthotropic set takes the anisotropic path.
- Reduced compliance in the crack frame, [e11, e22, gamma12] = A [s11, s22, s12]: plane stress, A = a (the in-plane block of the 3D compliance rotated by psi); plane strain (e33 = 0), A = b, b_ij = a_ij - a_i3 a_j3 / a33 with a_i3 the in-plane strain of a unit
  sigma_33 and a33 = 1 / E3. Hooke is A^-1. A not positive definite is refused (`FRC_PARAMS_INVALID`).
- Characteristic roots: a11 mu^4 - 2 a16 mu^3 + (2 a12 + a66) mu^2 - 2 a26 mu + a22 = 0 (a16 = A[0][2], a26 = A[1][2], a66 = A[2][2]), mu_1, mu_2 the two roots with Im > 0 (Durand-Kerner + Newton polish, `polynomialRoots`).
- Auxiliary fields (K = 1; z_k = x1 + mu_k x2, principal square root, crack on the negative x1 axis; Re of complex expressions; p_k = a11 mu_k^2 + a12 - a16 mu_k, q_k = a12 mu_k + a22 / mu_k - a26):
  mode I: s11 = Re[mu1 mu2 / (mu1 - mu2) (mu2 / sqrt z2 - mu1 / sqrt z1)] / sqrt(2 pi), s22 = Re[(mu1 / sqrt z2 - mu2 / sqrt z1) / (mu1 - mu2)] / sqrt(2 pi), s12 = Re[mu1 mu2 / (mu1 - mu2) (1 / sqrt z1 - 1 / sqrt z2)] / sqrt(2 pi);
  mode II: s11 = Re[(mu2^2 / sqrt z2 - mu1^2 / sqrt z1) / (mu1 - mu2)] / sqrt(2 pi), s22 = Re[(1 / sqrt z2 - 1 / sqrt z1) / (mu1 - mu2)] / sqrt(2 pi), s12 = Re[(mu1 / sqrt z1 - mu2 / sqrt z2) / (mu1 - mu2)] / sqrt(2 pi);
  u1,1 and u2,1 (x1 derivative of the displacement u_i = K sqrt(2 / pi) Re[...sqrt z_k...], so sqrt z_k becomes 1 / (2 sqrt z_k)): mode I: Re[(mu1 p2 / sqrt z2 - mu2 p1 / sqrt z1) / (mu1 - mu2)] / sqrt(2 pi) (u1), the same with q (u2);
  mode II: Re[(p2 / sqrt z2 - p1 / sqrt z1) / (mu1 - mu2)] / sqrt(2 pi) (u1), the same with q (u2). The strain is A s (not recomputed from the displacement), so the interaction energy is s_ij e^aux_ij as in the isotropic branch.
- Energy release rate and M - K relation: J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2, c11 = -(a22 / 2) Im[(mu1 + mu2) / (mu1 mu2)], c22 = (a11 / 2) Im[mu1 + mu2], c12 = (1 / 2) Im[a11 mu1 mu2 - a22 / (mu1 mu2)] (a = A, so b in plane strain;
  c12 = 0 for axes along the crack axes). The interaction integral of J^(total) = J + J^aux + M gives M = 2 c11 K_I K_I' + c12 (K_I K_II' + K_II K_I') + 2 c22 K_II K_II', hence [2 c11, c12; c12, 2 c22] [K_I, K_II] = [M^(I), M^(II)] with the unit
  mode I / II auxiliary fields. Isotropic: c11 = c22 = 1 / E', c12 = 0 (K = E' / 2 M). `data.material` of an orthotropic result: { kind: 'orthotropic', E1..G23, axisAngleDeg, unit: 'MPa' }; J_NPerM = the quadratic form above.
- Half-model (mode I): the crack line is a symmetry line only for a16 = a26 = 0; then K_I = 2 x (M^(I) / (2 c11))_half; axes off the crack axes refuse `FRC_SYMMETRY_UNSUPPORTED`.
- Thermal strain: the domain term sigma^aux_ij d(eps*_ij)/dx1 carries over unchanged (it needs C constant and symmetric, and the auxiliary fields of the same C). Plane strain with an orthotropic C: eps*_p = eps_th,p - (a_p3 / a33) alpha_3 dT = eps_th,p + R diag(k1, k2) R^T alpha_3 dT,
  k1 = nu13 E3 / E1, k2 = nu23 E3 / E2 (isotropic: k1 = k2 = nu; `PlaneThermal.outOfPlane.axisCoupling`, absent for isotropic stiffness so that path is untouched). Constants must be literal quantities (a property-model reference may depend on temperature, C would vary in the
  domain: refused `FRC_THERMAL_IN_DOMAIN`, "literal constants"); the orthotropic set takes no `elasticTable`.

Verification:

- Fields (`tests/unit/cae/fracture/orthotropicPlane.test.ts`, strongly anisotropic carbon / epoxy ply E1 / E2 = 14, axes along the crack, at 35 degrees and at -70 degrees (plane strain)): strain of the stress equals the symmetric gradient of an independently written displacement and du/dx1 its derivative (2e-6, finite difference),
  equilibrium (5e-6) and traction-free crack faces (1e-7), unit normalisation s22 = 1 / sqrt(2 pi x) (1e-12), the contour J-integral of the fields equals c11 K_I^2 + c12 K_I K_II + c22 K_II^2 for mode I, II and mixed (1e-6, mean of the three states), M of a pure auxiliary field returns its K (1e-12).
- Isotropic limit (E2 = E (1 + d), nu23 = nu (1 + d), G12 = G (1 - d)): the worst relative stress / strain / du error against the Williams fields is 4.4e-4 (d = 1e-3), 4.4e-6 (1e-5), 4.4e-8 (1e-7), 4.5e-10 (1e-9), 5e-11 floor (1e-11) in plane stress, 4.9e-4 ... 4.9e-10 in plane strain: linear in d (the root separation is sqrt(d) scale, 6e-5 at d = 1e-9, the cancellation error stays 1e-11); c11, c22 equal 1 / E' to 1e-7.
- Integral on exact fields (`orthotropicIntegral.test.ts`, K_I = 1.5, K_II = -0.7, CPS8 10 cells, rings 2..4): K_I / K_II within 0.15 % / 0.4 % (axes along the crack), 0.15 % / 0.41 % (35 degrees), 0.10 % / 1.3 % (plane strain -70 degrees, ring 2; 0.02 % rings 3-4), CPS4 within 1 % / 3 % (ring 2), CPS6 0.3 % / 0.7 %; a rotated crack frame; J equals the quadratic form to 1e-12;
  the isotropic fields on the orthotropic solution miss K by more than 20 %. Command (`computeKOrthotropic.test.ts`): K_I / K_II / J of the exact field through `compute_k_from_fe` (plane stress / strain, axes 0 / 35 / -70 degrees, crack at 40 degrees), isotropic-set path bit-identical,
  half-model aligned / rotated, thermal free expansion of an orthotropic body (K / K_ref < 1e-6 uniform, < 5e-4 gradient, axes 0 / 30 / -50 degrees, plane stress and strain with the coupling k_i).
- Real CalculiX 2.21 (`server/tests/feaFractureOrthotropic.test.ts`, skipped without ccx): centre crack 2a = 2 mm in a 40 x 80 mm plate (a / W = 0.05), CPS8 / CPE8 hand-built mesh with the seam, 0.1 mm cells at both tips, uniform end traction as consistent nodal forces,
  remote sigma_yy = 100 MPa: K_I = sigma sqrt(pi a) x Feddersen sqrt(sec(pi a / 2W)) = 1.0031 for ANY anisotropy (Sih, Paris & Irwin 1965: stress-loaded K does not depend on the elastic constants), K_II = 0. Measured K_I / reference - 1 at the right tip (the left tip equal to 4 digits):
  plane stress E_x 60 / E_y 20 GPa -0.12 %, E_x 20 / E_y 60 GPa +0.01 %, plane strain E_x 60 / E_y 20 GPa -0.12 %, plane stress axes rotated 30 degrees -0.07 %, plane strain axes rotated -60 degrees -0.11 %; K_II / K_ref <= 2e-5 for aligned axes, 8e-4 for rotated
  (a nonzero K_II would show a wrong a16 / a26 term: the exact value is 0); ring spread <= 0.05 %. Tolerances asserted: K_I 0.5 %, K_II 0.2 %. An equal nodal split of the end force (the isotropic strip test's loading) puts the load on the finely meshed centre: +6 % to +44 % in the same plates, so the test replaces the writer's `*CLOAD` by
  consistent nodal forces. A one-element CalculiX CPE4 under uniform dT with `*ELASTIC, TYPE=ENGINEERING CONSTANTS` and `*EXPANSION, TYPE=ORTHO` confirms the plane-strain eigenstrain: u = (alpha_i + k_i alpha_3) dT L to 1e-9.
- The deck writer does not write an orthotropic stiffness (`FEA_MATERIAL_ELASTIC_UNSUPPORTED`): the real-solve test patches the writer's `*ELASTIC` (and, for rotated axes, `*ORIENTATION` + the section's ORIENTATION) in the ccx runner and re-records the results against the document that carries
  the orthotropic set; the rotated case retypes the case thermo_static for the read-back (the only place the material axes can be recorded).

Left (orthotropic): REACHABILITY: fea_solve cannot produce orthotropic results (the deck writer refuses an orthotropic default set), the only user route is fea_import_results of an external .frd, and a rotated orthotropic axis in a static 2D analysis is unreachable (set_material_orientation is thermo_static only, and thermo_static carries no 2D parts); not built: an import-route test, the in-plane-isotropic shortcut (a material isotropic only in the analysis plane relies on the root solver splitting a repeated root). Also: the deck writer for an orthotropic elastic set and material axes for static analyses (today an orthotropic K needs results from another route or the test patch above; `set_material_orientation` is thermo-mechanical only); directional E / nu / G property models
(no nu / G pairing of the directions); temperature-dependent orthotropic constants over the field; an orthotropic finite-width correction / published edge-crack factor (no source reachable offline: only the infinite-plate centre crack is used); a CalculiX-solved thermal orthotropic K (2D thermal analyses unsupported).

Left (plane strain): thermo_static analyses cannot carry 2D parts (`set_part_idealization` and the deck writer accept static / modal / buckling only), so a CalculiX-solved thermal plane-strain K is not run
end to end (only the solver convention above and the synthetic free-expansion fixtures); generalised plane strain; axisymmetric CAX elements; a plane-strain restrained-expansion analytic K; the `llull-mesh` CPE output is edited
but not rebuilt here (Netgen not available in this environment: untested).

Symmetric half-models (ENG-5c, mode I only): when a ring reaches a free edge on the crack line ahead of the tip, every node of that edge
must carry a symmetry support (kind `symmetry` with its nodes on the crack line, or a `displacement` support fixing only the normal dof
to 0; crack line aligned with x or y). On that line sigma_12 = 0, u_2 = 0 and the mode-I auxiliary field has the same, so the integrand
flux vanishes there and the half-domain integral is half the full one: K_I = 2 x (E'/2) I_half, K_II = 0 by symmetry (J = K_I^2 / E').
Another support on the edge, no support or a non-aligned crack line refuse with `FRC_SYMMETRY_UNSUPPORTED`; the result carries the info item `FRC_HALF_MODEL_MODE_I` (mesh the full plate for mixed mode). The ring spread divisor has a floor of 1e-3 E' max|grad u| sqrt(outer radius), so K ~ 0 fixtures are not refused. Fixture: half of the Westergaard
mesh (upper half, roller or symmetry edge, also rotated 90 degrees) gives the full-model K_I to 1e-9.

### 5.5 Integration (TR-FRC-30/31)

- Constant amplitude: closed form for Paris, β = 1: N = (a0^(1−m/2) − af^(1−m/2)) / (C (m/2 − 1)(Δσ√π)^m) (m ≠ 2;
  m = 2: N = ln(af/a0)/(C π Δσ²)). Reference 776 634.44 cycles (VC-FRC-05).
- General: adaptive RK4 in u = ln a, dN/du = a / (da/dN); step limited by Δa/a ≤ `maxDaOverA`; cycle-by-cycle summation
  for spectra (a\_{n+1} = a_n + da/dN(ΔK_n, R_n)); K_max checked every cycle against K_c and σ_net against Fty.
- Spectra: PHY-07 `sequence: cycle_by_cycle` uses the reversal sequence (pairs of consecutive reversals as half
  cycles); `rainflow_blocks` uses rainflow cycles per block and applies them in the counted order (no retardation).
- Runout cap 1e8 cycles → `FRC_RUNOUT`.

As built (ENG-5), retardation and surface growth:

- `retardation` of a case is absent (none, the byte-identical default path) or `{ kind: 'wheeler', exponent m > 0, source, plasticZone: 'plane_stress' | 'plane_strain' }`; neither the exponent
  nor the plastic-zone choice has a default (`FRC_RETARDATION_INVALID` for a missing / blank source, exponent ≤ 0, no Fty on the record, `rainflow_blocks` (the load order is lost) or a surface crack).
  `{ kind: 'willenborg', source, plasticZone, shutOffRatio? }` is the second model (below); the same refusals apply (the `source` documents the model and shut-off choice).
- Wheeler (`retardation.ts`): the block cycles are applied in their stored order. r_p,i = K_max,i² / (α π F_ty²), α = 1 (plane stress) or 3 (plane strain), Fty from the record. The envelope
  a_ol + r_p,ol is the largest a + r_p reached so far (starts at aInitial); a cycle at size a with a + r_p,i < envelope grows at C_p · (da/dN), C_p = (r_p,i / (envelope − a))^m, else at the plain rate.
  Substeps are limited by da ≤ maxDaOverA · a (and a fraction of the remaining zone distance while retarded); explicit first order, so the error scales with maxDaOverA. Once the per-cycle factors of two
  consecutive block passes agree to 1e-3 the pass growth is repeated analytically (steady state, bounded by the step limit, the stop size and the runout).
- Validation (`wheeler.test.ts`): a single 0–200 MPa overload followed by 0–100 MPa cycles (centre crack, β = 1, Paris C 1e-11 m 3, Fty 300, m_w = 2, plane stress): the life to 8 mm equals the independent
  Simpson integral of da / (C_p C ΔK^m) over the overload zone to 0.3 % (maxDaOverA 0.001); the rate right after the overload is C_p = (S_i / S_ol)^(2 m_w) = 1/16 to 2 %; constant amplitude gives C_p = 1 (Wheeler path = block integral to 0.2 %).
  No published numeric Wheeler example was reachable offline; no claim is made about agreement with a published test.
- Surface cracks (`surfaceGrowth.ts`) integrate in two degrees of freedom: da/dN at φ = 90° and dc/dN at φ = 0° with the same growth law and the Newman-Raju K at each point (no separate c-direction law); `growth.cInitial`
  is required (no default); explicit midpoint steps in blocks with da/a, dc/c ≤ maxDaOverA; stops: aTarget, K ≥ K_c at either point, a/t ≥ 1 (breakthrough), the Newman-Raju range, runout. Validation: matches an
  independent small-step RK2 integration of the same law to 0.2 % in life and in c. `compute_inspection_interval` refuses a surface crack (`FRC_SURFACE_INTERVAL_UNSUPPORTED`: one detectable size does not define (a, c)).
  `aCriticalM` / residual-strength curves of a surface crack hold c at its initial value.

### 5.6 Residual strength and critical size (TR-FRC-40)

σ_K(a) = K_c / (β(a) √(πa)); σ_ny(a) = Fty (1 − 2a/W) (centre crack; edge: Fty (1 − a/b)); residual = min; critical size
at stress σ: root of β(a) σ √(πa) − K_c = 0 by bisection in (0, a_geom); net-section size a_ny = W/2 (1 − σ/Fty). Fty from
the 08 record with explicit basis. Reference VC-FRC-10…12.

### 5.7 Threshold and interval (TR-FRC-41)

threshold = N(a_initial → a_crit(σ_rs)) / SF_threshold; interval = N(a_detectable → a_crit) / SF_interval; both reported
in cycles and in the history unit; unset factor → `FRC_SCATTER_FACTOR_UNSET`; profile `nasa_std_5019` → life factor 4
`sourceStatus: "unconfirmed"` (results `unverified`). Reference VC-FRC-13/14.

### 5.8 Numerical tolerances

| Item                             | Value                              |
| -------------------------------- | ---------------------------------- |
| Root finding (critical size)     | bisection to 1e-12 m               |
| RK4 in ln a                      | ≤ 0.1 % vs closed form (VC-FRC-05) |
| Cycle-by-cycle                   | exact summation in double          |
| Interaction integral ring spread | ≤ 5 %                              |

## 6. Interop & persistence

| Format                         | Direction | Notes                                                                                                              |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------ |
| a-N / K-a / residual CSV, JSON | out       | ✱ `export_crack_growth`                                                                                            |
| CalculiX crack deck (V1)       | out / in  | `*CRACK PROPAGATION`, `*USER MATERIAL, CONSTANTS=8`, S3 crack triangulation; `KEQ`, `DADN` read back from FRD [R9] |
| NASGRO / AFGROW                | none      | no file-format claims; tabular export only                                                                         |
| Licensed models                | in        | 08 private libraries                                                                                               |
| Document                       | persist   | `durability.cracks`, `durability.crackGrowthCases`, dispositions with `dtInputHash`                                |

## 7. CLI / MCP / UI surfaces

CLI: `llull <command>`; `llull guide` fracture section (units MPa·√m vs ksi·√in, the factor rules, minimal handbook plan,
end with `check_damage_tolerance`). MCP: toolset `durability`, prompt `damage_tolerance_quick_check`. UI: review only.

### 7.1 Stable error and check codes (AF-11)

| Code                                        | Severity                   | When                                         | Ids / path              | Remediation                                  |
| ------------------------------------------- | -------------------------- | -------------------------------------------- | ----------------------- | -------------------------------------------- |
| `FRC_CRACK_INVALID`                         | error                      | non-positive dims, a ≥ t, a ≥ W/2            | crack id, param path    | correct the geometry                         |
| `FRC_CRACK_IN_USE`                          | error                      | deleting a crack used by a case              | crack, case ids         | delete the case first                        |
| `FRC_K_SOLUTION_OUT_OF_RANGE`               | error                      | ratio outside the solution's validity        | crack id, ratio, limits | use FE K (V1) or another geometry            |
| `FRC_K_SOLUTION_UNCONFIRMED`                | warning                    | Newman-Raju before OQ-FRC-01 closes          | crack id                | treat as indicative                          |
| `FRC_MODEL_MISSING`                         | error                      | no growth / toughness model                  | record id               | add a model (PHY-02)                         |
| `FRC_MODEL_UNAVAILABLE`                     | error                      | private model unresolved / redacted          | library id              | register the library locally                 |
| `FRC_DATA_UNVERIFIED`                       | warning (not suppressible) | typical / unstated data, unconfirmed profile | model ids               | use verified data                            |
| `FRC_RATE_EXTRAPOLATED`                     | warning                    | ΔK or R outside model data                   | case id, ΔK             | extend data or accept as indicative          |
| `FRC_UNITS_MISMATCH`                        | error                      | model units incompatible with case           | param path              | fix units                                    |
| `FRC_INITIAL_CRITICAL`                      | fail                       | K_max ≥ K_c at a_initial                     | case id                 | smaller flaw or redesign                     |
| `FRC_RUNOUT`                                | info                       | no stop within 1e8 cycles                    | case id                 | —                                            |
| `FRC_SCATTER_FACTOR_UNSET`                  | error                      | threshold / interval factor missing          | case id                 | `set_damage_tolerance_factors` with a source |
| `FRC_DETECTABLE_SIZE_UNSET`                 | error                      | interval requested without a_detectable      | case id                 | give the NDE detectable size with source     |
| `FRC_FACTOR_INVALID`                        | error                      | factor < 1 or no source                      | param path              | correct                                      |
| `FRC_NO_CRACK_SEAM`                         | error                      | FE K without a seamed mesh                   | analysis id             | add `crackSeams`, re-mesh                    |
| `FRC_CONTOUR_SPREAD`                        | error                      | ring spread > 5 %                            | crack id, spread        | refine the tip mesh                          |
| `FRC_PARAMS_INVALID` (orthotropic)          | error                      | orthotropic set not positive definite, rotated part / out-of-plane axis without a valid orientation | analysis id | fix the constants; `set_material_orientation` (thermo_static) |
| `FRC_SYMMETRY_UNSUPPORTED` (orthotropic)    | error                      | half-model with the material axes off the crack axes | analysis id    | mesh the full plate                          |
| `FRC_THERMAL_IN_DOMAIN` (orthotropic)       | error                      | thermal field with directional E / nu / G models or non-literal orthotropic constants | analysis id | give an `elastic_orthotropic` set with literal constants |
| `FRC_RESULTS_MISSING` / `FRC_RESULTS_STALE` | error                      | 05 results absent / inputs changed           | ids                     | re-solve / re-run                            |
| `FRC_MARGINAL_BAND_UNSET`                   | warning                    | no band                                      | case id                 | owner / company rule                         |
| `FRC_DISPOSITION_PENDING`                   | warning                    | interval / threshold not accepted            | case id                 | reviewer acceptance                          |
| `FRC_HUMAN_GATE`                            | error                      | agent or no valid signature on acceptance    | case id                 | qualified reviewer in the desktop app        |

### 7.2 Agent-first compliance

AF-01/02/03 (registry, descriptions, guide), AF-04/10 (units, unit-suffixed fields), AF-05 (plans), AF-11 (§7.1),
AF-13 (deterministic integration), AF-20 (`check_damage_tolerance`), AF-21 (curves as data), AF-30 (validity ranges,
integration limits held as data), AF-31 (FR-FRC-09), AF-32 (FR-FRC-13), AF-33 (FR-FRC-11), AF-34/34a
(`dispose_damage_tolerance_result` + 09), AF-35 (`provenance`: solution id, law, convention, inputs), AF-40 (V1 FE
transport progress), AF-42 (`--dry-run`).

## 8. Performance & robustness budgets

| Budget                                     | Target                                          |
| ------------------------------------------ | ----------------------------------------------- |
| Constant-amplitude growth                  | ≤ 50 ms (adaptive)                              |
| Cycle-by-cycle spectrum growth, 1e6 cycles | ≤ 2 s in TS                                     |
| Interaction integral, 4 rings, 2D          | ≤ 0.5 s per tip                                 |
| Output                                     | curves down-sampled to `samples` points (AF-12) |

## 9. Test strategy

| Layer                                  | Tests                                                                                                                                                             | VC            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Unit (`tests/unit/physics/fracture/*`) | K library, validity, laws, closure, integration vs closed form, residual strength, interval, CalculiX constant mapping; every command happy + failure + `is pure` | 01, 02, 04–16 |
| Integration (05 + ccx, V1)             | NAFEMS 2.1 interaction integral; centre-crack plate vs secant                                                                                                     | 03, 17        |
| Golden                                 | `validation/plans/*` once commands exist                                                                                                                          | 05, 10        |
| Agent-first                            | codes, factors, gate, unverified, stale                                                                                                                           | 20            |

## 10. Delivery plan

| M       | Content                                                                                                                                        | Depends on                      | Effort |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------ |
| M1      | durability additions, cracks, through-crack K, `stress_intensity`, laws, `crack_growth_rate`, constant-amplitude integration, VC-01, 02, 05–09 | PHY-07 M1, PHY-02 variants §3.1 | 2 w    |
| M2      | spectrum integration (PHY-07 histories), residual strength, intervals, factors, gate, `check_damage_tolerance`, export, VC-10…14, 20           | M1, 09 signatures               | 2 w    |
| M3      | Newman-Raju (after OQ-FRC-01), corner / hole cracks (V1 prep), CalculiX constant mapping (VC-15, 16)                                           | M2                              | 1.5 w  |
| M4 (V1) | crack seam in 05 meshing, plane strain idealization, interaction integral 2D, VC-03, 17                                                        | aerospace 05 M3                 | 3 w    |
| M5 (V1) | 3D front interaction integral, ccx `*CRACK PROPAGATION` cross-check transport, retardation options                                             | M4                              | 3 w    |

## 11. Open questions / decisions needed

1. **OQ-FRC-01** Newman-Raju equations: a human must check §5.2 against NASA TM-83200 / EFM 15 (1981) (NTRS blocked from
   this session) before VC-FRC-04 becomes a gate.
2. **OQ-FRC-02** NASGRO equation sub-models (threshold ΔK_th(R) form with ΔK0, Cth; toughness K_c(t) with Ak, Bk; closure
   coefficients): confirm from a primary NASGRO document; licence status of the NASGRO materials database for private use.
3. **OQ-FRC-03** Scatter factors for threshold and interval (AC 25.571-1D, CS 25.571 AMC, NASA-STD-5019): no default until
   confirmed by a human.
4. **OQ-FRC-04** Walker convention (γ and the exponent grouping) to store per model; confirm with the data source.
5. **OQ-FRC-05** Centre-crack secant validity limit: llull proposes 2a/W ≤ 0.7; find a source for the accuracy statement.
6. **OQ-FRC-06** Crack seam: Netgen (NG1) has no crack-seam node duplication, so llull implements it in
   `llull-mesh` or in `@phys` after meshing.
7. **OQ-FRC-07** NAFEMS R0020 original values (paid): obtain the publication to confirm the 3.0 target and test 2.2.
8. **OQ-FRC-08** AFGROW (commercial, LexTech) / NASGRO cross-runs as acceptance evidence: who runs them and with which
   licence?

## 12. References

[R1]–[R19] in [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) §11 and [`validation/sources.md`](validation/sources.md).
Repository paths: `packages/core/src/model/types.ts`, `packages/core/src/plugins/plugin.ts`, `packages/mcp/src/toolsets.ts`,
`docs/aerospace/05-fea-cae-handoff/TECHNICAL_SPEC.md`, `docs/physics/07-fatigue/TECHNICAL_SPEC.md`,
`docs/aerospace/09-plm-configuration-traceability/TECHNICAL_SPEC.md`.

As built (ENG-5, Willenborg and bending / corner cracks):

- Willenborg (`retardation.ts`, same cycle-by-cycle driver, zone and envelope as Wheeler; opt-in `retardation.kind = 'willenborg'`). Sources: Willenborg, Engle & Wood (1971, AFFDL-TR-71-1) effective-stress model; Gallagher & Hughes (1974, AFFDL-TR-74-28) generalized form with
  the shut-off overload ratio. Inside the overload zone (`a + r_p,i < a_ol + r_p,ol`) `K_req = K_ol sqrt((a_ol + r_p,ol - a) / r_p,ol)`, `K_red = phi (K_req - K_max,i)+`, `K_max,eff = K_max - K_red`, `K_min,eff = max(K_min - K_red, 0)`,
  `da/dN = f(K_max,eff - K_min,eff, R_eff = K_min,eff / K_max,eff)` with the case growth law; `K_max,eff <= 0` gives no growth. Plain Willenborg: `phi = 1` (named assumption: the shut-off overload ratio is then 2 at the overload size).
  Generalized: `phi = (1 - DeltaK_th / K_max) / (R_so - 1)`, `shutOffRatio` R_so > 1 (given with its source, no default; DeltaK_th from the Paris / NASGRO threshold, 0 for other laws), so an overload of ratio R_so arrests growth.
  Assumptions: r_p uses the same alpha as Wheeler (1 plane stress, 3 plane strain; Willenborg's original zone is the alpha = 1 form); with an R-independent law (Paris) the effect comes only from the clipped `K_min,eff` (R = 0 cycles). A fully arrested crack ends as `runout` (1e8 cycles) at the overload size.
  Validation (`willenborg.test.ts`): 1.6x overload then 0-100 MPa: life to 8 mm equals the independent Simpson integral of `da / (C K_max,eff^m)` to 0.5 %; a 2x overload (plain) and R_so = 1.6 at 1.6x stop growth; R_so = 2 equals plain; larger R_so retards less.
  No published numeric Willenborg example was reachable offline; no claim of agreement with a published test.
- Bending (`loading: 'bending'` on a surface crack; stress history = outer-fibre bending stress): `K = H F sigma_b sqrt(pi a / Q)`, `H = H1 + (H2 - H1) sin^p phi`, `p = 0.2 + a/c + 0.6 a/t`, `H1 = 1 - 0.34 a/t - 0.11 (a/c)(a/t)`,
  `H2 = 1 + G1 a/t + G2 (a/t)^2`, `G1 = -1.22 - 0.12 a/c`, `G2 = 0.55 - 1.05 (a/c)^0.75 + 0.47 (a/c)^1.5` (a/c <= 1 branch). a/c > 1 branch (c/a): `p = 0.2 + c/a + 0.6 a/t`, `H1 = 1 - (0.04 + 0.41 c/a)(a/t) + (0.55 - 1.93 (c/a)^0.75 + 1.38 (c/a)^1.5)(a/t)^2`, `G1 = -2.11 + 0.77 c/a`, `G2 = 0.55 - 0.72 (c/a)^0.75 + 0.14 (c/a)^1.5`, `H2 = 1 + G1 a/t + G2 (a/t)^2`. Transcribed from the implementer's knowledge (NTRS unreachable); the check available without the paper is that every H term equals the a/c <= 1 branch at a/c = 1 (`H1 = 1 - 0.45 a/t`, `G1 = -1.34`, `G2 = -0.03`, `p = 1.2 + 0.6 a/t`: measured jump < 5e-10 at every phi and a/t), which pins the sums of the c/a coefficients but not each one separately.
  H2 goes negative for deep cracks (a/c = 1, a/t = 0.8: -0.091): `stress_intensity` then reports K < 0 with the item `FRC_K_NEGATIVE_CRACK_CLOSED` (the equation does not cover crack-face contact).
- Corner crack (`corner_quarter_elliptical`, tension, `b` = plate width W): Q as the surface crack; `F = (M1 + M2 (a/t)^2 + M3 (a/t)^4) g1 g2 f_theta f_w`, `M1 = 1.08 - 0.03 a/c`, `M2 = -0.44 + 1.06 / (0.3 + a/c)`,
  `M3 = -0.5 + 0.25 a/c + 14.8 (1 - a/c)^15`, `g1 = 1 + [0.08 + 0.4 (a/t)^2](1 - sin theta)^3`, `g2 = 1 + [0.08 + 0.15 (a/t)^2](1 - cos theta)^3`, `f_theta` as `f_phi`, `f_w = 1 - 0.2 L + 9.4 L^2 - 19.4 L^3 + 27.1 L^4` with `L = (c / W) sqrt(a/t)` (Newman-Raju 1984 polynomial, not the centre-crack secant); theta in [0, 90 deg]
  (`stress_intensity` front every 15 deg to 90); 0.2 <= a/c <= 2, c/W < 0.5. a/c > 1 branch (c/a): `M1 = sqrt(c/a)(1.08 - 0.03 c/a)`, `M2 = 0.375 (c/a)^2`, `M3 = -0.25 (c/a)^2`, `g1 = 1 + [0.08 + 0.4 (c/t)^2](1 - sin theta)^3`, `g2 = 1 + [0.08 + 0.15 (c/t)^2](1 - cos theta)^3` with `(c/t)^2 = (c/a)^2 (a/t)^2` (corrected in review from a `0.08 sqrt(c/a)` / `(c/a)(a/t)^2` recall that was 2.2 % unconservative at the depth point; still grade C, OQ-FRC-01 open), `f_theta = [(c/a)^2 sin^2 theta + cos^2 theta]^(1/4)` (the surface-crack f_phi form with the corner angle), `f_w` unchanged. Measured F jump across a/c = 1 (a/t 0..0.95, theta 0..90 deg): < 3e-4 relative (the published M2 fit gives 0.375385 against 0.375 for the a/c > 1 form). The g1 / g2 terms and the f_theta form were checked in review against the reviewer's recollection of TM-85793 (g1 / g2 corrected); continuity at a/c = 1 cannot check them, so they stay grade C until the tables are compared. Corner bending is not built (no bending H for corner cracks transcribed): `loading` exists only on the surface crack. Both reuse the surface 2-DOF growth path (`surfaceGrowth.ts`: solved geometry is the surface kind with `loading` / `site`).
- NR table check: NTRS (ntrs.nasa.gov, TM-83200 / TM-85793) is blocked by the cloud container's egress policy (HTTP 403 on CONNECT), so the published F / H tables could NOT be compared. All Newman-Raju formulas (tension, bending H, corner) stay grade C,
  written from the implementer's knowledge, and `FRC_K_SOLUTION_UNCONFIRMED` stays on every surface / corner result. Tests check limits and internal consistency only (`bendingCorner.test.ts`) plus the pinned corner `f_w` ratio. OQ-FRC-01 remains open.
