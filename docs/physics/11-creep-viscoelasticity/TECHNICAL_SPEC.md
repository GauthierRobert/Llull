# PHY-11: Creep, stress relaxation and viscoelastic time response — technical specification

Gap id **CRP** · status: M1 + M2 built, M3 partly (2026-11-08, §13) · written 2026-10-15 · functional spec: [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md)
· validation: [`validation/README.md`](validation/README.md) · sources: [`validation/sources.md`](validation/sources.md)

Placement follows [`../README.md`](../README.md) §6.2 and is a **proposal** pending decision §5.1 there.

## 1. Current state in llull

### 1.1 Today's code (verified 2026-10-15)

| Area | What exists | Path | Limit for creep |
| ---- | ----------- | ---- | --------------- |
| Material | `Material { name, density, color, metalness, roughness, finish? }`; `create_material(name, density, …)`, `assign_material(materialName, entityIds)` | `packages/core/src/model/types.ts` (`interface Material`), `packages/core/src/commands/document/materials.ts` | No elastic, creep or viscoelastic data |
| Analyses | None. Packages are `core`, `domain-aec`, `kernel-manifold`, `kernel-occt`, `mcp`; no `domain-cae` / `domain-physics` | `packages/` | — |
| Motion | Kinematic joints, drives and `motion_study` (no forces, no time-dependent material) | `packages/core/src/commands/motion/` | — |
| Plan reports | `StepReport { index, path?, command, ok, summary, affected }` | `packages/core/src/commands/project/types.ts` | AF-14 adds `error?`, `data?`, `aliases` (aerospace prerequisite) |
| MCP toolsets | `TOOLSET_NAMES = core, 2d, 3d, measure, parametric, assembly, exchange, building, civil` | `packages/mcp/src/toolsets.ts` | `analysis` is added by 05 |
| Server processes | `pythonExchange.ts`, `childProcesses.ts` (tracked children) | `server/src/` | 05 adds `feaSolve.ts` |

A case-insensitive grep of `packages/`, `server/src` and `src/` (`*.ts`) for the whole words `creep`, `viscoelastic`,
`relaxation` (in the material sense) and `Prony` finds no capability.

### 1.2 Baseline assumed (aerospace packs and PHY-00/01/02 built first)

| From | What PHY-11 uses |
| ---- | ---------------- |
| 05 FEA (`@cae`) | `AnalysisModel` / `AnalysisCase` (`model/analysis.ts`), `FeaTarget`, constraints incl. `displacement` with DOF values, loads, mesh controls, probes, `record_fe_mesh` / `record_fea_results` with the artifact-store trust model, transports `fea_mesh` / `fea_solve` / `fea_export`, INP writer, FRD/DAT readers, `compute_margins`, `dispose_margin` (human gate), `check_analysis`, codes `FEA_*` |
| 08 MAT | `MaterialRecord`, `PropertyValue`, `Provenance`, `Basis`, private libraries (`storage: 'private'`, TR-MAT-31/32), `lib/quantity.ts` unit grammar |
| PHY-01 | `PropertyModel = table \| fit(form, coeffs, validRange)` with a refusal outside the range |
| PHY-02 | `MaterialModel` kinds referenced **by name** here: `norton` (A, n, m, temperature table), `garofalo`, `prony` (E∞, terms Eᵢ/τᵢ), `wlf` (C1, C2, Tr, valid range); query `material_point_response`; CalculiX export of `*CREEP` |
| PHY-00 | benchmark runner reading `expected_results.json` |

## 2. Target architecture

> **Placement erratum (coordinator, 2026-10-15).** `.dependency-cruiser.cjs` rule `plugins-and-kernels-depend-on-core-only` forbids `packages/domain-physics` importing `@cae` (or any other package). Wherever this spec says `@phys` imports or extends `@cae`, read: the plugin registers its analysis type, deck fragments and result readers through the **core analysis extension port** proposed in [`../03-thermal-analysis/TECHNICAL_SPEC.md`](../03-thermal-analysis/TECHNICAL_SPEC.md) §2; fallback: the discipline lives inside the 05 FEA package. Decision pending in [`../README.md`](../README.md) §5.


```
src/ui (creep step panel, history chart)       server/ (05 transports: fea_solve writes *VISCO decks, reads PEEQ histories)
        │ dispatch                                     │ bundled ccx
        ▼                                              ▼
src/app  installDefaultPlugins() + physics creep plugin
        ▼
packages/domain-physics/src (@phys)  ── CadPlugin "physics-creep", toolset "analysis"
   creep/commands/  set_creep_step, delete_creep_step, creep_closed_form, creep_report,
                    creep_rupture_life, creep_damage_summary, check_creep
   creep/closedForm.ts      pure formulas (§5.2), mirrors generate_creep_reference.py
   creep/deck.ts            INP fragment writer plugged into @cae/decks/inpWriter (step + material blocks)
   creep/history.ts         PEEQ / S / U history extraction from FRD/DAT artifacts (pure)
   creep/rupture.ts         Larson-Miller, time-fraction damage (pure)
   core model/materialLaws/nortonUnits.ts  A conversion (TR-CRP-12)
        ▼ (public APIs only, L10)
@cae (05 plugin)          AnalysisCase, deck writer hooks, artifact port, margins provider registry
packages/core/src/model   analysis.ts (05) + AnalysisType members 'creep' | 'viscoelastic'; CreepStepSpec (data type)
                          materialModel.ts (PHY-02, read only), propertyModel.ts (PHY-01, read only)
```

**Laws respected:** L1 every change is a command, solving stays a 05 transport; L2 `@phys` imports core public API
and `@cae` only, no fs/process; L3 pure commands; L4 the creep step is part of the `analysis` slice, histories live
in the 05 artifact store with a bounded summary in the document; L5 zod schemas, toolset `analysis`; L6 the server only
spawns ccx; L8 `set_creep_step` records a `FeatureStep`, results go stale on any input change (05 TR-FEA-06 hash gains
the creep step and the law); L9 no kernel use beyond 05 targeting; L10 plugin, core gets data types only.

**Plugin-to-plugin dependency.** `@phys` depends on `@cae` (05). This needs `.dependency-cruiser.cjs` to allow
`packages/domain-physics → packages/domain-cae` (one-way) — README §5.1 decision; if refused, the creep step and
deck hook move into `@cae` as an extension point and `@phys` only registers commands.

### 2.1 Technical requirements

| Id | Pri | Requirement |
| -- | --- | ----------- |
| TR-CRP-01 | MUST | `AnalysisType` (05, `model/analysis.ts`) gains **`creep`** (MVP) and **`viscoelastic`** (V2). `AnalysisCase` gains optional `creep?: CreepStepSpec`. Optional fields: no document version bump; rides the aerospace v3 envelope (README §6.2). |
| TR-CRP-02 | MUST | Plugin `physics-creep` (`CadPlugin { name, toolset: 'analysis', commands, document }`); `document.validate` checks `creep` blocks (finite numbers, units parse, duration > 0, cetol > 0, m > −1 is checked on the law by PHY-02). |
| TR-CRP-10 | MUST | `CreepLawView` (§3) is built per analysed part from the PHY-02 model on the part's 08 record; missing → `CRP_LAW_MISSING`; unresolved private library → `MAT_LIBRARY_UNRESOLVED` (08). |
| TR-CRP-11 | MUST | Range guard: every quick check and life query validates σ, T (and LMP) against the law's `validRange`; FE results are scanned (max von Mises over the hold, element temperatures) by `check_creep`. Outside → `CRP_LAW_OUT_OF_RANGE`. Never extrapolate. |
| TR-CRP-12 | MUST | `core/model/materialLaws/nortonUnits.ts` converts A: stress factor `A_new = A_old · c_s^(−n)`; time factor `A_new = A_old · c_t^(m+1)` where `t_old = c_t · t_new`. Round-trip 1e-12 rel (VC-CRP-16). |
| TR-CRP-20 | MUST | `closedForm.norton(A, n, m, σ, t) = A σⁿ t^(m+1)/(m+1)`; strain-hardening and time-hardening coincide at constant stress (§5.2). |
| TR-CRP-21 | MUST | Relaxation closed form `σ(t) = [σ0^(1−n) + (n−1) E′ A t]^(1/(1−n))`, `E′ = E k_m/(k_m + k_b)`; n = 1 branch `σ0 exp(−E′ A t)`. |
| TR-CRP-22 | MUST | Stationary creep closed forms of §5.2 (tube, beam), with the n = 1 limits unit-tested against Lamé / elastic beam (1e-12). |
| TR-CRP-30 | SHOULD | `rupture.ts`: LMP and iso-LMP extrapolation, master-curve inversion `t_r = 10^(LMP(σ)/T − C)` where `LMP(σ)` inverts the PHY-01 fit `log10 σ = f(LMP)` by bisection on its valid LMP range (tolerance 1e-10 relative on LMP). |
| TR-CRP-31 | SHOULD | Damage summary: D = Σ tᵢ/t_r,i over duty blocks; each block's t_r from TR-CRP-30 at the block's stress (end-of-hold max von Mises per region, or given) and temperature. |
| TR-CRP-40 | MUST | Viscoelastic closed forms (Maxwell, Kelvin–Voigt, SLS, Prony E(t), SLS J(t)) delegate the material-point integration to PHY-02 `material_point_response` when a strain history is given; the closed forms are only for the constant-strain / constant-stress cases (VC-CRP-30…32). |
| TR-CRP-41 | MUST | WLF from the PHY-02 `wlf` model: refuse ΔT < 0 or outside `validRange`; `C2 + ΔT ≤ 0` is a singularity → `CRP_WLF_OUT_OF_RANGE`. |
| TR-CRP-50 | MUST | Deck hook `creep/deck.ts` writes the material and step blocks of §5.3 into the 05 INP writer; byte-deterministic. |
| TR-CRP-51 | MUST | History reader: FRD blocks labelled **`PE`** (CalculiX writes CEEQ as PEEQ, label PE, in the FRD; PEEQ in the DAT) and `STRESS`, `DISP` per output time (from the `100CL` header); `*TIME POINTS … GENERATE` drives output times. |
| TR-CRP-52 | MUST | Summaries stored in the document are bounded: ≤ 200 history points per probe (deterministic log-spaced selection including the last point), ≤ 32 probes per case; full fields stay in the 05 artifact store. |
| TR-CRP-60 | MUST | Agent-first contract (AF-10/11/31–35): all results unit-suffixed, `provenance` with formula, inputs and law source; `unverified` = OR of law / curve / shift flags; `reviewRequired` always true on reports and life results; named defaults carry `source` + `defaulted`. |
| TR-CRP-61 | SHOULD | Creep-life and residual-preload rows register as a **margin provider** in 05 `compute_margins` (criterion `creep_life`, `creep_damage`, `residual_preload`) so `dispose_margin` and `check_analysis` handle them without new gate code. |

## 3. Data model

```ts
// packages/core/src/model/analysis.ts (05) — members added by this pack
export type AnalysisType = 'static' | 'modal' | 'buckling' /* 05 */ | 'creep' /* PHY-11 MVP */ | 'viscoelastic' /* PHY-11 V2 */;

export interface CreepStepSpec {
  /** Preload: a *STATIC step (creep off) applies loads and held displacements before the hold. */
  readonly preloadStep: boolean;
  readonly preloadPeriodS: number;            // default 1e-6 × duration; adds to CalculiX total time (§5.3)
  readonly durationS: number;                  // hold length, stored in s (input any time unit, TR-CRP-12 grammar)
  readonly initialIncrementS: number;
  readonly minIncrementS?: number; readonly maxIncrementS?: number;
  readonly maxIncrements: number;              // *STEP, INC=
  readonly cetol: number;                      // *VISCO, CETOL= (strain, > 0); required by CalculiX
  readonly nlgeom: boolean;
  readonly temperature: { readonly kind: 'uniform'; readonly valueK: number }
                      | { readonly kind: 'field'; readonly thermalAnalysisId: string; readonly timeS?: number };  // V1, PHY-03
  readonly holdBlocks?: readonly { readonly name: string; readonly durationS: number; readonly loadFactor: number }[]; // V1 *AMPLITUDE
  readonly outputTimes: { readonly kind: 'log'; readonly count: number } | { readonly kind: 'linear'; readonly everyS: number };
}

// @phys/creep/lawView.ts — read-only view built from the PHY-02 MaterialModel (never stored)
export interface CreepLawView {
  readonly materialRecordId: string;
  readonly form: 'norton';                      // MVP; 'garofalo' | 'user' via MFront in V2
  readonly table: readonly { readonly temperatureK: number; readonly A: number; readonly n: number; readonly m: number }[];
  readonly aUnit: string;                       // e.g. "MPa^-5 s^-1", converted to the analysis system (TR-CRP-12)
  readonly validRange: { readonly stressMPa: readonly [number, number]; readonly temperatureK: readonly [number, number] };
  readonly yieldForCreep: 'zero' | { readonly fromPlasticModel: string };   // CalculiX overstress model (§5.3)
  readonly provenance: { readonly sourceId: string; readonly basis: string; readonly locator?: string };
  readonly unverified: boolean; readonly unverifiedReasons: readonly string[];
  readonly licence: string;                     // 08 LicenceFlag; private → coefficients redacted in data for remote clients
}

// 05 ResultsSummary gains (bounded, TR-CRP-52):
export interface CreepResultsSummary {
  readonly holdComplete: boolean; readonly finalTimeS: number; readonly increments: number; readonly lastIncrementS: number;
  readonly maxCeeq: { readonly value: number; readonly at: Vec3; readonly entityId: EntityId };
  readonly maxVonMisesEndMPa: { readonly value: number; readonly at: Vec3; readonly entityId: EntityId };
  readonly maxVonMisesOverHoldMPa: number;     // for the range guard
  readonly probeHistories: Record<string, {
    readonly quantity: string; readonly unit: string;
    readonly tS: readonly number[]; readonly values: readonly number[];
  }>;
}

// 05 probe extension
export interface ResultProbe { name: string; point: Vec3; quantity: ProbeQuantity; history?: boolean;
  axis?: { point: Vec3; direction: Vec3 } }   // required for s_hoop / s_radial
export type ProbeQuantity = /* 05 */ 'u_x' | 'u_y' | 'u_z' | 'u_mag' | 's_xx' | 's_yy' | 's_zz' | 'von_mises'
  | /* PHY-11 */ 'ceeq' | 's_hoop' | 's_radial' | 'reaction_force';

// Rupture master curve: PHY-01 PropertyModel of form 'larson_miller' (requested addition, §11 Q2)
export interface LarsonMillerCurve {
  readonly C: { readonly value: number; readonly source: string };
  readonly log10StressMPa: { readonly form: 'polynomial'; readonly coeffs: readonly number[] };   // in LMP (K·log h)
  readonly validLmp: readonly [number, number]; readonly validStressMPa: readonly [number, number];
  readonly provenance: { readonly sourceId: string; readonly basis: string };
}
```

Ids: creep step lives inside the case (no own id); creep-life margin rows `crp-r<k>` (05 row namespace).

## 4. Commands

Plugin `physics-creep`, toolset `analysis`. All pure (`(doc, params, ctx) → CommandResult`), zod params with
`.describe()` on every field (AF-02/04). Queries carry `annotations: { readOnly: true }` and return `data`.

| Name | Kind | Params sketch | Tags |
| ---- | ---- | ------------- | ---- |
| `set_creep_step` | mutating | `{ analysisId, duration: {value, unit}, initialIncrement?: {value, unit}, minIncrement?, maxIncrement?, maxIncrements?=1000, cetol: number (strain), preloadStep?=true, nlgeom?=false, temperature: {value, unit} \| { thermalAnalysisId, time? }, holdBlocks?, outputTimes?={kind:'log',count:50} }` | @affects analysis.cases[id].creep · @invariant case type is `creep`; every analysed part has a CreepLawView; durations stored in s · @failure case missing / wrong type → `CRP_CASE_TYPE`; no law → `CRP_LAW_MISSING`; duration ≤ 0 → `CRP_DURATION_INVALID`; cetol ≤ 0 → `CRP_CETOL_INVALID`; temperature outside every part's law range → `CRP_LAW_OUT_OF_RANGE` |
| `delete_creep_step` | mutating | `{ analysisId }` | @affects case.creep · @failure none set → no-op with reason |
| (05) `create_analysis` | mutating (extended) | `analysisType` accepts `creep` | @invariant `creep` needs `solver: 'calculix'` (Nastran SOL 400 creep is out of scope) → `CRP_SOLVER_UNSUPPORTED` |
| (05) `add_result_probe` | mutating (extended) | + `history?: boolean`, `axis?`, quantities `ceeq`, `s_hoop`, `s_radial`, `reaction_force` | @failure `s_hoop` without axis → `CRP_PROBE_AXIS_MISSING` |
| `creep_closed_form` | query | `{ check: 'norton_constant_stress' \| 'norton_relaxation' \| 'bolt_relaxation' \| 'thick_cylinder_stationary' \| 'beam_stationary' \| 'maxwell' \| 'kelvin_voigt' \| 'sls' \| 'prony_relaxation' \| 'wlf_shift' \| 'convert_norton_a', inputs: object (unit-suffixed keys or {value, unit}), material?: recordId }` → `data { check, value(s) with units, formula, inputs, provenance, unverified, warnings[] }` | @invariant pure, identical to `generate_creep_reference.py` within 1e-12 · @failure missing input → `CRP_INPUT_MISSING` (names the key); `material` given and value outside its range → `CRP_LAW_OUT_OF_RANGE` |
| `creep_report` | query | `{ analysisId, probes?: string[], maxPoints?=200 }` → `data` §5.5 | @invariant refuses stale (05 `FEA_RESULTS_STALE`) and missing results; `reviewRequired: true` · @failure `CRP_HOLD_INCOMPLETE` is reported in data (not a refusal) |
| `creep_rupture_life` | query | `{ material, stress: {value, unit}, temperature: {value, unit}, C?: {value, source}, requiredLife?: {value, unit} }` → `data { lmpK, ruptureLifeH, requiredLifeH?, status, C: {value, source, defaulted:false}, provenance, unverified, reviewRequired }` | @invariant no silent C (AF-31); refuses outside `validLmp` / `validStressMPa` · @failure no curve and no C → `CRP_LM_MODEL_MISSING`; out of range → `CRP_LAW_OUT_OF_RANGE` |
| `creep_damage_summary` | query | `{ analysisId?, material, blocks: [{ name, duration: {value, unit}, stress?: {value, unit} \| { region: 'max_end_of_hold' }, temperature: {value, unit} }], damageLimit?: number, requiredLife?: {value, unit} }` → `data { rows[], damage, damageLimit: {value, source, defaulted}, status, reviewRequired }` | @invariant damage limit named (default `{ value: 1.0, source: "time-fraction rule: rupture at D = 1", defaulted: true }`) · @failure any block out of range → `CRP_LAW_OUT_OF_RANGE`; D ≥ limit → row `fail`, code `CRP_DAMAGE_EXCEEDED` |
| `check_creep` | query | `{ analysisId }` → `data { status, items: [{ code, severity, ids[], path?, message, remediation }], reviewRequired: true }` | read-only readiness and result check (AF-20); codes §7.1; runs 05 `check_analysis` items first |
| (05) `compute_margins` | query (provider) | criterion `creep_life` \| `creep_damage` \| `residual_preload` with `requiredLife` / `requiredResidualPreload` explicit | rows `crp-r<k>`; FAIL / MARGINAL → `pending_human` |
| (05) `dispose_margin` | mutating, **human gate** | unchanged | accepts `crp-r<k>` rows; agent → `FEA_HUMAN_GATE` |
| ✱ (05) `fea_solve` | transport | unchanged | writes the creep deck via TR-CRP-50, reads histories via TR-CRP-51, dispatches `record_fea_results` with `CreepResultsSummary` |

Tag example (as it will appear in source):

```ts
/**
 * @affects analysis.cases[analysisId].creep
 * @invariant case.type === 'creep'; every analysed part resolves a PHY-02 creep law; durations stored in seconds
 * @failure unknown case / wrong type / no law / duration ≤ 0 / cetol ≤ 0 → no-op with code + remediation
 */
export const setCreepStep = defineCommand({ name: 'set_creep_step', description: '…', params: z.object({ … }), run });
```

## 5. Kernel / algorithms

No geometry-kernel use beyond 05 targeting. Formulas below are mirrored by `validation/generate_creep_reference.py`.

### 5.1 Law (PHY-02, consumed)

CalculiX Norton: `ε̇ = A σⁿ tᵐ`, ε = equivalent creep strain, σ = true von Mises stress, t = **total time** [R1].
Data lines `A, n, m, T`; CalculiX interpolates creep data at the `*ELASTIC` temperature points when they differ [R1].
code_aster's `LEMAITRE` with `UN_SUR_M = 0` is the same Norton form with `ε̇ = (σ/K)^N` [R12] — used only for
cross-solver checks (VC-CRP-47).

### 5.2 Closed forms (`closedForm.ts`)

| Check | Formula | Notes |
| ----- | ------- | ----- |
| Norton, constant σ | ε = A σⁿ t^(m+1)/(m+1) | m > −1; m = 0 → A σⁿ t |
| Relaxation, fixed strain | σ̇ = −E′Aσⁿ → σ = [σ0^(1−n) + (n−1)E′At]^(1/(1−n)); t_f = σ0^(1−n)(f^(1−n) − 1)/((n−1)E′A) | E′ = E (bar), E k_m/(k_m + k_b) (bolt + members) |
| Thick tube, stationary, plane strain | σr = −p[(b/r)^(2/n) − 1]/[(b/a)^(2/n) − 1]; σθ = p[1 + (2/n − 1)(b/r)^(2/n)]/[(b/a)^(2/n) − 1]; σz = (σr + σθ)/2; σeq = (√3/n) p (b/r)^(2/n)/[(b/a)^(2/n) − 1] | from equilibrium + incompressible flow + compatibility; n = 1 → Lamé |
| Beam, stationary bending | σ(y) = M y^(1/n)/Iₙ, Iₙ = 2b(h/2)^(2+1/n)/(2+1/n); σmax = (2n+1)/(3n)·6M/(bh²) | tension = compression law; n = 1 → elastic |
| Maxwell / Prony relaxation | E(t) = E∞ + Σ Eᵢ e^(−t/τᵢ) | |
| SLS creep compliance | J(t) = 1/E∞ − E1/(E0E∞)·e^(−t/τc), τc = τE0/E∞, E0 = E∞ + E1 | interconversion ∫E(t−s)dJ(s) + E(t)J(0) = 1 |
| Kelvin–Voigt | J(t) = (1 − e^(−t/τ))/E | |
| WLF | log10 aT = −C1(T − Tr)/(C2 + T − Tr); E(t, T) = E_ref(t/aT) | Tr ≤ T ≤ validRange max |
| Larson–Miller | LMP = T(C + log10 t_r) (T in K, t_r in h); iso-LMP t_r2 = 10^(LMP/T2 − C) | C from the curve or explicit |
| Damage sum | D = Σ tᵢ/t_r,i | limit named |

### 5.3 CalculiX deck (TR-CRP-50)

Syntax from the manual [R1] and the `beamcr*` decks [R2]:

```
*MATERIAL, NAME=<m>
*ELASTIC
 E, nu[, T]                                  (isotropic → large-strain viscoplastic theory [R1])
*PLASTIC                                     (only if CreepLawView.yieldForCreep = fromPlasticModel)
 sigma_y, eps_p[, T] …
*CREEP                                       (LAW=NORTON default)
 A, n, m, T                                  (one line per temperature point; A in the analysis unit system)
*INITIAL CONDITIONS, TYPE=TEMPERATURE
 NALL, <T0>
*TIME POINTS, NAME=TP_HOLD, GENERATE         (or an explicit log-spaced list, TR-CRP-52)
 0., <duration>, <every>
** step 1: preload (creep is switched off in *STATIC [R1])
*STEP
*STATIC
 <preloadPeriod>, <preloadPeriod>
*BOUNDARY  (held displacements: 05 'displacement' constraints)
*CLOAD / *DLOAD (loads)
*TEMPERATURE
 NALL, <T>
*END STEP
** step 2: hold (loads in *VISCO are step loads [R1])
*STEP, INC=<maxIncrements>[, NLGEOM]
*VISCO, CETOL=<cetol>
 <initialIncrement>, <duration>[, <minIncrement>, <maxIncrement>]
*NODE FILE, TIME POINTS=TP_HOLD
 U
*EL FILE, TIME POINTS=TP_HOLD
 S, CEEQ                                     (FRD label PE = PEEQ [R1])
*NODE PRINT / *EL PRINT for probes, TIME POINTS=TP_HOLD   (DAT: PEEQ)
*END STEP
```

Rules: (1) with no plasticity model, CalculiX assumes a zero yield surface without hardening [R1] — the default for creep
below yield; (2) if a PHY-02 plastic model is also attached, the overstress behaviour [R1] is reported by
`check_creep` (`CRP_OVERSTRESS_MODEL`, warning); (3) a `*VISCO` step without any creep material is refused before
writing (`CRP_NO_VISCOUS_MATERIAL`; the manual: a `*VISCO` step only makes sense with a viscous material [R1]);
(4) the preload period counts in CalculiX total time, so for m ≠ 0 the deck uses a preload period of 1e-6 × duration
and `creep_report` states the time origin; (5) orthotropic elasticity + `*CREEP` switches CalculiX to the
infinitesimal-strain model and forbids `LAW=USER` with `*PLASTIC` [R1] — MVP accepts isotropic elasticity only
(`CRP_ORTHOTROPIC_V2`).

### 5.4 Viscoelastic FE (V2)

CalculiX has no Prony keyword [R1]. V2 writes `*MATERIAL, NAME=ABAQUS<m>` or a native user-material name and
`*USER MATERIAL, CONSTANTS=…` calling a shared library generated by MFront from `GeneralizedMaxwell.mfront` [R10],
bundled per platform next to ccx (licence: TFEL GPL-3.0 / CeCILL-A, open question §11 Q4). Step: `*STATIC` with the
time period = hold duration (no creep law, so `*VISCO` is not needed — to confirm on the MFront example, §11 Q5).

### 5.5 `creep_report` data shape

```json
{
  "analysisId": "an-9.1", "state": "solved", "unitSystem": "N-mm-t-s",
  "hold": { "durationS": 1000, "finalTimeS": 1000, "complete": true, "increments": 37, "cetol": 1.0, "temperatureK": 293 },
  "law": { "materialRecordId": "norton_cube", "form": "norton", "A": { "value": 1e-10, "unit": "MPa^-5 s^-1" }, "n": 5, "m": 0,
           "validRange": { "stressMPa": [1, 400], "temperatureK": [293, 293] }, "basis": "company", "source": "…" },
  "maxCeeq": { "value": 0.32, "atMm": [0.5, 0.5, 0.5], "entityId": "box-2.1" },
  "maxVonMisesEndMPa": { "value": 20.0, "atMm": [0.5, 0.5, 1.0] },
  "probes": { "centre": { "quantity": "ceeq", "unit": "-", "history": [{ "tS": 0.1, "value": 3.2e-5 }, { "tS": 1000, "value": 0.32 }] } },
  "quickCheck": { "check": "norton_constant_stress", "value": 0.32, "ratioFeToClosedForm": 1.0 },
  "unverified": false, "unverifiedReasons": [],
  "reviewRequired": true, "reviewReason": "creep deformation and relaxation feed structural and maintenance decisions",
  "summary": "Held 1000 s at 293 K; max creep strain 0.32 (centre); quick check ratio 1.00. Computed by llull, not approved — needs a qualified engineer."
}
```

### 5.6 Numerical tolerances

| Item | Value |
| ---- | ----- |
| Closed forms vs generator | 1e-12 relative |
| A unit conversion round trip | 1e-12 relative |
| LMP inversion (bisection) | 1e-10 relative on LMP |
| FE vs closed form | 1 % (uniaxial, relaxation), 3 % (stationary tube, beam; ends excluded) — llull acceptance |
| Reference decks | 1e-4 relative on FRD values |

## 6. Interop & persistence

| Format | Direction | Implementation |
| ------ | --------- | -------------- |
| CalculiX INP (`*CREEP`, `*VISCO`, `*TIME POINTS`) | out | `@phys/creep/deck.ts` via the 05 writer hook |
| CalculiX FRD / DAT (PE, PEEQ, S, U per time point) | in | 05 readers + `@phys/creep/history.ts` |
| Nastran BDF creep (MATS1 / CREEP cards, SOL 400) | — | out of scope (not verified) |
| MFront shared library (V2) | runtime | bundled next to ccx, loaded by CalculiX |
| Document | persist | `analysis.cases[*].creep` + bounded `CreepResultsSummary`; private-library coefficients never serialized (08 TR-MAT-31) |

## 7. CLI / MCP / UI surfaces

- **CLI**: registry commands as `llull <command> …`; solving is `llull fea_solve` (05). `llull guide` gains a physics
  creep section: units of A (`MPa^-n s^-(m+1)`), what m means, why `*STATIC` has no creep, minimal creep plan, the
  closing `check_creep` (AF-03).
- **MCP**: toolset `analysis`; prompt `creep_quick_check` (quick check → set-up → solve → report → check).
- **UI** (review only): creep step panel, history chart, CEEQ contour, law card, 05 disposition dialog.
- **render_view**: 05's `analysisId` + `field` gain `ceeq`.

### 7.1 Stable error and check codes (AF-11)

| Code | Severity | When | Ids / path | Remediation |
| ---- | -------- | ---- | ---------- | ----------- |
| `CRP_CASE_TYPE` | error | creep command on a case that is not `creep` | analysis id | `create_analysis analysisType=creep` |
| `CRP_SOLVER_UNSUPPORTED` | error | `creep` with a solver other than CalculiX | analysis id | use `solver: calculix` |
| `CRP_LAW_MISSING` | error | an analysed part's material has no PHY-02 creep model | entity id, record id | `add_material_model` with a Norton law (PHY-02) |
| `CRP_LAW_OUT_OF_RANGE` | error (query) / fail (check) | σ, T or LMP outside the law / curve range | element ids or param path, extreme value, range | change load / temperature, or supply a law valid there |
| `CRP_LAW_UNVERIFIED` | warning (not suppressible) | law, curve or shift with basis typical / supplier_unstated / unspecified | record id | replace with a sourced, verified law |
| `CRP_DURATION_INVALID` | error | duration ≤ 0 or not a time unit | param path | give `{value > 0, unit: s\|min\|h\|d\|yr}` |
| `CRP_CETOL_INVALID` | error | cetol ≤ 0 | param path | e.g. allowed stress change per increment / E |
| `CRP_NO_VISCOUS_MATERIAL` | error | creep case with no creep law on any part | analysis id | attach a law or use `static` |
| `CRP_ORTHOTROPIC_V2` | error | orthotropic elasticity with creep (MVP) | record id | isotropic elastic model, or wait for V2 |
| `CRP_OVERSTRESS_MODEL` | warning | plastic model with yield > 0 together with creep | record id | creep only above yield in CalculiX; use zero yield for creep below yield |
| `CRP_TEMPERATURE_TABLE_COARSE` | warning | A changes > 10× between neighbouring temperature points | record id, temperatures | add temperature points |
| `CRP_HOLD_INCOMPLETE` | fail | solve ended before `durationS` | analysis id, final time | smaller initial increment, larger `maxIncrements`, check the log |
| `CRP_PROBE_AXIS_MISSING` | error | `s_hoop` / `s_radial` probe without axis | probe name | add `axis` |
| `CRP_INPUT_MISSING` | error | quick check without a required input | input key | supply it with its unit |
| `CRP_LM_MODEL_MISSING` | error | life query without a master curve and without C | material | add a PHY-01 Larson–Miller curve or pass `C` with a source |
| `CRP_DAMAGE_EXCEEDED` | fail | D ≥ damage limit | row id | redesign or reduce duty; qualified reviewer only |
| `CRP_LIFE_SHORT` | fail | rupture life < required life | row id | same |
| `CRP_WLF_OUT_OF_RANGE` | error | T < Tr, beyond range, or C2 + ΔT ≤ 0 | param path | use an Arrhenius / measured shift below Tr |
| `CRP_REQUIRED_LIFE_UNSET` | warning | life / damage computed without `requiredLife` | analysis id | ask the owner for the required life |
| (05) `FEA_RESULTS_STALE`, `FEA_HUMAN_GATE`, `FEA_TOOL_MISSING`; (08) `MAT_LIBRARY_UNRESOLVED` | — | reused | — | — |

### 7.2 Agent-first compliance

| AF | Where |
| -- | ----- |
| AF-01/02/03 | registry commands; descriptions state units of A and time; `llull guide` creep section |
| AF-04 | `{value, unit}` durations, stresses, temperatures; A unit string (FR-CRP-23, TR-CRP-12) |
| AF-05 | all set-up in one plan (`validation/plans/*`) |
| AF-10/12 | `creep_report` shape §5.5, bounded histories (TR-CRP-52) |
| AF-11 | §7.1 |
| AF-13 | deterministic deck, history selection, closed forms |
| AF-20 | `check_creep` |
| AF-21 | histories and maxima as numbers; quick-check ratio |
| AF-22 | `render_view field=ceeq` |
| AF-23 | validation CLI harness |
| AF-30 | range guard, coarse-table rule, overstress rule as data with sources |
| AF-31 | damage limit, C, WLF constants named (FR-CRP-14) |
| AF-32 | FR-CRP-16 |
| AF-33 | FR-CRP-15 |
| AF-34 | 05 `dispose_margin` on `crp-r*` rows |
| AF-35 | `provenance` with formula, inputs, law source |
| AF-40/41 | 05 transport progress / timeout; bundled ccx |
| AF-42 | `--dry-run` on `set_creep_step` |

## 8. Performance & robustness budgets

| Budget | Target |
| ------ | ------ |
| Quick check | ≤ 5 ms (pure) |
| Creep solve, 20k-node tet10, 100 increments | ≤ 5 min on the reference desktop — TBD: measure (production-gate scenario) |
| History summary in document | ≤ 200 points × 32 probes |
| Artifact | 05 cap (512 MB); output at time points only, never every increment by default |
| Robustness | every failure is a no-op with code; a hold that stops early is recorded with `holdComplete: false`, never extrapolated |

## 9. Test strategy

| Layer | Tests | VC |
| ----- | ----- | -- |
| Unit (`tests/unit/physics/creep/*`) | every command happy + failure + `is pure`; closed forms against `expected_results.json`; A conversion; LMP; damage; WLF; deck fragment golden text; history reader on the pinned `beamcr3.frd.ref` | 02, 10–16, 20, 21, 30–34 |
| Contract | `toToolSchemas()` snapshot (new commands, extended enums), plugin validate/restore | 01 |
| Golden | the four draft plans once commands exist; replay equality | 01 |
| Integration (`server/tests`, needs ccx) | native plans and pinned decks | 40–44, 47 |
| Agent-first | named defaults, review flag, unverified, range guard, human gate, codes, private-data fuzz | 60–66 |
| Quality (`quality:physics`, PHY-00) | VC-CRP-40…43 table | 40–43 |

Coverage 90/85/90/90 extends to `packages/domain-physics/src/**`.

## 10. Delivery plan

| M | Content | Depends on | Effort |
| - | ------- | ---------- | ------ |
| M1 | `closedForm.ts`, `units.ts`, `creep_closed_form`, unit tests VC-10…16, 30–34 | PHY-02 law types | 1 w |
| M2 | `AnalysisType` members, `CreepStepSpec`, `set_creep_step` / `delete_creep_step`, deck hook, history reader, `CreepResultsSummary`, `creep_report`, `check_creep`, probe extension | 05 M3, PHY-02 export | 2.5 w |
| M3 | Integration VC-40…44, plans to golden, CLI harness, guide section, MCP prompt | M2, PHY-00 | 1.5 w |
| M4 (V1) | temperature tables + coarse guard, PHY-03 field, hold blocks, NLGEOM | PHY-03 | 1.5 w |
| M5 (V1) | `creep_rupture_life`, `creep_damage_summary`, margin provider, PHY-01 Larson–Miller form | PHY-01, 05 margins | 1.5 w |
| V2 | MFront GeneralizedMaxwell / Garofalo libraries, `viscoelastic` type, orthotropic creep, creep–fatigue with PHY-07 | MFront build, licence decision | 3 w |

Total MVP ≈ 5 w; V1 ≈ 3 w.

## 11. Open questions / decisions needed

1. **Plugin dependency** `@phys → @cae` (README §5.1): allow in `.dependency-cruiser.cjs`, or host creep inside `@cae`?
2. **Larson–Miller master curve** as a PHY-01 `PropertyModel` form `larson_miller` — PHY-01 owner to accept.
3. **Time-hardening across steps**: CalculiX t is total time [R1]. Keep m ≠ 0 to single-hold cases, or switch to a
   strain-hardening user law (V2)?
4. **MFront licence** (GPL-3.0 / CeCILL-A with linking exception) for bundling generated libraries in the desktop installer.
5. **Viscoelastic step type**: confirm on an MFront CalculiX example whether `*STATIC` with a long period is enough for
   a rate-dependent user material.
6. **Benchmarks**: buy NAFEMS R0027 / Linkens vol. 2 to add external creep targets; confirm the COMSOL tube constants.
7. **Damage limit and life factors**: no default life factor is proposed; confirm the named default D = 1.0 is acceptable
   or require it explicitly.
8. **Stationary-creep closed forms**: a reviewer confirms them against a creep textbook (sources.md "Not verified").

## 12. References

- [R1] CalculiX User's Manual — https://github.com/Dhondtguido/CalculiX/tree/fd588701edd6a92fde06e99b1bdf01f3b0f80f2c (accessed 2026-10)
- [R2] CalculiX tests `beamcr*` — same commit (accessed 2026-10)
- [R3] NAFEMS R0027 / R0049 — https://nafems.org/publications/resource_center/r0027 (accessed 2026-10, search, catalogue)
- [R5] COMSOL model 12397 — https://www.comsol.com/model/combining-elastoplastic-and-creep-material-models-12397 (accessed 2026-10, search)
- [R6] NEML Larson–Miller docs — https://github.com/Argonne-National-Laboratory/neml/tree/65ab2a648a975e2e9de8e1371be270567f9683ac (accessed 2026-10)
- [R7] reliability 0.9.0 — https://pypi.org/project/reliability/0.9.0/ (accessed 2026-10)
- [R9] ASME BPVC III-5 — https://standards.nimonik.com/products/asme/bpvcptiiipt5/ (accessed 2026-10, search, catalogue)
- [R10] MFront / TFEL — https://github.com/thelfer/tfel/tree/ff0959eceb602a0ab0e2e455afd9193a2cd725db (accessed 2026-10)
- [R11] WLF — https://en.wikipedia.org/wiki/Williams%E2%80%93Landel%E2%80%93Ferry_equation (accessed 2026-10, search)
- [R12] code_aster tests — https://gitlab.com/codeaster/src/-/tree/94bf28a308de5a77587675a598aacdddb722f84e/astest (accessed 2026-10)
- [R13] NIMS MatNavi — https://mits.nims.go.jp/en/ (accessed 2026-10, search)
- Others ([R4], [R8], [R14]): [`FUNCTIONAL_SPEC.md`](FUNCTIONAL_SPEC.md) §11 and [`validation/sources.md`](validation/sources.md).
- L1 llull: `.claude/rules/architecture.md`, `.claude/context/command-layer.md`, `packages/core/src/model/types.ts`, `packages/core/src/commands/project/types.ts`, `packages/mcp/src/toolsets.ts`, `docs/aerospace/05-fea-cae-handoff/TECHNICAL_SPEC.md`.

## 13. As built (M1 + M2 + M3 partial, 2026-11-08)

Placement: the discipline lives in the 05 package, `packages/domain-cae/src/creep/` (plugin `cae`, toolset `analysis`), not in a `@phys` package (the
`plugins-and-kernels-depend-on-core-only` rule forbids `@phys → @cae`; §2 fallback). Types: `packages/core/src/model/creep.ts` (`CreepStepSpec`,
`CreepOutputTimes`, `CreepResultsSummary`, `CreepProbeHistory`); `AnalysisType` gains `'creep'`, `AnalysisCase.creep?`, `ResultsSummary.creep?`,
`ProbeQuantity` gains `'ceeq'`.

| Command | Kind | File |
| ------- | ---- | ---- |
| `creep_closed_form` | Q | `creep/closedFormCommand.ts` (checks `closedFormChecks.ts`, formulas `closedForm.ts`, inputs `inputs.ts`, A conversion `units.ts`) |
| `set_creep_step` / `delete_creep_step` | M | `creep/stepCommands.ts` (law readiness `readiness.ts` + `law.ts`) |
| `creep_report` / `check_creep` | Q | `creep/queries.ts` (items `check.ts`, hold sets + bounded selection `history.ts`, summary `summary.ts`) |

Hook points outside `creep/` (all minimal): `plugin.ts` (catalog), `decks/deckBuilder.ts` (procedure dispatch), `hash/inputHash.ts` (`creep` in the full hash,
not the mesh hash), `model/validate.ts` (type + quantity lists, `creepErrors`), `commands/analysis.ts` (type lists, `CRP_SOLVER_UNSUPPORTED`),
`commands/check.ts` (`checkCreepItems` in `check_analysis`, structural lists), `commands/probes.ts` + `results/probes.ts` (`ceeq`, hold sets as the time series),
`results/summary.ts` + `commands/record.ts` (`creepSummary`, text), `results/plotSetup.ts` (`fea_result_field` / `render` pick a hold set). `guard.ts` needs no change
(the step holds no entity id).

Deck (`creep/deck.ts`): after the materials (`*ELASTIC` + `*CREEP, LAW=NORTON` from the shared constitutive writer, `A` converted to MPa): `*INITIAL CONDITIONS,
TYPE=TEMPERATURE`, `*TIME POINTS, NAME=TP_HOLD` (explicit list, **step time**, ends exactly at the duration), step 1 = elastic `*STATIC` of `preloadPeriodS` (when
`preloadStep`), step 2 (or 1) = `*STEP[, NLGEOM], INC=` + `*VISCO, CETOL=` + `initial, duration[, min, max]`, loads and constraints restated with `OP=NEW` (all load
cases act), `*TEMPERATURE`, `*NODE FILE U` and `*EL FILE S, CEEQ` at the time points. Hold clock = frd total time − `preloadPeriodS` (rounded to 9 significant digits).

### 13.1 Decisions

| # | Decision | Rejected option | Why |
| - | -------- | --------------- | --- |
| D1 | §11 Q1: creep lives in `@cae`. | New `domain-physics` package importing `@cae` | The dependency law forbids it; contact (PHY-06) took the same route. |
| D2 | `AnalysisType` gains `creep` only. | Also `viscoelastic` (TR-CRP-01) | V2, nothing consumes it: an unbuilt member is dead code and `create_analysis` would have to refuse it. |
| D3 | `CreepStepSpec` is the §3 type minus `holdBlocks` and the `field` temperature (M4); `temperature` keeps its `{ kind: 'uniform' }` tag so M4 adds a member; times are s, `min` and `h` only (the 08 unit grammar has no `d` / `yr`). | Add `d` / `yr` to the grammar | Outside this scope and shared by every unit-bearing command. |
| D4 | Named defaults are stored resolved and listed in the summary: initial increment = duration / 1000, `maxIncrements` 1000, `preloadStep` true, `nlgeom` false, output log 50, preload period = 1e-6 × duration. `cetol` has no default. | A default `cetol` | A strain tolerance is a modelling choice (AF-31). |
| D5 | `CreepResultsSummary` records `outputSets` (stored result sets of the hold) instead of §3's `increments` / `lastIncrementS`, and `probesOmitted`. | Parse `.sta` for increments | The host reads `.sta` for nonlinear cases only (`server/src`, not in this lane); the frd sets are what the artifact holds. |
| D6 | Probe extension = quantity `ceeq` (frd `PE`); the history of every probe is `probe_history` / `creep_report` (hold seconds). `s_hoop` / `s_radial` already exist (`axisPoint` / `axisDirection`). | A `history?: boolean` flag, `axis` field, `reaction_force` quantity | `probe_history` already returns every probe over every stored set; `reaction_force` has no deck request or consumer yet. |
| D7 | The range guard checks the **temperature** against the law's `T` validity (`CRP_LAW_OUT_OF_RANGE`); the stress maximum is reported (`maxVonMisesOverHoldMPa`) and `creep_report.laws[].stressValidity` says no stress range is declared. | Reuse the PHY-02 `pressure` variable as a stress range | The validity variables of a PHY-02 model have no stress; abusing another variable would make a wrong claim. A stress range needs a PHY-02 variable first. |
| D8 | `creep_closed_form` takes `material` for the three Norton checks (A, n, m from the default constitutive set, converted to MPa / s); `temperature_K` is then checked against the law. | Pass A, n, m only | VC-CRP-63 needs the guard on a stored law. |
| D9 | The creep law must have `timeUnit: 's'` (was `CRP_LAW_TIME_UNIT`). | Convert in the deck | **Resolved:** `creepCards` now converts the time unit: `A_card = A / (inMpa^n * inSeconds^(1+m))` (ε̇ = A σⁿ tᵐ, t and ε̇ in the law's time unit, card time in s); the refusal and the code `CRP_LAW_TIME_UNIT` are removed. |
| D10 | WLF refuses `T − Tr < 0`; the `C2 + ΔT ≤ 0` branch of TR-CRP-41 cannot occur (C2 > 0 is validated, ΔT ≥ 0). | Keep an unreachable branch | Dead code. |
| D11 | `fea_result_field` / `render` of a creep case read the hold set at `time` (a stored hold time, else refused; default the last). | Leave the preload step selected | The preload step writes no output, so the load-case selection found nothing. |
| D13 | When only one of `minIncrement` / `maxIncrement` is set, the other is the CalculiX default (minimum 1e-5 × the period capped at the initial increment, maximum the period), not the initial increment / duration (review round 1). | Fill from `initial` / `duration` | The old fill forced a minimum equal to the initial increment, so the solver could not cut back. |
| D14 | A unit system other than N-mm-t-s is refused at `set_creep_step` / reported by `check_creep` (`CRP_UNIT_SYSTEM`), not only at the deck. Hold-time matching in `fea_result_field` is relative to the time (exact at 0). Integer ranges (`maxIncrements`, log `count`, `maxPoints`) are in the zod schema: out-of-range is `CMD_INVALID_PARAMS`; the tool-schema derivation emits no minimum / maximum, so the ranges are stated in the descriptions. | Coded `CRP_STEP_PARAM_INVALID` for those ranges | A coded refusal and a schema range cannot both fire; the schema one is validated before `run`. |
| D12 | `check_creep` composes `check_analysis` through `execute` (which already carries the creep set-up items), adds the hold result (`CRP_HOLD_INCOMPLETE`) and de-duplicates by code + ids. | Re-implement the 05 items | One source of items. |

New codes beyond §7.1: `CRP_STEP_PARAM_INVALID`, `CRP_STEP_MISSING`, `CRP_LAW_FORM_UNSUPPORTED`, `CRP_INCREMENT_UNBOUNDED` (warning),
`CRP_RESULTS_MISSING`, `CRP_NOTHING_TO_DELETE`, `CRP_INPUT_INVALID`.

### 13.2 CalculiX 2.21 behaviour measured (Windows build, 2026-11-08)

- `*TIME POINTS` times are **step time** and the definition must precede the first `*STEP`; frd times are total time (preload + hold).
- `CEEQ` in `*EL FILE` is written as frd block `PE` (`S, CEEQ` accepted; `*EL PRINT` only warns that CEEQ is converted to PEEQ).
- **`CETOL` does not bound the increment under a constant stress.** In the load-controlled unit cube the creep strain rate is constant, so the error estimate is
  zero and the increment grows ×1.5 per increment until the matrix becomes singular (spooles "matrix found to be singular", exit 127 / −1) once
  E · A · n · σ^(n−1) · Δt exceeds about 60 (Δt ≈ 3.5 s for the cube; ≈ 370 s for the tube). Same result for CETOL 1 and 1e-3. `maxIncrement` is the control:
  `check_creep` warns `CRP_INCREMENT_UNBOUNDED` when it is not set.
- The default minimum increment of `*VISCO` is 1e-5 × the period, so the first increment cannot be cut below it by default.
- `*VISCO` after a `*STATIC` preload step with `*DLOAD` / `*CLOAD, OP=NEW` restated: loads are step loads, no relaxation of the elastic state.

### 13.3 Validation status

Solver runs: CalculiX 2.21 (Windows build), Netgen 6.2.2604 through `llull-mesh` (native `llull-kernel` for the tube), 2026-11-08; `server/tests/feaCreep.test.ts`
(skipped without the tools; VC-CRP-42 also needs `llull-kernel`).

| VC | Status | Evidence |
| -- | ------ | -------- |
| VC-CRP-01 | pass (plans) | the four plans replay through `build_project` (`tests/unit/cae/creep/plans.test.ts`); the `cae#creep` slice seed passes `pluginSliceFuzz`; history replay keeps the hold (`step.test.ts`); `set_creep_step` / `delete_creep_step` / `creep_closed_form` / `creep_report` / `check_creep` are pure (tests). No separate golden snapshot: the replay test already asserts every step and the stored hold. |
| VC-CRP-10…16, 30…34 | pass | `creep_closed_form` reproduces every generated value of `expected_results.json` within its tolerance (`closedForm.test.ts`); n = 1 is Lamé to 1e-12; A conversion round trip 1e-12 |
| VC-CRP-40 | pass | unit cube, 20 MPa, 1000 s, A = 1e-10: probe `centre` creep strain **0.319997** vs 0.32 (−0.001 %, gate 1 %); `creep_report` quick-check ratio 1.00. Mesh 0.25 mm C3D10, `maxIncrement` 2 s (§13.2); about 100 s. |
| VC-CRP-41 | pass | bar relaxation, uz held 5e-4, E = 200 GPa, A = 1e-18: s_zz(3600 s) **93.9327** MPa vs 93.8687 (+0.07 %, gate 1 %); every history point within 1 % of `relaxedStress`; about 35 s |
| VC-CRP-42 | pass | quarter tube a = 160, b = 250 mm, p = 10 MPa, n = 5, **2000 s** (stationary; the pack's 1e5 s costs 50 × the increments for the same state): hoop stress at the bore **14.4677** vs 14.46657 (+0.008 %), at the outer face **20.4601** vs 20.46657 (−0.03 %) (gate 3 %); `maxIncrement` 100 s (CalculiX stops with a singular matrix above ~370 s, §13.2); 4.5 min. The 05 mesh-adequacy finding `FEA_MESH_INADEQUATE` (10 mm axial slice, plane strain) is the only item of `check_creep` after the solve. |
| VC-CRP-43 | **open** | the plan replays and `check_creep` accepts it, but CalculiX 2.21 does not converge the first `*VISCO` increment of the end-moment model: the increment is cut below the minimum ("increment size smaller than minimum", exit 201), also with a 0.01 s first increment, minimum 1e-7 and CETOL 1e-3 / 1e-5 (83 504 equations, 38 s to the failure). Re-tried after review round 1 with the deck minimum no longer forced (D13: only an explicit `minIncrement` / CalculiX default is written) and with first increment 0.01 s, `minIncrement` 1e-7 s, `maxIncrement` 100 s: same exit 201, so the written minimum is **not** the cause. The log shows a material-routine `pnewdt` request and diverging residuals at nodes near the loaded face; the cause is **not established** (a stress concentration of the nodal couple raised to the power 5 is a hypothesis, untested). `it.todo` in the server test. Next: a distributed end load, or n = 3 with a rescaled law, then re-derive the closed form with `creep_closed_form`. |
| VC-CRP-44, 47 | not built | the pinned `beamcr*` decks are GPL and not stored; the frd reader is pinned on a real run of our own deck instead (`tests/unit/cae/fixtures/ccx221_creep_excerpt.frd`: PE / STRESS / DISP at five time points, step 2, total time in the `100CL` header) |
| VC-CRP-60, 64 | not built (M5) | `creep_rupture_life`, `creep_damage_summary`, the margin provider and `dispose_margin` rows are M5 |
| VC-CRP-61 | partial | `creep_report` and `check_creep`: `reviewRequired: true`, `reviewReason`, summary "Computed by llull, not approved" (tests); the M5 queries are not built |
| VC-CRP-62 | pass | typical-basis law: `unverified: true` + reasons in `creep_closed_form` and `creep_report`; `CRP_LAW_UNVERIFIED` warning in `check_creep` / `check_analysis`, deck header `** UNVERIFIED` |
| VC-CRP-63 | partial | temperature outside the law validity: refused by `creep_closed_form` and `set_creep_step`, error in `check_creep` and the deck; the **stress** range is not expressible (D7) |
| VC-CRP-65 | partial | tested: `CRP_INPUT_MISSING`, `CRP_INPUT_INVALID`, `CRP_DURATION_INVALID`, `CRP_CETOL_INVALID`, `CRP_STEP_PARAM_INVALID`, `CRP_LAW_MISSING`, `CRP_NO_VISCOUS_MATERIAL`, `CRP_LAW_FORM_UNSUPPORTED`, `CRP_ORTHOTROPIC_V2`, `CRP_LAW_OUT_OF_RANGE`, `CRP_OVERSTRESS_MODEL`, `CRP_HOLD_INCOMPLETE`, `CRP_CASE_TYPE`, `CRP_SOLVER_UNSUPPORTED`, `CRP_WLF_OUT_OF_RANGE`; `m ≤ −1` is refused by PHY-02 on the law; the coarse temperature table is M4 |
| VC-CRP-66 | pass | `creep_report`, `creep_closed_form`, `fea_export` and `export_material_cards` tested (§13.4, §13.5). See §13.4: redacted law rows, no quick check, saved materials without the law, `available: false` after reload (`tests/unit/cae/creep/privateLibrary.test.ts`) |

Not done in this change (outside the lane or later milestones): `llull guide` creep section, the `compare.py` CLI harness and the MCP prompt (`packages/protocol`, `server`;
there is no MCP server, LC1), `--dry-run`, M4 (temperature tables, PHY-03 field, hold blocks, NLGEOM validation) and M5. The PHY-02 card writer converts `timeUnit` (D9).

### 13.4 As built (CRP-M3, 2026-11-19)

| Item | Built | File / test |
| ---- | ----- | ----------- |
| VC-CRP-66 redaction | `creep_report`: a law whose material record pins a library that is not a declared embedded one (fail-closed, the TR-MAT-31 stub rule) or is `licensed-no-redistribution` (TR-MAT-32) gives a row with `materialId`, `modelId`, parts, form, validity, basis, source, `library { libraryId, version, sha256, storage private \| undeclared, licence, title }`, `coefficients: "private: …"`, `redacted: true`, and no `A` / `n` / `m`; the quick check becomes `{ check, available: false, redacted: true, reason }` (its value and ratio are functions of the coefficients); `data.redacted: true` and the summary says "law coefficients withheld". A part material that is an unresolved private stub refuses with `MAT_LIBRARY_UNRESOLVED` and `data.available: false` (before the trust check); `check_creep` / the deck / `set_creep_step` name `MAT_LIBRARY_UNRESOLVED` instead of `CRP_LAW_MISSING`. | `creep/privateLaw.ts`, `creep/queries.ts`, `creep/readiness.ts`; `tests/unit/cae/creep/privateLibrary.test.ts` |
| Guide | `llull guide` section 22 "Creep and relaxation: Norton hold" (test splits on the title). | `packages/protocol/src/conventions.ts`; `tests/unit/conventions.test.ts` |
| CLI harness | `llull compare_expected ANSWER.json EXPECTED.json CASE [pointer=…] [unit=U] [--json]` replaces the README's `compare.py`: judges one value of a saved `--json` answer with the core judge (`judgeCase`, the case's tolerance and grade); pointer default = the case harness pointer, `-1` = last array item, a `{ value, unit }` object brings its unit; exit 0 pass / warn / skip, 1 fail / error (`VNV_RESULT_MISSING`), 2 usage. `pointerGet` of `run_benchmarks` now accepts negative indices. | `server/src/cli/compareExpected.ts`; `server/tests/compareExpected.test.ts` |

| Review fixes | `creep_closed_form material=X`: an unresolved stub refuses `MAT_LIBRARY_UNRESOLVED`; a private law **refuses** `CRP_LAW_PRIVATE` (chosen over a non-refused redacted answer: the check has no value without A, n, m) with `data { check, available: false, redacted: true, library }` and no inputs or values. An unpinned `licensed-no-redistribution` record is private too (`library.kind: 'record'`). `fea_export` refuses `calculix_inp` / `nastran_bdf` with `CRP_LAW_PRIVATE` when a part material has a private creep law (`@cae/index` `privateCreepLawMaterials`); the VTU and the in-memory deck of `fea_solve` are unchanged. `compare_expected`: malformed (`=x`) and unknown options exit 2; a missing value goes through `judgeCase(expected, null)` (TBD / grade C skip); pointers read own keys only and array tokens `0`, `[1-9]…`, `-[1-9]…` (`__proto__`, `constructor`, empty, `-0`, `01` reach nothing). | `creep/closedFormCommand.ts`, `creep/privateLaw.ts`, `server/src/fea/feaExport.ts`, `server/src/cli/{compareExpected,benchmarks}.ts`; `privateLibrary.test.ts`, `server/tests/{feaExport,compareExpected}.test.ts` |

Left: none for VC-CRP-66 (closed in §13.5).

Notes: today no command path puts a PHY-02 creep law on a library record (library files carry PHY-01 property models only; `add_material_model` refuses a library record with `MAT_RECORD_READONLY`), so the redacted row is a guard for a future library format and for loaded documents; the test builds the record by hand. The protocol's non-local redaction (`redactLicensedOutcome`) still applies on top.

Not done: VC-CRP-43 (CalculiX `*VISCO` increment cut, needs CalculiX), VC-CRP-44 / 47 (need a solve; §13 asks for no new deck, the creep deck writer is pinned by `deck.test.ts`), VC-CRP-60 / 64 (M5: `creep_rupture_life`, `dispose_margin` rows; neither is an analytic check), `harness` recipes in `expected_results.json` (the generator owns that file).

### 13.5 As built (CRP-M3b)

| Item | Built | File / test |
| ---- | ----- | ----------- |
| One private-law rule | `privateLibraryOf` / `privateLabel` / `PrivateLibrary` moved to core (`@core/model/privateLibrary`); `@cae/creep/*` import them from core, no re-export (one source of truth; scope is creep laws only, FR-CRP-20; report, quick check, closed form, `fea_export` unchanged). | `packages/core/src/model/privateLibrary.ts`, `packages/domain-cae/src/creep/privateLaw.ts` |
| `export_material_cards` | A set with a `creep` member whose material is private (unresolved pin, declared private library, or `licensed-no-redistribution`, pinned or not) **refuses** `CRP_LAW_PRIVATE` (same refuse-not-redact choice and code as `fea_export` / `creep_closed_form`): `data { code, path: 'set.creep' }`, summary names the library or record, no card text; both targets; the document is returned unchanged. A set without the creep member (a private material's elastic-only set is written), or a public material, is unaffected; an export-controlled document answers `MAT_EXPORT_CONTROLLED` before `CRP_LAW_PRIVATE`. Export-control gate runs first as before. | `packages/core/src/commands/materiallab/exportMaterialCards.ts`; `tests/unit/cae/creep/privateCards.test.ts` |
| VC-CRP-43 / 44 / 47 | Not done: `ccx` is absent in this environment; not faked. | n/a |
| M5 `creep_rupture_life` | Not built: it depends on the PHY-01 `larson_miller` PropertyModel form (§ open decisions: "PHY-01 owner to accept"), which does not exist in the repo, and on cited curve data (C, `validLmp`, `validStressMPa`) that is not offline here. No constants invented. | n/a |
