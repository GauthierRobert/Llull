# CMP: Composite structures design (technical specification)

Gap id **CMP** · Status: specification only · Written 2026-10-15. Laws referenced: `.claude/rules/architecture.md`
L1-L10; decisions KI5 (shape boundary) and KI6 (desktop + CLI). The functional view is in `FUNCTIONAL_SPEC.md`,
and the validation cases (VC-CMP-nn) are in `validation/README.md`.

## 1. Current state in llull

| Area | Today | Path | Gap for composites |
| ---- | ----- | ---- | ------------------ |
| Materials | `Material` = name, density, PBR colour/metalness/roughness, optional procedural `finish` (`carbon_twill`, `carbon_plain` are **visual only**) | `packages/core/src/model/types.ts` (`Material`, `MaterialFinish`), `commands/document/materials.ts` (`create_material`, `assign_material`) | No elastic constants, strengths, ply thickness or anisotropy |
| Solids and surfaces | Primitives, extrude/revolve/sweep/loft, `surface_from_curves` (thickened Coons patch, exact B-spline under OCC) | `commands/solids/*.ts` | No open "tool surface" entity. A tool face must be picked on a solid (acceptable; see §2) |
| Kernel | `GeometryKernel`: `evaluate`, `tessellate`, `topology` (faces with `surface` type and area, edges), `exportStep`; OCC implements exact B-rep | `packages/core/src/geometry/kernel.ts`, `packages/kernel-occt/src/*` | No face-level geometry query (surface parameters, point projection, normals, UV), no face splitting by curves, no thicken |
| Topology naming | `edgesNear` points re-resolved on replay | KI5, `commands/brep/edgeSelection.ts` | The same idea is needed for faces (`faceNear`) |
| 2D geometry helpers | `polygon.ts` (area, centroid, simple `offsetPolygon`, point-in-polygon), `triangulate.ts` | `packages/core/src/lib/` | No polygon boolean (union/difference/intersection) and no robust offset with corner handling |
| DXF | Reader in core (`lib/dxfRead.ts`, `import_dxf`); writer only inside the AEC plugin | `packages/core/src/commands/exchange/importDxf.ts`, `packages/domain-aec/src/building/exchange/dxfWriter.ts` | Writer is not reachable from another plugin (L10: plugins see core only). It must move to `@lib` |
| Drawings | Sheets, views, SVG export | `commands/drawings/*` (`create_sheet`, `create_drawing_view`, `export_sheet_svg`) | Basis for the ply book |
| Inspection | `mass_properties`, `measure_area`, `inspect_topology`, `check_model` | `commands/inspect/*`, `commands/brep/topology.ts` | `mass_properties` does not know laminates |
| Plugins | `CadPlugin` with commands, guards, `DocumentExtension` (`validate`, `derivedEntityIds`, `restore`) | `packages/core/src/plugins/plugin.ts`, `packages/domain-aec/src/*/plugin.ts` | Template for a composites plugin |
| Python | Bundled CPython + CadQuery on desktop (KI6) | `server/python/llull_bridge.py` | Possible host for V2 AP242 writing (OCP has no composite AP242 writer; entities must be emitted by llull) |

Grep result (2026-10-15): no `ply`, `laminate`, `drape`, `rosette` or `fiber` concept exists in
`packages/*/src` apart from the visual carbon finish.

## 2. Target architecture

```
packages/domain-aero/src/composites/          NEW plugin "composites" (toolset "composites")
  model.ts            CompositesModel validation (DocumentExtension); the types live in core model/composites.ts (§3)
  notation.ts         stacking-notation parser / printer (pure)
  clt.ts              Q, Qbar, ABD, inverse, constants, ply stresses (pure)
  failure.ts          max stress, Tsai-Hill, Tsai-Wu (pure; LaRC03 in V2)
  rules.ts            design-rule checks R1..R5 (+ configurable extras)
  zones.ts            zone blending -> ply list; ramp offsets
  drape.ts            pin-jointed-net solver over a SurfaceQuery port (pure, deterministic)
  flatten.ts          developable unrolling + net-based flattening
  derive.ts           regenerates derived entities (ply outlines, flats, ply solids)
  commands/*.ts       defineCommand files (one concern each, <= 500 lines)
  catalog.ts, plugin.ts
packages/core/src/lib/polygonBoolean.ts       NEW pure 2D boolean + robust offset (shared; also useful to AEC)
packages/core/src/lib/dxfWrite.ts             MOVED generic DXF R12/R2000 writer (from domain-aec), AEC re-imports it
packages/core/src/geometry/kernel.ts          EXTENDED optional face queries (see §5.5)
packages/kernel-occt/src/occtFaces.ts         NEW OCC implementation of the face queries
src/app/plugins.ts                            installs the composites plugin
src/ui/panels/composites/*                    ply tree, zone table, core-sample tooltip, shear map legend
```

How the laws are respected:

- **L1, L4, L5.** Every capability is a `defineCommand` registered in the plugin's `commands`. Panels only
  gather parameters and call `dispatch`. Tool schemas come from `toToolSchemas()`. The CLI reaches the same
  registry.
- **L2, L10.** The plugin imports only the core public API (`model`, `lib`, `geometry`, `plugins/plugin`,
  `commands/{schema,types,noop,derivation,registry}`). Core never imports it. The generic DXF writer moves
  to `@lib` so that both plugins can use it.
- **L3.** Commands return new documents. Query commands return the same document plus `data`.
- **L8.** `CompositesModel` is document data. Derived geometry is regenerated by `derive.ts` and marked by
  `derivedEntityIds`; derivation guards make it read-only. Ids are step-scoped, so replay re-mints identical
  ids.
- **L9.** Drape and flattening on non-planar faces need surface queries. They read `ctx.kernel` only, are
  annotated `requiresKernel: true`, and no-op under Manifold with a clear summary
  ("requires the OCC kernel").

**Package decision (open, §11 Q1).** A new `packages/domain-aero` workspace hosts the aerospace plugins:
composites now, and possibly 07 FTR and 08 MAT. The alternative is one package per gap. Either way, a new
alias `@aero/*` goes into `tsconfig.base.json` (C4).

**Kernel dependency.** OCC on desktop (KI6). MVP CLT, zones, rules and planar or developable flat patterns
on planar faces work without a kernel. Cylinders and cones need face parameters from the kernel.

## 3. Data model

All lengths are in document units (mm in tests), angles in degrees, stresses in MPa. Types are sketches. The
final versions follow C1: no `any`, unions over comments, `readonly`.

```ts
// packages/core/src/model/composites.ts — the type lives in core next to building.ts / civil.ts, because
// `CadDocument` (core) references it and core never imports a plugin (L2, L10). Validation, derivation and
// commands stay in the plugin (packages/domain-aero/src/composites/model.ts implements the DocumentExtension).
export type LaminaForm = 'ud_tape' | 'woven' | 'core_honeycomb' | 'core_foam';
export type AllowableBasis = 'mean' | 'b_basis' | 'a_basis' | 'unknown';

export interface LaminaMaterial {
  readonly name: string;                 // key in CompositesModel.materials
  readonly form: LaminaForm;
  readonly E1: number; readonly E2: number; readonly G12: number; readonly nu12: number;
  readonly G13?: number; readonly G23?: number;
  readonly Xt: number; readonly Xc: number; readonly Yt: number; readonly Yc: number; readonly S: number;
  readonly plyThickness: number;         // cured ply thickness
  readonly density: number;              // mass / unit^3 (same convention as core Material)
  readonly lockingAngle?: number;        // fabrics: max shear before locking (deg)
  readonly warningShear?: number;        // amber threshold (deg)
  readonly tsaiWuF12Star?: number;       // default -0.5
  readonly basis: AllowableBasis;
  readonly source: string;               // free text, e.g. "NCAMP NCP-RP-2009-028 Rev B"
  readonly coreMaterialId?: string;      // optional link to a core Material for colour/PBR
}

export type RosetteMethod = 'translational' | 'cylindrical' | 'radial' | 'edge';
export interface Rosette {
  readonly id: string; readonly name: string;
  readonly origin: Vec3; readonly axis0: Vec3; readonly normal: Vec3;
  readonly method: RosetteMethod; readonly axis?: Vec3;   // cylindrical
}

export interface FaceRef { readonly entityId: string; readonly faceNear: Vec3; readonly faceIndex?: number } // index cached, point authoritative

export type PlyBoundary =
  | { readonly kind: 'whole_face' }
  | { readonly kind: 'curves'; readonly curveIds: readonly string[] }          // 2D sketch / 3D curves projected on the face
  | { readonly kind: 'uv_polygon'; readonly uv: readonly Vec2[] }               // generated (zones)
  | { readonly kind: 'surface_region'; readonly maxPolarAngleDeg?: number };    // test helper (VC-CMP-12)

export interface DrapeSettings {
  readonly method: 'developable' | 'kinematic' | 'projection';
  readonly seedPoint?: Vec3; readonly seedDirection?: Vec3;   // default rosette origin / axis0 rotated by orientation
  readonly stepLength?: number;                               // default = auto (bbox / 200, clamped)
  readonly generators?: 'geodesic' | { readonly warpCurveId: string; readonly weftCurveId?: string };
  readonly allowOverLock?: boolean;
}

export interface Ply {
  readonly id: string; readonly name: string;
  readonly partId: string; readonly order: number;          // stacking order, 0 = tool side
  readonly sequence: string;                                 // ply-book sequence label, e.g. "S12"
  readonly materialName: string; readonly orientation: number; readonly rosetteId: string;
  readonly boundary: PlyBoundary; readonly drape?: DrapeSettings;
  readonly cuts?: readonly { readonly curveId: string; readonly kind: 'dart' | 'splice'; readonly overlap?: number }[];
  readonly zoneOrigin?: { readonly zoneIds: readonly string[]; readonly dropRank?: number }; // when generated
}

export interface Zone {
  readonly id: string; readonly partId: string; readonly name: string;
  readonly boundary: readonly Vec2[];        // in the part's 2D frame (planar) or face UV (curved)
  readonly notation: string; readonly angles: readonly number[];   // expanded, bottom -> top
  readonly priority: number;
}

export interface PlyDropRules {
  readonly rampRatio: number;               // default 20
  readonly minStagger: number; readonly staggerUnit: 'dropped_thickness' | 'length';
  readonly dropOrder: 'inner_first' | 'outer_first';
  readonly coverPlies: number;              // continuous plies on each surface
}

export interface RuleConfig {
  readonly symmetric: boolean; readonly balanced: boolean;
  readonly minFraction: number;             // 0.10
  readonly maxConsecutive: number;          // 4
  readonly outerPlusMinus45: boolean;
  readonly maxAngleChange?: number;         // V1 disorientation rule
  readonly disabled?: readonly { readonly rule: string; readonly justification: string }[];
}

export interface CompositePart {
  readonly id: string; readonly name: string;
  readonly toolFaces: readonly FaceRef[]; readonly laminateSide: 'positive_normal' | 'negative_normal';
  readonly rosetteId: string; readonly plyDropRules?: PlyDropRules; readonly rules?: RuleConfig;
}

export interface CompositesModel {               // CadDocument.composites (absent until first composites command)
  readonly materials: Record<string, LaminaMaterial>;
  readonly rosettes: Record<string, Rosette>;
  readonly parts: Record<string, CompositePart>;
  readonly zones: Record<string, Zone>;
  readonly plies: Record<string, Ply>;
  readonly plyOrder: readonly string[];          // global creation order (stable for replay)
}
```

```ts
// Agent-first records (AGENT_FIRST.md AF-31..34), same core model file
export interface NamedDefault { readonly value: number; readonly unit: string; readonly source: string; readonly defaulted: boolean }
export interface LayupWaiver {                    // CompositesModel.waivers (FR-CMP-71)
  readonly id: string; readonly partId: string; readonly code: string; readonly ids: readonly string[];
  readonly reason: string; readonly requestedBy: 'agent' | 'human';
  readonly approvalRef?: string;                  // 09 PLM approval id; set only after record_approval by a human caller
}
// LaminaMaterial is `unverified` when basis ∈ {'mean','unknown'} or `source` is empty / not a cited reference;
// every result computed from it reports unverified: true (computed on read, cannot be cleared).
```

**Document extension.** `CadDocument` gains an optional `composites?: CompositesModel`. This mirrors
`building?` and `civil?`, and the plugin declares it through `DocumentExtension`:

- `validate(raw)` checks every invariant: E, G, strengths and thickness > 0; ν12² < E1/E2; rosette axes
  non-parallel; unique names; ply → material/rosette/part references exist; zone polygons simple.
- `derivedEntityIds(doc)` returns the derived entity ids: ply outline polylines (3D), flat-pattern 2D
  polylines (placed on a "flats" layer at an offset), optional ply solids, drape net preview meshes.
- `restore(raw)` regenerates them on load.

Document versioning: adding an optional root key requires no migration. Files written before the gap simply
lack `composites`. The persistence guards (`commands/persistence/guards.ts`) gain the plugin validator
through the extension, as for `building`.

**Parameters (L8).** Numeric fields such as orientation, ramp ratio, step length, zone vertices and
thicknesses accept expressions resolved by the existing parameter evaluator (`commands/parametric`). The
notation string may contain `${name}` angle parameters, e.g. `[${a}/-${a}/0/90]s`.

## 4. Commands

All commands are `snake_case` and belong to toolset `composites`. Mutating commands append a feature step,
and query commands return `data` without changing the document. Each command file carries
`@affects @invariant @failure` tags. A failure returns the unchanged document with summary
`<name> rejected: …` (via `failer`).

| Command | Kind | Params (zod sketch) | @affects / @invariant / @failure | Phase |
| ------- | ---- | ------------------- | -------------------------------- | ----- |
| `create_lamina_material` | mutating | `{ name, form, E1, E2, G12, nu12, G13?, G23?, Xt, Xc, Yt, Yc, S, plyThickness, density, lockingAngle?, warningShear?, tsaiWuF12Star?, basis?, source }` | creates/replaces 1 material / all > 0, ν12² < E1/E2, −1 ≤ F12* ≤ 0 / invalid → no-op | MVP |
| `define_rosette` | mutating | `{ name, origin: vec3, axis0: vec3, normal: vec3, method, axis? }` | creates 1 rosette / axis0 not parallel to normal, axis0 re-orthogonalised / degenerate → no-op | MVP |
| `create_composite_part` | mutating | `{ name, toolSurface: { entityId, faceNear } \| { entityId, faceNear }[], rosette, laminateSide? }` | creates 1 part / face resolves on the current B-rep (OCC) or a planar face of a primitive (any kernel) / no face within tolerance → no-op | MVP |
| `define_zone` / `edit_zone` / `delete_zone` | mutating | `{ part, name, boundary: vec2[] \| curveIds, laminate: string, priority }` | creates/edits 1 zone / notation parses; boundary simple, inside the face / parse error names the token | MVP |
| `set_ply_drop_rules` | mutating | `PlyDropRules` + `part` | sets rules / ratio ≥ 1 / — | MVP |
| `set_laminate_rules` | mutating | `RuleConfig` + `part` | sets rules / disabling needs a justification / — | MVP |
| `generate_plies_from_zones` | mutating | `{ part, material, sequencePrefix?, replaceGenerated? }` | creates N plies (deterministic ids) / every zone stack blends into the master stack / non-blendable pair → no-op naming both zones | MVP |
| `add_ply` / `edit_ply` / `delete_ply` / `reorder_plies` | mutating | `{ part, name, material, orientation, sequence?, order?, boundary, drape? }` | 1 ply / material and rosette exist / missing ref → no-op | MVP |
| `split_ply` | mutating | `{ ply, curveId, kind: 'dart'\|'splice', overlap? }` | ply gains a cut, flats re-derived / curve crosses the ply boundary twice / → no-op | V1 |
| `add_core` | mutating | `{ part, boundary, material, thickness, chamferAngle }` | 1 core region / thickness > 0, 0 < chamfer ≤ 90 / — | V1 |
| `core_sample` | query | `{ part, point: vec3 } \| { part, polyline: vec3[], samples? }` | data `{ plies: [{ id, name, material, angleRosette, angleGlobal, z0, z1 }], thickness, core? }` / point projects onto a tool face / off-part → rejected | MVP |
| `check_laminate_rules` | query | `{ part, zones?: string[], thresholds? }` | data `{ status, findings: [{ code, severity, rule, zoneId?, point?, plies, value, limit, unit, remediation, waiverStatus? }], thresholds: Record<string, NamedDefault> }` (codes `CMP_RULE_*`, §7.1) | MVP |
| `analyze_laminate` | query | `{ part, point } \| { angles, material }` + `{ loads?: { Nx?, Ny?, Nxy? (N/mm), Mx?, My?, Mxy? (N·mm/mm) }, criteria?: ('max_stress'\|'tsai_hill'\|'tsai_wu')[] }` | data `{ unit: 'N-mm-MPa', Q, A, B, D, abdInverse, constantsMembrane, constantsFreeBending, plies: [{ stresses12Bottom, stresses12Top, ratios }], firstPlyFailure: { criterion: { R, ply, position } }, defaults: { tsaiWuF12Star: NamedDefault }, unverified, reviewRequired, reviewReason, provenance }` | MVP |
| `laminate_mass` | query | `{ part }` | data `{ mass, area, volume, cg, perMaterial }`; `mass_properties` delegates here when an entity is a composite part | MVP |
| `check_layup` | query | `{ part, purpose?: 'design'\|'release', loads?: LoadCase[], thresholds? }` | data `{ status: 'pass'\|'warn'\|'fail', findings: [{ code, severity, ids, value?, limit?, unit?, remediation, waiverStatus? }], defaults: Record<string, NamedDefault>, unverified, reviewRequired, reviewReason?, provenance }`; aggregates rules, ramps, blending, producibility (V1), FPF R < 1, material completeness and verification (AF-20) | MVP |
| `request_layup_waiver` | mutating | `{ part, code, ids, reason }` | creates 1 pending `LayupWaiver` / `approvalRef` not settable by params (only the 09 PLM approval link sets it) / no matching current finding → `CMP_WAIVER_NO_FINDING` | MVP |
| `drape_ply` | query | `{ ply, stepLength? (mm), output?: 'summary'\|'nodes' }` | data `{ maxShearDeg, nodesOverWarning, nodesOverLock, areaOverLockMm2, overLockRegions: [{ id, nodeCount, centroid }], stepLength: NamedDefault, net? }` (`net` only with `output: 'nodes'`, paged or `--save`) / requiresKernel / no OCC → `CMP_KERNEL_REQUIRED`; missing `lockingAngle` → `CMP_DRAPE_LIMIT_MISSING` | V1 |
| `check_producibility` | query | `{ part, plies? }` | data `{ plies: [{ id, maxShearDeg, nodesOverLock, areaOverLockMm2, findings: [{ code, severity, remediation }], suggestions }] }` | V1 |
| `export_ply_flat_patterns_dxf` | query (export) | `{ part, plies?, labels?, nest?, allowance?, arcTolerance? }` | data `{ files: [{ name, mime: 'image/vnd.dxf', content }] }` / plies with over-lock nodes refused unless `allowOverLock` | MVP (developable), V1 (draped) |
| `export_laser_projection` | query (export) | `{ part, plies?, spacing?: number, cornerAngle?: number, frame?: 'tool'\|'world' }` | text file per part, §6.3 | V1 |
| `ply_book_data` | query | `{ part }` | data `{ sequences: [{ sequence, plies: [{ id, name, material, orientationDeg, areaMm2, flatPieceIds, boundaryLengthMm }] }], reviewRequired: true, unverified }` (numeric content of the ply book, AF-21) | V1 |
| `export_ply_book` | query (export) | `{ part, format: 'svg'\|'pdf', sheetSize? }` | sheets from `ply_book_data` through the drawings renderer **without** mutating the document (in-memory sheet model), written with `--save`; `reviewRequired: true` | V1 |
| `export_ply_table` / `import_ply_table` | query / mutating | CSV text | round-trip of plies (`import_ply_table` creates plies through `add_ply` via `execute`) | V1 |
| `export_laminate_sections` | query | `{ part, format: 'json'\|'nastran_pcomp'\|'calculix' }` | per zone section definitions (05 FEA consumes JSON) | V1 |
| `export_composite_step` | query | `{ part, representation: 'explicit'\|'ap242_composite' }` | explicit = per-ply solids via `exportStep`; ap242_composite = V2 (§6.4) | V1 / V2 |

Notes:

- **Units in params (FR-CMP-63).** Each schema description states the unit: E1, E2, G12, G13, G23, Xt, Xc, Yt, Yc, S in MPa
  (mm documents; `stressUnit` otherwise), `plyThickness`, `stepLength`, `thickness`, `overlap`, `allowance`, `arcTolerance`,
  `spacing` in document length units, `density` in mass per unit³, angles (`orientation`, `lockingAngle`, `warningShear`,
  `chamferAngle`, `cornerAngle`) in degrees, loads Nx/Ny/Nxy in N/mm and Mx/My/Mxy in N·mm/mm.
- **Read-only queries** declare `annotations: { readOnly: true }` (`commands/types.ts` `CommandAnnotations`),
  emitted as the tool annotation `readOnly`, so agents may call them freely (FR-CMP-62).
- **Composition.** `generate_plies_from_zones` and `import_ply_table` compose `add_ply` through
  `ctx.registry` / `execute` (L10). They do not build plies inline.
- **Retirement.** None.

## 5. Kernel and algorithms

### 5.1 Stacking notation (`notation.ts`)

Grammar (ASCII-first; `±` accepted as an alias of `+-`):

```
laminate := '[' items ']' suffix?
items    := item ('/' item)*
item     := group | angle
group    := '(' items ')' ('_' INT)?
angle    := ('+-' | '±')? NUMBER ('_' INT)? '~'?        // '~' on the last item = unduplicated middle ply
suffix   := ('_')? INT? ('s' | 'T')
```

Expansion is bottom to top: `s` mirrors (`half + reverse(half)`); `Ns` repeats the half N times then
mirrors; the trailing `~` makes the middle ply single. Angles are normalised to (−90, 90], so 90 stays 90.
The printer produces the shortest canonical string (VC-CMP-08). The nomenclature follows NASA RP-1351 §
"stacking sequence nomenclature" [R1]. The reference implementation is
`validation/generate_layup_rules_reference.py`.

### 5.2 Classical Laminate Theory (`clt.ts`) [R1][R2]

- **Lamina.** With ν21 = ν12 E2/E1 and Δ = 1 − ν12 ν21:
  - Q11 = E1/Δ
  - Q22 = E2/Δ
  - Q12 = ν12 E2/Δ
  - Q66 = G12
- **Transformation** (m = cos θ, n = sin θ, engineering shear strain):
  - Q̄11 = Q11 m⁴ + 2(Q12 + 2Q66) m²n² + Q22 n⁴
  - Q̄12 = (Q11 + Q22 − 4Q66) m²n² + Q12 (m⁴ + n⁴)
  - Q̄22 = Q11 n⁴ + 2(Q12 + 2Q66) m²n² + Q22 m⁴
  - Q̄16 = (Q11 − Q12 − 2Q66) m³n + (Q12 − Q22 + 2Q66) m n³
  - Q̄26 = (Q11 − Q12 − 2Q66) m n³ + (Q12 − Q22 + 2Q66) m³n
  - Q̄66 = (Q11 + Q22 − 2Q12 − 2Q66) m²n² + Q66 (m⁴ + n⁴)
- **Laminate.** Plies k = 1..N run bottom to top, z_0 = −h/2, z_k = z_{k−1} + t_k:
  - A = Σ Q̄ (z_k − z_{k−1})
  - B = ½ Σ Q̄ (z_k² − z_{k−1}²)
  - D = ⅓ Σ Q̄ (z_k³ − z_{k−1}³)
  - The constitutive law is [N; M] = [A B; B D] [ε⁰; κ].
- **Inverse.** A 6×6 Gauss-Jordan solve with partial pivoting. If the condition number exceeds 1e12, the
  command is rejected as "singular laminate".
- **Engineering constants**, reported twice and labelled:
  - membrane: Ex = 1/(h a11), Ey = 1/(h a22), Gxy = 1/(h a66), νxy = −a12/a11, with a = A⁻¹;
  - free bending: the same formulas on the top-left 3×3 block of [ABD]⁻¹.
  - Both definitions are identical for symmetric laminates (VC-CMP-05 shows the difference).
- **Ply stresses.** At z_bottom and z_top of each ply, ε = ε⁰ + z κ and σ_xy = Q̄ ε. Material axes use
  σ1 = m²σx + n²σy + 2mn τxy, σ2 = n²σx + m²σy − 2mn τxy and τ12 = −mn σx + mn σy + (m² − n²) τxy.
- **Determinism.** Fixed summation order (bottom to top) and IEEE double precision. The results must match
  `clt_reference.json` within rel 1e-9 for exact identities and 1e-4 elsewhere.
- **Units.** Everything stays in document units, and MPa is assumed for mm documents. For other units the
  material record stores its unit system (`stressUnit`), and values are converted on read (`model/units`).

### 5.3 First-ply failure (`failure.ts`)

Strength ratio R is the load multiplier at which a ply point reaches failure. FPF = min R over plies, the
two positions and the chosen criterion.

| Criterion | Index / ratio | Notes |
| --------- | ------------- | ----- |
| Max stress | R = min(X/\|σ1\|, Y/\|σ2\|, S/\|τ12\|), with X = Xt or Xc and Y = Yt or Yc by sign | Mode reported (fibre / matrix / shear) |
| Tsai-Hill | FI = (σ1/X)² − σ1σ2/X² + (σ2/Y)² + (τ12/S)², R = FI^−½ | Sign-dependent X, Y |
| Tsai-Wu | F1 = 1/Xt − 1/Xc, F2 = 1/Yt − 1/Yc, F11 = 1/(Xt Xc), F22 = 1/(Yt Yc), F66 = 1/S², F12 = F12*·√(F11F22). Solve a R² + b R − 1 = 0 with a = F11σ1² + F22σ2² + F66τ² + 2F12σ1σ2 and b = F1σ1 + F2σ2, so R = (−b + √(b² + 4a))/(2a) | Default F12* = −0.5, a common choice without biaxial data [R3]; configurable per material |
| LaRC03 (V2) | Six plane-stress criteria [R4] | Needs fracture-plane angle and in-situ strengths |

Last-ply / progressive failure is V2. The `analyze_laminate` summary states "first-ply failure, linear,
no hygrothermal".

### 5.4 Kinematic drape (`drape.ts`) [R5][R6][R7]

**Model.** A pin-jointed net with inextensible tows of constant step d (Mack & Taylor fishnet [R5]). The
net is seeded at point P0 with two generators: geodesics in directions e_warp and e_weft (e_warp = rosette
0° projected at P0 and rotated by the ply orientation), or user curves. Generator nodes are marched at
constant arc length d along the geodesic. Each interior node P(i,j) satisfies
|P − P(i−1,j)| = |P − P(i,j−1)| = d, P ∈ S, and lies on the side opposite P(i−1,j−1).

**Sphere closed form** (used by the reference generator and as a unit-test oracle). With |X| = R,
X·A = X·B = R² − d²/2, set X = α(A + B) + γ(A × B), α = (R² − d²/2)/(R² + A·B) and
γ = ±√((R² − |α(A + B)|²)/|A × B|²). Keep the root farther from C = P(i−1,j−1).

**General faces (OCC).** The node lies on the circle Γ = sphere(A, d) ∩ sphere(B, d) (centre (A+B)/2,
radius √(d² − |AB|²/4), in the plane normal to AB). Find the root of f(φ) = signed distance from Γ(φ) to S
along the surface normal. Bracket the root on the side away from C, starting from the parallelogram
predictor A + B − C. Solve with Brent to 1e-9·d. Each evaluation uses `projectOnFace` (§5.5), and calls
are batched per front row to amortise the worker round-trip.

**Front propagation.** Rows and columns propagate outward from the generators into 4 quadrants, in a fixed
order (i, then j), so that results are deterministic.

**Stop conditions:**

1. No root: the node lies off the face or beyond a boundary. The node is marked `outside`.
2. Shear γ = 90° − angle(P(i−1,j) − P, P(i,j−1) − P) exceeds `lockingAngle`, and `allowOverLock` is not
   set. The node is marked `locked`, and its successors are not propagated (Altair stops drape at max
   shear [R8]).
3. The cell inverted (crossing angle < 1°).

**Outputs:** the nodes, a shear value per node, fibre directions (finite differences), and status. Shear is
the corner shear of the cell ending at the node. The display interpolates it at vertices.

**Validation oracle** (VC-CMP-12). For a Chebyshev net, φ_uv + K sin φ = 0 [R6][R7]. With φ = 90° on the
generators (mirror symmetry), the shear equals K·Area of the net patch. On a sphere, K = 1/R². The
generator measures |γ − K·A| ≤ 0.5° at d = R/100.

**Limits** (shown in the UI and the summary). The model is purely kinematic: no fabric mechanics, friction
or tool contact. UD prepreg is valid only for moderate deformation (Altair's note [R8]). The 2022
benchmark [R9] found kinematic drape suitable for axisymmetric moulds but not for irregular ones.

### 5.5 Kernel extension (`GeometryKernel`, optional methods)

```ts
export type FaceGeometry =
  | { kind: 'plane'; origin: Vec3; normal: Vec3; xDir: Vec3 }
  | { kind: 'cylinder'; origin: Vec3; axis: Vec3; xDir: Vec3; radius: number }
  | { kind: 'cone'; apex: Vec3; axis: Vec3; xDir: Vec3; halfAngle: number }
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'freeform' };
export interface FaceProjection { point: Vec3; normal: Vec3; uv: Vec2; distance: number }
// These four methods belong to the single optional face-query port owned by gap 01 (`FaceQueryPort`, exposed as
// `GeometryKernel.faceQuery?`, TR-KRN-90..92, docs/aerospace/01-exact-brep-kernel/TECHNICAL_SPEC.md §5.9), where `FaceGeometry` is the shared `SurfaceParams`
// type (`halfAngle` is named `semiAngle`, `freeform` is named `other`). Signatures here state what CMP needs.
interface FaceQueryPort /* subset */ {
  /** Analytic description + UV bounds of face `index` (null: unsupported). */
  faceGeometry?(shape: ShapeHandle, index: number): { geometry: FaceGeometry; uvBounds: [Vec2, Vec2] } | null;
  /** Closest points on face `index` (batched). */
  projectOnFace?(shape: ShapeHandle, index: number, points: readonly Vec3[]): readonly (FaceProjection | null)[] | null;
  /** Points of the face at given UVs (batched) — used to map zone UV polygons to 3D. */
  evaluateFace?(shape: ShapeHandle, index: number, uv: readonly Vec2[]): readonly { point: Vec3; normal: Vec3 }[] | null;
  /** Face mesh with per-vertex UV for display of draped nets and shear maps. */
  tessellateFace?(shape: ShapeHandle, index: number, deflection: number): (MeshData & { uv: number[] }) | null;
}
```

- **OCC implementation** (`occtFaces.ts`):
  - `BRepAdaptor_Surface` (GetType, Plane/Cylinder/Cone/Sphere accessors) and `BRepTools::UVBounds` for
    `faceGeometry`;
  - `GeomAPI_ProjectPointOnSurf` for `projectOnFace`, with `BRepClass_FaceClassifier` to reject projections
    outside the trimmed face;
  - `BRepLProp_SLProps` for normals;
  - `BRepMesh_IncrementalMesh` with `Poly_Triangulation` UV nodes for `tessellateFace`.
  - Each class must be confirmed in the opencascade.js build that llull ships. Any missing binding goes into
    the custom build list (§11 Q3).
- **Manifold.** The methods are absent. The commands report "requires the OCC kernel". Planar faces of
  primitives work without a kernel: the plane is computed from the entity.
- **Worker proxy.** Batched methods follow the existing proxy pattern: key-only handles, and the recipe is
  resent on `SHAPE_NOT_CACHED`.
- **Face naming.** `faceNear` resolves to the face whose closest point is nearest to the stored point.
  Within 1e-6·bbox it is unique. When two faces tie, the command is rejected as ambiguous. This mirrors
  `edgesNear` in KI5.

### 5.6 Zones, blending and ramps (`zones.ts`)

1. Sort zones by ply count, descending. The thickest zone's expanded stack is the **master sequence** M.
   Several equally thick zones must have identical stacks, otherwise the input is rejected.
2. For each zone Z, find an embedding of Z's stack as a subsequence of M, matching from both ends inward so
   that symmetry is preserved and outer cover plies are kept continuous (deterministic: leftmost match).
   If no embedding exists, the input is rejected with the zone names (blending infeasible).
3. Each master ply m has a support set Z(m), the zones where it is present. Its full-thickness region is
   union(Z(m)), computed with `@lib/polygonBoolean` in the part's 2D frame (or the face UV frame).
4. **Ramps.** At each boundary where m is present on one side only, m extends into the thinner side by
   o = r_m · t · rampRatio, where r_m is the drop rank (1 = first dropped). Rank follows `dropOrder`
   (`inner_first`: plies closer to the mid-plane drop first). Stagger = t · rampRatio must be at least
   `minStagger`. The extension uses `offsetPolygon` clipped to the face boundary.
5. **Conflicts.** If an extension reaches another zone boundary that also drops plies, or the face edge,
   within less than o, the check reports `ramp_conflict` with the location (VC-CMP-11).
6. Generated plies carry `zoneOrigin` and deterministic ids `ply-<step>.<k>`, with k = master index.

### 5.7 Flat patterns (`flatten.ts`)

- **Plane.** Map to the rosette frame: x' = rosette 0° direction rotated by the ply orientation. The outline
  is exact.
- **Cylinder** (radius r, axis a). Unroll as (s, z) = (r·φ, z) with φ measured from the rosette xDir.
  Unrolling is isometric, so fibres stay straight at the same angle (VC-CMP-14). A seam is required when the
  ply wraps 360°. The split is placed at the rosette xDir + 180°.
- **Cone** (apex O, half angle α). A point at distance ρ from the apex and azimuth φ maps to polar
  coordinates (ρ, φ·sin α). The sector angle is 2π·sin α (= 360°·r/slant, VC-CMP-15). Meridians become
  radial lines.
- **Doubly curved** (V1). Use the draped net. The node (i,j) maps to the flat point (i·d, j·d) for orthogonal
  tows (woven) in the unsheared material frame. The 3D ply boundary is located in its net cell by inverse
  bilinear interpolation of the cell corners and then mapped to the flat. Boundary segments longer than
  `arcTolerance` are subdivided first. Darts and splices are cut curves processed the same way, producing
  separate pieces.
- **Annotations.** Each flat pattern has a 0° arrow at the piece centroid, a label (name, sequence,
  material, orientation), and an optional allowance offset (`offsetPolygon`).

### 5.8 Design rules (`rules.ts`)

The rules R1-R5 are defined exactly as in `generate_layup_rules_reference.py` (plus the optional
disorientation and drop-symmetry rules):

- angles normalised to (−90, 90];
- families 0 / ±45 / 90 for R3;
- runs counted on the normalised sequence;
- ±45 outer means |a_first| = |a_last| = 45.

Configurable thresholds live in `RuleConfig` (FR-CMP-21). The defaults (10 %, max 4 consecutive, symmetric,
balanced, ±45 outer) are labelled in the UI as "common published guidelines (CMH-17 / industry)", not as
quoted CMH-17 clauses (sources S15-S17 disagree on details, e.g. 4 vs 5 contiguous).

### 5.9 Numerical tolerances

| Quantity | Tolerance |
| -------- | --------- |
| CLT identities (B = 0, A16 = 0) | 1e-9 relative to max\|A\| (·h, ·h²) |
| CLT values versus reference | rel 1e-4 |
| Drape node solve | 1e-9·d on the distance constraints |
| Face projection | OCC `Precision::Confusion()` (1e-7 mm) |
| Flat-pattern arc chord | `arcTolerance` default 0.05 mm (area error ≤ 0.2 % on VC-CMP-16) |
| Zone polygon booleans | snap 1e-6·bbox |

## 6. Interop and persistence

### 6.1 Document

`composites` is JSON in the `.llull.json` file, validated by the plugin. Derived entities are not persisted
(`derivedEntityIds`); they are regenerated on load. The live sync (`@mcp/liveSync`) carries commands, not
diffs (L6), so nothing changes there.

### 6.2 DXF flat patterns

The writer moves to `@lib/dxfWrite.ts` (generic entities: LWPOLYLINE, LINE, TEXT, layers, `$INSUNITS`,
ACI colours). The AEC writer re-imports it, and its behaviour must not change (existing AEC tests are the
guard).

Per ply piece:

- layer `PLY_<name>`, sanitised by `dxfLayerName`;
- a closed LWPOLYLINE in mm, counter-clockwise;
- an arrow (LINE pair) on layer `ORIENT`;
- TEXT `name / seq / material / angle`;
- the DXF header has `$INSUNITS = 4`.

Pieces are laid out left to right with a gap of 10 mm (no nesting in the MVP). DXF is the de-facto cutter
input. ASTM D6673 [R10] documents DXF pattern exchange but excludes cutter instructions, so llull emits
geometry and labels only. The round trip through `import_dxf` is VC-CMP-16.

### 6.3 Laser projection

The format is plain text, because vendor formats (Virtek, SL Laser, LPT [R11]) are proprietary. A
documented neutral layout:

```
# llull laser projection v1   units=mm   frame=tool   part=<name>
PLY <name> SEQ <seq> MATERIAL <mat> ANGLE <deg> POINTS <n>
x y z
...
END
```

Points follow the ply boundary on the tool face (3D), with consistent winding (counter-clockwise seen from
the laminate side). The maximum spacing is `spacing` (default 75 mm, about 3 in [R12]), and every corner
with a turn of at least 20° is included. Converters to vendor formats are out of scope. Customers' projector
software imports point lists.

### 6.4 STEP

- **V1 explicit.** One solid per ply piece: the face region thickened by t at cumulative offset z
  (`BRepOffsetAPI_MakeThickSolid` or offset face + prism, exposed as a new `ShapeRecipe` node `ply_solid`
  so that it stays inside the recipe boundary of KI5). The pieces are exported with the existing
  `export_step_ap242` path (AP214). The CAx-IF practice explicitly allows tessellated or explicit per-ply
  solids for unambiguous visual exchange [R13].
- **V2 implicit (AP242 composite).** Write the laminate table, plies, ply orientation, ply boundaries and
  cores as specified by the CAx-IF Recommended Practices for Composite Materials v4.x (supplement to the
  AP242 ed4 practices) [R13], plus the validation properties v1.0 [R14]. OCC/OCP has no composite writer, so
  llull emits the Part 21 entities itself in a pure core module (`codegen`-like), linking them to the
  explicit solids. Conformance: VC-CMP-19, partly met in §13.6 (structure against the AP242 ed4 MIM, the
  practice's examples, read-back; no CAx-IF round). The entity names are those of the CAx-IF practices
  v4.4 and 1.0 (§13.6, sources.md S41 to S43).

### 6.5 CSV ply table

Columns: `ply,sequence,order,material,orientation,rosette,zones,area_mm2,mass_g`. UTF-8 with `,` as
separator. Numbers use `.` as the decimal mark.

### 6.6 Laminate sections for FEA (handoff to 05 FEA)

```json
{ "part": "Skin panel", "units": "mm-N-MPa",
  "sections": [ { "zone": "Z-base", "plies": [ { "material": "T300_5208", "t": 0.125, "angle": 45 }, … ], "offset": "bottom" } ] }
```

05 FEA maps the sections to PCOMP / CalculiX `*SHELL SECTION, COMPOSITE`.

## 7. CLI, MCP and UI surfaces

- **CLI (primary).** No new verbs: every command is `llull <command> …` / `llull exec`, plans run with
  `llull run plan.json --validate` then `llull run plan.json --json --progress`, exports land with `--save`
  (DXF, laser text, CSV, ply-book SVG/PDF, net JSON). `llull search laminate ply drape` and `llull describe`
  expose the toolset; `llull guide` gains the composites section (FR-CMP-62). Drape and regeneration honour
  `--progress` / `--timeout` (AF-40); mutating commands work with `--dry-run` (AF-42). `render_view
  isolate=<part> --save view.png` shows plies and nets to multimodal agents (AF-22).
- **MCP.**
  - Toolset `composites`, exposed in discovery.
  - Prompts `design_laminate` (requirements → plan) and `layup_loop` (`check_layup` + FPF loop).
  - Read-only queries declare `annotations: { readOnly: true }` (tool annotation `readOnly`).
  - Export tools return resources (DXF text, laser text, SVG).
- **UI (`src/ui/panels/composites/`, review surface).** Ply tree grouped by sequence (drag to reorder dispatches
  `reorder_plies`), zone table with rule badge, core-sample tooltip, shear-map overlay (green / amber / red from
  `drape_ply` data), flat-pattern preview on a 2D "flats" layer (L7), `check_layup` report, waiver and ply-book
  approval through 09 PLM. Ply outlines render as 3D polylines offset by cumulative thickness; the rosette glyph
  is an arrow triad. All actions dispatch commands (L1); panels compute nothing; no capability depends on them.

### 7.1 Stable error and finding codes (AF-11)

Refusals return the unchanged document, exit 1, and `data.errors[] {code, path, ids, remediation}` (`--validate`
adds the plan step path). Findings of `check_layup` / `check_laminate_rules` / `check_producibility` use the same
shape in `data.findings[]` with `severity` pass / warn / fail (exit 0).

| Code | Raised by | When | Offending ids / path | Remediation |
| ---- | --------- | ---- | -------------------- | ----------- |
| `CMP_NOTATION_PARSE` | `define_zone`, `edit_zone`, `analyze_laminate` | stacking string does not parse | `params.laminate`, token index | use `[a/b/…]`, `_n`, `( )_n`, `s`, `T`, `~` (TECHNICAL §5.1) |
| `CMP_MATERIAL_NOT_POSITIVE_DEFINITE` | `create_lamina_material` | ν12² ≥ E1/E2 | `params.nu12` | check ν12 and the E1/E2 order |
| `CMP_MATERIAL_NOT_POSITIVE` | `create_lamina_material` | a modulus, strength, thickness or density ≤ 0 | `params.<field>` | enter positive values in MPa / mm |
| `CMP_MATERIAL_ALLOWABLE_MISSING` | `analyze_laminate`, `check_layup` | a strength needed by the criterion is absent | material name, field | add Xt, Xc, Yt, Yc, S from a cited source (no default exists) |
| `CMP_F12_RANGE` | `create_lamina_material` | F12* ∉ [−1, 0] | `params.tsaiWuF12Star` | use −0.5 or a value from biaxial data |
| `CMP_ROSETTE_DEGENERATE` | `define_rosette` | 0° axis parallel to the normal, zero vector | `params.axis0` / `params.normal` | give a 0° axis not parallel to the normal |
| `CMP_FACE_NOT_FOUND` / `CMP_FACE_AMBIGUOUS` | `create_composite_part` | `faceNear` resolves to none / two faces within tolerance | `params.toolSurface.faceNear` | pick a point on the intended face interior |
| `CMP_REF_MISSING` | ply / zone commands | material, rosette, part or ply id unknown | `params.<ref>` | create it first or fix the id (`llull describe_scene`) |
| `CMP_ZONE_BOUNDARY_INVALID` | `define_zone` | polygon self-intersects or leaves the face | `params.boundary[i]` | give a simple polygon inside the face |
| `CMP_ZONES_NOT_BLENDABLE` | `generate_plies_from_zones` | a zone stack is not a subsequence of the master stack | the two zone ids | edit the thinner zone so its stack embeds in the thicker one |
| `CMP_ZONES_EQUAL_THICKNESS_CONFLICT` | `generate_plies_from_zones` | equally thick zones with different stacks | zone ids | make their stacks identical or change a ply count |
| `CMP_RAMP_CONFLICT` | `generate_plies_from_zones` (refusal) / `check_layup` (fail) | a ramp does not fit before another boundary or the face edge | location, needed vs available length (mm) | move the zone boundary, lower the ramp ratio (with a reviewer) or reduce the step |
| `CMP_LAMINATE_SINGULAR` | `analyze_laminate` | ABD condition number > 1e12 | stack | add plies in other directions |
| `CMP_KERNEL_REQUIRED` | drape, curved flats | no OCC kernel | — | re-run with `--kernel occt` |
| `CMP_DRAPE_LIMIT_MISSING` | `drape_ply`, `check_producibility` | material has no `lockingAngle` / `warningShear` | material name | enter the fabric's locking angle from a cited source (no default) |
| `CMP_FLAT_OVER_LOCK` | `export_ply_flat_patterns_dxf` | ply has over-lock nodes and `allowOverLock` is not set | ply id, node count | add darts (`split_ply`) and re-drape; or `allowOverLock` (result `reviewRequired`) |
| `CMP_SPLIT_CURVE_INVALID` | `split_ply` | cut curve does not cross the ply boundary twice | `params.curveId` | extend the curve across the ply |
| `CMP_WAIVER_NO_FINDING` | `request_layup_waiver` | no current finding with that code on those ids | `params.code` | run `check_layup` and copy the code |
| `CMP_RULE_R1_SYMMETRY`, `CMP_RULE_R2_BALANCE`, `CMP_RULE_R3_MIN_FRACTION`, `CMP_RULE_R4_MAX_CONSECUTIVE`, `CMP_RULE_R5_OUTER_PM45` | `check_laminate_rules`, `check_layup` (fail) | rule R1..R5 violated | zone / point, plies, value, limit | edit the stack (e.g. mirror it, add the missing −θ, split a run) or request a waiver |
| `CMP_RULE_DISORIENTATION` · `CMP_RULE_DROP_SYMMETRY` | same (fail, V1 rules) | optional rules violated | interface plies | reorder plies |
| `CMP_FPF_RATIO_BELOW_ONE` | `check_layup` (fail) | strength ratio R < 1 for a stored load case | ply, criterion, R | add plies or change angles; acceptance is a human gate |
| `CMP_DRAPE_OVER_LOCK` · `CMP_DRAPE_OVER_WARNING` | `check_producibility`, `check_layup` (fail / warn) | nodes beyond lock / warning shear | ply, counts, regions | add darts or splices, change seed or orientation |
| `CMP_MATERIAL_UNVERIFIED` | `check_layup` (warn, not suppressible) | material basis mean/unknown or uncited source | material name | use a sourced A/B-basis record (08 MAT, NCAMP) |
| `CMP_DEFAULT_USED` | `check_layup` (warn) | a safety-relevant default was applied (F12*, thresholds, ramp ratio) | default name, value, source | give the programme value explicitly |
| `CMP_WAIVER_PENDING` | `check_layup` (attached to a fail) | waiver without a human approval | waiver id | ask the qualified reviewer to approve in 09 PLM |

### 7.2 Result conventions (AF-10, AF-31..35)

- Units: `analyze_laminate` reports `unit: "N-mm-MPa"` (A in N/mm, B in N, D in N·mm, stresses MPa); geometric
  results carry `unit` (document length unit) and angle fields end in `Deg`; masses carry `massUnit`.
- `defaults` lists every `NamedDefault` used (F12* −0.5 source pyfem/Tsai-Wu convention S36; rule thresholds
  "common published guidelines" S15-S17; ramp ratio 20 S16; drape step = bbox/200).
- `unverified` follows the material rule above; `reviewRequired` + `reviewReason` on FPF results, `check_layup`
  with `purpose: "release"`, `allowOverLock` flat patterns and ply-book outputs; `provenance {method,
  reference, inputs}` on every query (e.g. `{method: "CLT", reference: "NASA RP-1351", inputs: {material,
  angles, plyThickness}}`).
- Bounded output: drape nets only with `output: "nodes"` (paged or `--save`); per-ply arrays summarised unless
  requested.

### 7.3 Agent-first compliance

| AF | Where satisfied |
| -- | --------------- |
| AF-01, AF-02 | FR-CMP-60; registry commands with agent-written descriptions (§4) |
| AF-03 | FR-CMP-62 (`llull guide` composites section, prompts) |
| AF-04 | FR-CMP-63; units in every param description (§4 param sketches) |
| AF-05 | plans in `validation/plans/` validate with `--validate` (VC-CMP-34) |
| AF-10, AF-12 | FR-CMP-64, §7.2 |
| AF-11 | FR-CMP-65, §7.1 |
| AF-13 | §8 determinism, TR-CMP-02 |
| AF-20, AF-30 | FR-CMP-20, FR-CMP-66 (`check_layup`, `check_laminate_rules` with `CMP_RULE_*`) |
| AF-21 | FR-CMP-41 (shear per node, counts), FR-CMP-51 (`ply_book_data`), FPF ratios instead of plots |
| AF-22 | `render_view isolate=<part> --save` in FUNCTIONAL §6.1 |
| AF-23 | `expected_results.json` `cli_by_vc`; agent driver |
| AF-31 | FR-CMP-67, `NamedDefault`; no allowable / locking-angle defaults |
| AF-32 | FR-CMP-68 material verification rule |
| AF-33, AF-36 | FR-CMP-69 |
| AF-34 | FR-CMP-71, `request_layup_waiver` + 09 PLM `record_approval` (TR-PLM-16) |
| AF-35 | FR-CMP-72, `provenance` |
| AF-40, AF-42 | §7 CLI bullet, §8 budgets |
| AF-41 | all composites computation is core / bundled OCC; no network |

## 8. Performance and robustness budgets

| Scenario | Budget | Approach |
| -------- | ------ | -------- |
| `analyze_laminate`, 200 plies, 4 loads | ≤ 5 ms | O(N) sums + 6×6 solve |
| `generate_plies_from_zones`, 200 plies, 3 zones | ≤ 2 s including derivation | polygon booleans per ply cached by (zone set, rank) |
| Drape on a hemisphere, ~17 k nodes, OCC | ≤ 500 ms | batched `projectOnFace`, closed form for spheres/planes/cylinders |
| DXF export, 200 plies | ≤ 1 s | streaming string builder |
| Document size | derived geometry not stored | `derivedEntityIds` |
| Robustness | no NaN in outputs | validated inputs, guarded `acos`/`sqrt`, singular-laminate rejection |
| Determinism | identical replay ids and values | fixed iteration order, no `Date.now`, no randomness |

## 9. Test strategy (mapped to VCs)

| Layer | Tests | VCs |
| ----- | ----- | --- |
| `tests/unit/composites/clt.test.ts` | Q, Q̄, ABD, constants, stresses against `clt_reference.json` (loaded as fixture) | VC-CMP-01..05 |
| `tests/unit/composites/failure.test.ts` | closed forms + table values | VC-CMP-06, 07 |
| `tests/unit/composites/notation.test.ts`, `rules.test.ts` | the 10 reference cases + config variants + parse errors | VC-CMP-08, 09 |
| `tests/unit/composites/zones.test.ts` | blending feasibility, ramp offsets, conflicts | VC-CMP-10, 11 |
| `tests/unit/composites/drape.sphere.test.ts` | sphere closed-form oracle (no kernel) vs `drape_reference.json`; Gauss-Bonnet residual; dart split + per-piece re-drape (rotated field) | VC-CMP-12, 13, 33 |
| `server/tests/occtDrape.test.ts` | same hemisphere through the OCC `projectOnFace` path; tolerance per VC | VC-CMP-12, 13 |
| `tests/unit/composites/flatten.test.ts` | cylinder / cone / frustum analytic | VC-CMP-14, 15 |
| `tests/unit/composites/exports.test.ts` | DXF → `import_dxf` → `measure_area`; laser spacing and winding | VC-CMP-16, 17 |
| `tests/unit/composites/*.purity.test.ts` | `is pure` for every mutating command; failure paths (happy + failure per NON-NEGOTIABLE 2) | VC-CMP-20 |
| `tests/golden/plans.ts` | add the 3 plans from `validation/plans/` (id-normalised snapshots + replay equality) | VC-CMP-10, 15, 20 |
| `tests/unit/contract/` | `toToolSchemas()` snapshot includes the toolset; plugin document validate/restore; guards reject edits to derived ply entities | VC-CMP-20, 21 |
| `tests/unit/composites/agentFirst.test.ts`, `tests/unit/contract/` | error codes (one failing plan per family), `unverified` propagation, named defaults, `reviewRequired`, waiver human gate with 09 PLM, units audit | VC-CMP-34..38 |
| production-gate agent driver | runs `cli_by_vc` from `expected_results.json` with `--json` and exit codes only | all |
| `server/tests/` + `desktop/tests/` | CLI `run` of the plans with `--kernel occt`; MCP `build_project` parity | VC-CMP-21 |
| `npm run quality` | timing of VC-CMP-22 on the reference machine | VC-CMP-22 |
| Validation scripts | `python3 generate_*.py --check` in CI (stdlib only) | all derived values |

Technical requirement ids cited by the validation pack (each points to the section that specifies it):

| Id | Requirement | Spec |
| -- | ----------- | ---- |
| TR-CMP-01 | Every mutating command is pure (returns a new document; `is pure` test) | §2 L3 |
| TR-CMP-02 | Step-scoped deterministic ids; plans replay to identical documents | §2 L8, §8 Determinism |
| TR-CMP-03 | Derived ply geometry is listed by `derivedEntityIds`, read-only via derivation guards, regenerated on load | §3, §6.1 |
| TR-CMP-30..36 | CLT and first-ply failure as specified: Q/Q̄/ABD/inverse/constants (30), bottom-to-top stacking and B sign convention (31), ply stresses (32), failure criteria (33), singular-laminate rejection (34), tolerances (35), units (36) | §5.2, §5.3, §5.9 |
| TR-CMP-40 | Kinematic drape on exact faces through optional `GeometryKernel` face queries read from `ctx.kernel` (`requiresKernel`); per-piece re-drape after darts/splices | §5.4, §5.5, §5.7 |
| TR-CMP-41 | Drape self-checks: sphere closed-form oracle, generator symmetry, Gauss-Bonnet residual | §5.4 |
| TR-CMP-60 | Generic DXF writer in `@lib/dxfWrite.ts`, flat-pattern DXF layout | §6.2 |
| TR-CMP-70 | UI, CLI and MCP reach the same registry commands with identical results | §7 |
| TR-CMP-80 | Performance budgets | §8 |
| TR-CMP-81 | Stable error and finding codes with path, ids and remediation | §7.1 |
| TR-CMP-82 | `check_layup` aggregate check, `NamedDefault` reporting, `reviewRequired`, waivers linked to 09 PLM approvals | §4, §7.2 |
| TR-CMP-83 | Material verification rule and `unverified` propagation; `provenance` on every query | §3, §7.2 |
| TR-CMP-84 | Units in every param description and result field; bounded output | §7.2 |

Coverage: `packages/domain-aero/src/**` is added to the 90/85/90/90 gate (NON-NEGOTIABLE 3, which today
names domain-aec; extend the gate config).

## 10. Delivery plan

| Milestone | Content | Depends on | Effort (eng-weeks) |
| --------- | ------- | ---------- | ------------------ |
| M0 Foundations | `domain-aero` package + alias + plugin skeleton; `@lib/dxfWrite` move; `@lib/polygonBoolean` | — | 2 |
| M1 Laminate core (MVP) | materials, rosettes, notation, CLT, failure, rules, `analyze_laminate`, `check_laminate_rules` (no geometry) | M0 | 3 |
| M2 Parts and zones (MVP) | `create_composite_part` (planar faces any kernel; `faceGeometry` on OCC), zones, blending, ramps, core sample, mass, derived outlines, DXF flats for plane/cylinder/cone | M1, 01 KRN face naming | 4 |
| M3 Drape (V1) | kernel face queries (OCC), drape solver, producibility, darts/splices, draped flats | M2, 02 SRF (quality freeform faces) | 5 |
| M4 Shop data (V1) | laser projection, ply book (drawings), ply table CSV, per-ply solids + STEP explicit, FEA sections | M3, 05 FEA (consumer) | 4 |
| M5 AP242 composite (V2) | implicit export + validation properties, import; CAx-IF test | M4, 04 XCH | 6 |
| M6 V2 analysis | LaRC03, hygrothermal, optimiser (agent-assisted) | M1 | 4 |

The total from MVP to V1 is about 18 engineer-weeks. The cross-gap dependencies are 01 KRN (face naming),
02 SRF (freeform faces), 05 FEA (laminate consumer), 08 MAT (allowables library) and 04 XCH (AP242
infrastructure).

## 11. Open questions and decisions needed

1. **Q1 Package.** One `packages/domain-aero` for all aerospace plugins, or `packages/domain-composites`?
   Recommended: `domain-aero`, with one plugin per gap and toolset `composites`.
2. **Q2 Lamina material location.** Should lamina materials live in the composites model, or extend the core
   `Material` (08 MAT)? Recommended: plugin-owned `LaminaMaterial` with an optional link to a core
   `Material` for rendering. 08 MAT may later provide a shared allowables record.
3. **Q3 opencascade.js bindings.** Confirm `GeomAPI_ProjectPointOnSurf`, `BRepClass_FaceClassifier`,
   `BRepLProp_SLProps`, `BRepAdaptor_Surface` accessors and `BRepOffsetAPI_MakeThickSolid` are in the shipped
   build. Otherwise extend the custom build.
4. **Q4 Ply solids.** Should they be a new `ShapeRecipe` node (`ply_solid`, part of `recipeKey`) or a
   plugin-side mesh? Recommended: a recipe node, so STEP stays exact (KI5).
5. **Q5 UD drape.** The pin-jointed net is a fabric model. For UD tape, offer `projection` (rosette
   projection, no shear) as the default and kinematic as an option. Fibersim/CPD follow material-specific
   rules (to be checked against their documentation).
6. **Q6 Sign and stacking conventions.** Bottom to top from the tool side has been chosen (B sign pinned by
   VC-CMP-05). Confirm with users who are used to Jones's or Kaw's top-down numbering. The UI shows the
   convention.
7. **Q7 AP242 entity mapping.** Needs a full read of the CAx-IF composite rec practice v4.4 (only v4.3 metadata
   was reviewed). Assign to 04 XCH.
8. **Q8 Hemisphere numeric benchmark.** Obtain the published kinematic-drape peak shear from the 2022
   benchmark [R9] (full text) to add a quoted (provenance a) value next to the derived 51.9°.

## 12. References

- [R1] A. T. Nettles, Basic Mechanics of Laminated Composite Plates, NASA RP-1351 (1994): https://ntrs.nasa.gov/citations/19950009349 (accessed 2026-10)
- [R2] R. M. Jones, Mechanics of Composite Materials, 2nd ed., Taylor & Francis (1999), catalogue reference; formulas identical to [R1] (accessed 2026-10)
- [R3] pyfem documentation, Tsai-Wu module (default F12 = −0.5√(F11F22)): https://pyfem.readthedocs.io/en/latest/pyfem.materials.TsaiWu.html (accessed 2026-10)
- [R4] C. G. Dávila, P. P. Camanho, Failure Criteria for FRP Laminates in Plane Stress, NASA/TM-2003-212663: https://ntrs.nasa.gov/citations/20040001363 (accessed 2026-10)
- [R5] C. Mack, H. M. Taylor, J. Textile Inst. 47 (1956) T477, cited via Quilliot & Koko, ESAIM M2AN 29(7) 1995: https://www.numdam.org/item/M2AN_1995__29_7_765_0/ (accessed 2026-10)
- [R6] S. D. Howell, H. Ockendon, J. R. Ockendon, Draping woven sheets, ANZIAM J. 62 (2020): https://www.cambridge.org/core/journals/anziam-journal/article/draping-woven-sheets/199B59F4E830E1CBF976C993B4CF2FF3 (accessed 2026-10)
- [R7] É. Ghys, Euler and Chebyshev: from the sphere to the plane and backwards, arXiv:1608.02724: https://arxiv.org/pdf/1608.02724 (accessed 2026-10)
- [R8] Altair HyperWorks, Kinematic Draping Theory / Kinematic Drape Tool: https://help.altair.com/hwdesktop/hwx/topics/user_interface/kinematic_draping_approach_r.htm (accessed 2026-10)
- [R9] X. Sun et al., Dry Textile Forming Simulations: A Benchmarking Exercise, Front. Mater. 9:831820 (2022): https://www.frontiersin.org/journals/materials/articles/10.3389/fmats.2022.831820/full (accessed 2026-10)
- [R10] ASTM D6673-10 (withdrawn 2019): https://store.astm.org/d6673-10.html (accessed 2026-10)
- [R11] Dassault Systèmes partner solution, CATFiber LASER Projection: https://www.3ds.com/partners/products/100000000000429_PDT00000001833_CATFiber_LASER_Projection_CAA_V6_Apps/ (accessed 2026-10)
- [R12] McNeel wiki, Rhino with other programs: https://wiki.mcneel.com/rhino/rhinowithotherprogs (accessed 2026-10)
- [R13] MBx-IF (CAx-IF), Recommended Practices for Composite Materials v4.3: https://www.mbx-if.org/home/wp-content/uploads/2025/10/Rec_Pracs_Composites_V4.3.pdf (accessed 2026-10)
- [R14] MBx-IF, Composite Structure Validation Properties v1.0: https://www.mbx-if.org/home/wp-content/uploads/2026/06/rec_prac_val_prop_composite_v10.pdf (accessed 2026-10)
- [R15] Ansys ACP User's Guide, Oriented Selection Sets: https://ansyshelp.ansys.com/public/Views/Secured/corp/v252/en/acp_ug/acp_oes.html (accessed 2026-10)
- [R16] PTC Creo Composite Design, Draping Simulation: https://support.ptc.com/help/creo/creo_pma/r13/usascii/composite_design/about_draping_simulation.html (accessed 2026-10)

Material data sources (T300/5208, AS4/3501-6) and every other external fact: [`validation/sources.md`](validation/sources.md).

## 13. As built (M0-M2, 2026-10-20) and deviations

Built in `packages/domain-aero/src/composites/` (plugin `composites`), model in `packages/core/src/model/composites.ts`
(`CadDocument.composites`), `@lib/polygonBoolean` (union by edge splitting, convex clip). `@lib/dxfWriter` already existed in core.

Commands: `create_lamina_material`, `define_rosette`, `create_composite_part`, `define_zone`, `edit_zone`, `delete_zone`,
`set_ply_drop_rules`, `set_laminate_rules`, `generate_plies_from_zones`, `add_ply`, `edit_ply`, `delete_ply`, `reorder_plies`,
`core_sample`, `check_laminate_rules`, `analyze_laminate`, `laminate_mass`, `check_layup`, `request_layup_waiver`,
`export_ply_flat_patterns_dxf`. Validated against `clt_reference.json` (all 14 cases: ABD, constants, FPF ratios) and
`layup_rules_reference.json` (VC-CMP-01..11, 14..16, 18, 25, 31, 34..37 in part).

Deviations from the sketch above:

- Toolset is `manufacturing` (not `composites`): avoids a new toolset and its design-language example.
- The part 2D frame is the developed frame of the tool face (plane frame; cylinder (arc length, axial); cone polar about the apex), so zone
  and ply polygons are flat-pattern coordinates. Cylinders and cones use 0 degrees along the axis / meridian whatever the rosette method.
- Faces of box / cylinder / cone entities resolve analytically on any kernel; other solids use the face-query port (plane, cylinder, cone
  only; plane outline = parameter bounding rectangle). The kernel path is tested with a stub port only, not against live OCC.
- `PlyBoundary` is `whole_face | polygons` (union of polygons); `curves`, `surface_region` and `split_ply` are not built.
- Lamina strengths and density are optional; missing ones refuse the dependent analysis (`CMP_MATERIAL_ALLOWABLE_MISSING`, `CMP_MATERIAL_DENSITY_MISSING`).
- Ramp rank is per group of plies with identical zone support; the ramp-fit check samples other zone boundaries. A thicker zone overlapping a
  thinner one must have the higher priority (no polygon difference), else `CMP_ZONES_NOT_BLENDABLE`.
- `generate_plies_from_zones` uses a shared helper instead of nested `add_ply`.
- Derived outline polylines exist for planar parts only. DXF is R12 (closed POLYLINE, mm), not LWPOLYLINE; no nesting.
- Rule checks use the plies actually laid where each zone governs (the zone stack until plies exist).
- `request_layup_waiver` records a pending waiver; nothing sets `approvalRef` (09 PLM not built).
- Not built at M0-M2 (superseded by §13.3 for everything except the parameter expressions): M3 drape, M4 shop data (laser, ply book, CSV, ply solids, FEA sections), `add_core`, `mass_properties` delegation, parameter
  expressions in notation, stress unit conversion for non-mm documents (thickness is converted).

### 13.1 Review fixes and M4 / M6 slices (2026-10-20)

Review fixes: a deleted tool solid no longer blocks reopening the file (the part keeps its stored frame; `check_layup` reports
`CMP_TOOL_MISSING`); `unionPolygons` keeps polygons that touch only at a corner; cone `fromFlat` / `normalAt` / fibre direction handle
sector angles above pi (wide cones); the ramp-fit check ignores boundary edges that touch the zone union (an edge band is accepted);
stacking-notation limits are checked before expansion (`_0`, `~` without `s` refused, `s` followed by U+0304 accepted); ply-level
`rosette` rotates the angle on plane faces and is refused on curved ones; generated ply names that clash with manual plies are refused;
`analyze_laminate` adds `constantsFlexural` (E = 12 / (h^3 d), D inverse) and describes `constantsFreeBending` as in-plane constants with
bending unrestrained.

Known limitations after the review: ramps on a concave tool-face outline (cone sectors) are refused with `CMP_OUTLINE_NOT_CONVEX`
(zones with ramps need a convex face; whole-face plies are fine). The kernel (OCC) partial-cone outline is now built from the kernel's own
boundary points with a detected azimuth direction and apex axis, but was only exercised through a stub port, never against live OCC.

M6 analysis (`analyze_laminate`): `criteria` gains `larc03`, a plane-stress LaRC03-type criterion (fibre tension by maximum strain, matrix
tension with g = GIc / GIIc, matrix compression on a searched fracture plane with alpha0 = 53 degrees, fibre compression by kinking with
the initial misalignment phi0), following Dávila, Camanho and Rose, NASA/TM-2003-212663, as implemented from the published equations.
It is checked only against the closed-form pure-stress strengths (Xt, Xc, Yt, Yc, S) and NOT against the paper's worked examples; in-situ
(thin-ply) strengths are not applied, so treat results as unverified. It needs `GIc` / `GIIc` on the lamina record (refused otherwise).
`environment { deltaT, deltaMoisture }` adds free thermal / moisture strains (alpha, beta on the lamina record, none defaulted):
hygrothermal resultants, free mid-plane strain and curvature, `thermalExpansion` per kelvin, residual ply stresses; strength ratios then
mean the multiplier of the mechanical loads on top of that state (0 when the state alone fails). Uniform temperature and moisture only,
linear, no property degradation with temperature or moisture, no progressive failure.

M4 slices without a live kernel: `create_laminate_sections` stores per-zone shell sections in `doc.composites.sections`
(`LaminateSection` in `packages/core/src/model/composites.ts`: plies tool side first with material name, cured thickness, angle from the
part rosette; lamina records stay in `composites.materials`, including E, G, nu, strengths, density, alpha, beta). `export_laminate_sections`
returns them as JSON; the PCOMP / `*SHELL SECTION, COMPOSITE` writers belong to the analysis plugin (domain-cae must read the core types,
not domain-aero). `export_ply_table` / `import_ply_table` use the CSV layout `ply,sequence,order,material,orientation,rosette,zones,area_mm2,mass`
(the spec's `mass_g` column is named `mass`, in density unit x document unit^3); imported plies cover the whole face, and the round trip is
byte-identical for whole-face plies. `ply_book_data` returns the numeric content of the ply book; the SVG / PDF sheets are not generated.
Still not built after §13.1 (see §13.3 for what the next slice built): M3 drape (live OCC), laser projection, per-ply solids and STEP, `add_core`, `split_ply`, AP242, optimiser.

### 13.2 Re-review fixes (2026-10-20)

Ply angles are stored from the part rosette; `add_ply`, `edit_ply` and `import_ply_table` convert from the ply's own rosette (shared
`plyFrame.ts`; degenerate -> `CMP_ROSETTE_DEGENERATE`, curved part with another rosette -> `CMP_PARAM_INVALID`) and `export_ply_table` writes
the angle back relative to the ply rosette named in its row. A blank `orientation` or `order` cell is refused. Text cells starting with
`= + - @` or a tab / CR are prefixed with an apostrophe on export and stripped on import (round trip stays byte-identical); a BOM is
ignored and more than 5000 rows are refused. The `larc03` criterion is LaRC04-style (Mohr-Coulomb matrix compression on a searched fracture
plane), not the LaRC03 `<|tau| + eta sigma_n>/S` form, and does not separate the sigma1 < -Yc misalignment-frame case; a strength set for
which the kink angle is undefined (4 (S/Xc + muL) S/Xc > 1) is refused instead of dropping the fibre-compression mode; with an
`environment` the ratio is a single bisection on the worst failure index. Stored sections are validated on load (name, thickness equal to
the ply sum, side, zone and materials). Kernel partial cone faces start the part azimuth at the face start (no straddling of the
development seam), with the azimuth direction read from a third probe point; still verified only through a stub port, never live OCC.

### 13.3 CMP-2: M3 drape, M4 shop data, cores, ply margins in 05 FEA (2026-10-20)

Built in `packages/domain-aero/src/composites/` (plugin `composites`, toolset `manufacturing`); the pure CLT, failure criteria and provenance moved to
`packages/core/src/lib/laminate/` (`clt.ts`, `failure.ts`, `provenance.ts`, new `recover.ts`) so that `@cae` can use them without importing `@aero`.

**Tool faces.** `PartSurface` gained `sphere` (the hemisphere centred on the direction of `faceNear`; chart = azimuthal equidistant about the pole, azimuth 0 along the
rosette axis) and `nurbs` (a `nurbs_surface` sheet copied in world coordinates; chart = parameter rectangle scaled by the arc length of the mid iso-curves; positive
normal = Su x Sv, so use `laminateSide: negative_normal` on a sheet whose normal points inward). Zone / ply polygons on these faces are chart coordinates: metric at the
centre only, so areas and masses on them use the true surface area (`pieceSurfaceArea`).

**Fishnet drape (M3, `drape/`).** Pure TypeScript over a projection port (closed form on plane / cylinder / cone / sphere, warm-started Newton on a NURBS sheet): no
OCC and no `requiresKernel` (the sketch in §5.4-5.5 assumed OCC face queries). Seed = `drape.seed` (chart point; default the sphere pole, else an interior point), warp
along the fibre at the seed, geodesic generators by discrete geodesics, nodes by Newton on |X-A| = |X-B| = d in the tangent plane, quadrants filled in a fixed order;
shear = |90 deg - crossing angle|; a node over the material `lockingAngle` is kept but not propagated (unless over-lock is allowed); crossing angle under 1 degree =
inverted cell. Validated against `drape_reference.json` (the pin-jointed hemisphere of `generate_drape_reference.py`): the diagonal profile, maximum shear, interior-node
count and the 30 / 40 / 50 degree counts of d = 4 and d = 2 match to the printed digits, d = 1 meets VC-CMP-12 (diagonal 15.726 within 0.6, maximum 51.894 within 1,
Gauss-Bonnet within 0.5) and VC-CMP-13 (0.2149 / 0.0852 / 0.0053 within 0.01); VC-CMP-33 (four darts at the pole, each wedge re-draped along its bisector: its edge
diagonal reproduces the reference diagonal) passes at d = 4. A NURBS patch of a sphere gives the same net as the analytic sphere (positions within 1e-5).
Commands: `drape_ply` (query), `check_producibility` (query; over-lock fails, warning shear warns, no `lockingAngle` is a failing finding, dart / splice suggestions),
`split_ply` (dart / splice cuts on a chart polyline or a line / polyline / nurbs_curve entity; cuts form a planar graph, `piecesOf` returns its faces; a splice overlap
grows the left piece clipped to a convex neighbour; closed loops that touch nothing are refused; every piece is draped from the ply seed or, when the seed is a vertex of
the piece, along its bisector), `export_ply_flat_patterns_dxf` on doubly curved faces (net node (i, j) -> (i d, j d), warp along +x, refused over the lock unless `allowOverLock`).
Known limits: the tow step is a CHORD (as in the reference), so shear on a developable face is 0 only along the axis of a cylinder and falls about linearly with d elsewhere
(1.99x per halving at 45 degrees on r = 50); near a cone apex shear is large whatever d; locking is evaluated on the whole-face net, not per piece; the net spans the
whole face, so cost does not shrink for small pieces; a lone dart stays a recorded slit (the wedge is not opened); `drape.generators` curves, `projection` flats and
UD-specific mapping are not built; kinematic drape has no fabric mechanics (the §5.4 limits stand).
A failed node (off the face, folded, or Newton not converged) silently stops its quadrant, so each piece now reports `coverage` (share of a 30 x 30 interior chart sample
that falls in a complete net cell); `check_producibility` fails with `CMP_DRAPE_INCOMPLETE` below 99 % or when the node budget truncated the net, and `drape_ply` reports
coverage and the outside / inverted counts per piece. Statistics of an incomplete net describe only the part that was draped.

**Shop data (M4).** `export_laser_projection` (plain-text point lists on the tool face, mm, counter-clockwise from the laminate side, gap <= `spacing`, every corner >=
`cornerAngle` kept), `export_ply_book` (one SVG per sequence: flat patterns with fibre arrow, a location view in the part frame (not a 3D view), table with mm2 areas
equal to the DXF piece areas; PDF is not written), `create_ply_solids` (one closed triangle-mesh entity per ply piece and constant-stack region, i.e. split where the
plies below stop, so every solid is flat at one height and stacks without interference; mesh from a clipped structured grid (annular regions: longest-edge bisection);
volume = area x thickness within the mesh tolerance; a snapshot, not re-derived). Export through the existing mesh paths: `export_stl` (perEntity) is tested; STEP of the
mesh solids and AP242 are NOT done (a per-ply B-rep / `ply_solid` recipe node still needs the kernel). `add_core` (chamfered region, linear ramp from the edge, `afterPly`
or the lower half of the stack; `core_sample` lists it and lifts the plies above; `laminate_mass` adds its mass; the analysis commands refuse points over a core with
`CMP_CORE_UNSUPPORTED`; the core is not meshed in `create_ply_solids`; `delete_ply` / `reorder_plies` do not renumber `afterOrder`). `mass_properties` delegates a composite
part id to `laminate_mass`. `create_lamina_material` takes `stressUnit` (Pa, kPa, MPa, GPa, psi, ksi, Msi) and stores MPa. Not done: parameter expressions in notation.

**05 FEA.** `compute_margins` now gives ply-failure rows for composite shells (05 TECHNICAL_SPEC, "Ply-failure margins of composite shells").
**M5 AP242 composite stays deferred** (needs the AERO-4 STEP infrastructure). Tests: `tests/unit/aero/composites/{drapeNet,drape,meshing,shopData2,cores,cutsAndUnits}.test.ts`,
golden plans `composites_hemisphere_drape` and `composites_sandwich_shop_data`.

### 13.4 SOLVER-VERIFY (2026-10-20)

- **Composite shells in CalculiX 2.21** (05 deck, `*SHELL SECTION, COMPOSITE` on S8R): a [90/0/0/90] strip of this pack's lamina form runs and matches
  CLT at mid span within 0.5 % (top-fibre stresses in the GLOBAL frame, one expanded node layer per ply): the ply-failure margins of 05 read the
  outer plies correctly (`server/tests/feaShellSolve.test.ts`, 05 §13 SOLVER-VERIFY).
- **Live-OCC cone (face-query path of `create_composite_part`)**: verified on the MSVC-built sidecar (2026-10-21, KRN-MSVC). The conical face of a
  revolved frustum (r 100 -> 50 over 150 mm) comes back from `faceDetails` as `cone` with area 74509.412 = pi (r1 + r2) s exactly, and picking it
  through `faceQuery.distance` gives a `cone` surface with semi-angle atan(50/150) (`server/tests/nativeCompositeAp242.test.ts`).

### 13.5 AERO-5: exact ply solids and their STEP (2026-10-20, branch `feat/step-sheets`)

`create_ply_solids` keeps its closed triangle mesh (display, `export_stl`, fallback) and now also stores the exact construction of each solid as
`stepSlab: { op: 'faceSlab', ... }` (a field of the mesh entity beside `brep`, which stays absent) when the tool face is a plane, cylinder, cone or `nurbs_surface` sheet and the part has no core (a core makes the
underside height vary; each region is split where the plies below stop, so otherwise it is one height, checked at every vertex). The sphere cap has
no exact parametrization here and stays mesh only. The command reports `data.exactSolids` and, per solid, `exact`.

**Recipe (`packages/domain-aero/src/composites/plySlab.ts`).** The face of the tool surface bounded by the region's chart polygon (outer + holes),
lifted along the tool normal (towards the laminate side) from `from` = the stack below to `to` = `from` + the cured thickness. The polygon is
mapped to surface parameters: plane `(x, y)`; cylinder `(x / r, y)` (azimuth, axial: a straight chart edge is exactly a straight parameter edge);
cone `(-theta / sin a, rho)` with polar edges cut into 24 pieces (the slab then sews to a valid solid; the cone case below agrees with its triangle solid to 1.7e-4); NURBS `(u0 + x / scale0, v0 + y / scale1)`. Sewing tolerance = min(1e-5 max(1, extent), thickness / 50).

**Kernel (`solver/crates/llull-kernel-occt/cpp/surfaces.cxx`, capability `faceSlab`).** Base face and lifted face over the same loops, one ruled
wall (`BRepFill::Face`) per loop edge, `BRepBuilderAPI_Sewing`, `MakeSolid`, `ShapeFix_Solid`. `BRepOffsetAPI_MakeThickSolid` and
`BRepExtrema_DistShapeShape` are not used (they crash the MinGW build, SV1). The lifted surface stays analytic: plane moved, cylinder radius + d,
cone with apex moved by d / sin a and v shifted by d cot a; a B-spline becomes a `Geom_OffsetSurface` (STEP carries it as an OFFSET_SURFACE of the basis, checked in
the test; for a cone `Geom_OffsetSurface` raised "infinite parameters", hence the analytic form). A full-turn periodic face has two
coincident boundary edges: their walls are not built and sewing glues the seam. The sign of the lift comes from the reference direction at the
first loop vertex.

**Measured (`server/tests/nativeKernelSheets.test.ts`, 0.25 mm woven ply, `analyze` valid, STEP re-import volume equals the exact one):**

| Tool face | Exact volume | Reference | Triangle solid |
| --- | --- | --- | --- |
| plane, polygon 160 x 80 | 3200 (1e-16) | area x t = 3200 | 3200 |
| cylinder r 50, h 200, full turn (seam) | 15747.233167 | A t (1 + t / 2r) = 15747.233176 (6e-10) | 15738.84 (5.3e-4 low) |
| cylinder r 50, partial 140 x 140 | 4912.249999992 | 4912.25 (2e-12) | 4909.65 |
| cone r 100 / h 100, patch away from the apex | 300.4129 | triangle solid 300.3629 (1.7e-4) | 300.3629 |
| NURBS sphere patch R 100, polar 30..90 | 3409.38305 | closed form 3409.38308 (8e-9) | 3408.09 (3.8e-4 low) |

The offset adds the curvature term (t / 2r on the cylinder), so "area x thickness" is the first-order value; the plane case is exactly area x
thickness. The STEP written by `export_step_ap242` holds one `MANIFOLD_SOLID_BREP` per ply solid named "<ply> piece <n>" (entity names become
product names as for any solid).

**Only the STEP export reads the slab (review fix).** `stepSlab` is deliberately not `brep`: a `brep` makes the solid an exact operand of booleans, blends,
fillets, holes, recognition and face queries, and the native kernel reports every op supported, so a refused slab would have broken operations that
work from the triangles. Every command except `export_step_ap242` keeps using `mesh`. The export builds the slab placed like the entity (`place` with
its position / rotation, so a moved ply solid stays exact), and writes the triangles instead when the kernel lacks the op (Manifold) or refuses the slab;
`data.faceted` and the summary list those solids. A document holding an instance of a ply solid goes through the assembly path, which writes the
triangles. The sidecar now also refuses an invalid or inside-out slab, a lift through a singular point (pole / apex, cone loop reaching v <= 0), and
malformed surface / loop lists (validated in `shapeRecipe.ts`, `nodes.rs` and the C++ casts: counts must be integers in range, exactly one outer loop). Not done: ply solids over a core (variable underside), the sphere cap,
AP242 composite (M5: done, see 13.6), regeneration of the solids when plies change (they remain a snapshot).
Tests: `tests/unit/aero/composites/plySlab.test.ts` (recipe content per surface type, stacking, no recipe on sphere / core, validation, export
fallback), `server/tests/nativeKernelSheets.test.ts` (the table above), `features.rs` `slabs_over_plane_cylinder_cone_and_b_spline_faces_have_the_exact_volume`.

### 13.6 M5: AP242 composite export and import (2026-10-20, branch `feat/cmp-ap242`)

Commands (plugin `composites`, toolset `manufacturing`): `export_composite_ap242`, `import_composite_ap242`. Code: `packages/domain-aero/src/composites/ap242/`
(`standard.ts` the CAx-IF structure writer, `standardReader.ts` its checker-reader, `standardCheck.ts`, `writer.ts` / `reader.ts` the llull records, `emit.ts`,
`validation.ts`, `rebuild.ts`, `part21.ts`, `exportCommand.ts`, `importCommand.ts`). This closes the last open item of AERO-5 (§13.5 "AP242 composite (M5)").

**Sources (sources.md S41 to S43, retrieved 2026-10-20).** The CAx-IF Recommended Practices for Composite Materials **v4.4 (2025-12-03, Final)**, the
Composite Structure Validation Properties practice **Release 1.0 (2026-06-23)** and the AP242 ed4 MIM long form EXPRESS schema were downloaded and read (an
earlier version of this section said they could not be checked offline: that was a limit of the first session, not of the material). The figures of the
composites practice are raster images and could not be read here; every entity chain below comes from its text, from the Part 21 examples of the validation
practice and from the schema. **No CAx-IF composite test file is downloadable** (the test-round page lists test-suite PDFs only), so there is no third-party
reference file; the reference material is the practice's own examples (`validation/cax-if-rp-examples.p21`).

**Two layers in one file.**

1. *Explicit.* The tool solid and, when `create_ply_solids` made them, the ply solids ("<ply> piece <n>"; exact `faceSlab` B-reps where the kernel builds the slab, §13.5,
   triangle B-reps otherwise) through `export_step_ap242` (flat, named products, 04 XCH geometric validation properties, self-check). No change to the XDE path.
2. *Implicit.* OCCT 7.9.2 XCAF has no composite entities, so the records are appended to the writer's text in TypeScript (`appendComposite`; pure, deterministic, existing
   records untouched, new ids after the highest one, the practice's identification string `CAx-IF Rec.Pracs.---Composite Materials---4.3---2025-10-02` added to
   FILE_DESCRIPTION). (a) The **CAx-IF structure** (`standard.ts`); (b) llull's own lossless records, encoding `llull-composite-2` (`writer.ts`), as property records of the tool
   product: part frame (tool surface, outline, rules), chart polygons, lamina records, per-ply area, thickness, mass. The first encoding `llull-composite-1` (llull records
   only) is still read. Import reads (b) for the data and checks (a) against it.

**What (a) writes** (names and attribute lists are the AP242 ed4 MIM's; "RP" = composites practice v4.4, "VP" = validation practice 1.0):

| Entity | Written as | Source |
| --- | --- | --- |
| `PRODUCT` + `PRODUCT_DEFINITION_FORMATION` + `PRODUCT_DEFINITION` of the laminate part, `PRODUCT_RELATED_PRODUCT_CATEGORY` `'part'` and `'ply_laminate'` | one product `<part> laminate` | RP 3.1.2.8 |
| `PLY_LAMINATE_TABLE` (id = part name) and `MAKE_FROM_USAGE_OPTION` part -> table | the table shares the laminate's formation | RP 3.1.1.1 |
| `PLY_LAMINATE_SEQUENCE_DEFINITION` chain | consecutive plies with the same `sequence` label share a sequence; table -> seq 1 -> seq 2 ... by `NEXT_ASSEMBLY_USAGE_OCCURRENCE` | RP 3.1.1.1 |
| ply products (`PRODUCT_RELATED_PRODUCT_CATEGORY` `'ply'`) | each sequence -> ply by `NEXT_ASSEMBLY_USAGE_OCCURRENCE` | RP 3.1.2.1 |
| ply pieces | the explicit solids (products of the file) each related to its ply by its own `NEXT_ASSEMBLY_USAGE_OCCURRENCE` (reference designator = piece number). Deviation: RP 3.1.2.1 chains the pieces (ply -> piece 1 -> piece 2); one relationship per piece keeps every piece directly under its ply (so every usage is stripped for OpenCascade, below) and keeps the order | RP 3.1.2.1 |
| stock material product per lamina record (`'filament_assembly'` UD, `'woven_assembly'` woven, `'stock_core'` cores) | ply -> material by `MAKE_FROM_USAGE_OPTION` (the RP says `material_designation` is not recommended, so it is not used) | RP 3.1.2.1, 3.1.3 |
| `REINFORCEMENT_ORIENTATION_BASIS` per rosette with a `cartesian_11` member (complex `AXIS2_PLACEMENT_3D` + `CARTESIAN_11` + `GEOMETRIC_REPRESENTATION_ITEM` + `PLACEMENT` + `REPRESENTATION_ITEM`; `polar_11` for a radial rosette) and one `PROPERTY_DEFINITION('basis')` on the table per rosette | origin, 0-degree axis, normal | RP 3.1.1, 3.1.2.2, mapping note |
| `PLY_ORIENTATION_ANGLE` (rep_1 basis, rep_2 `PLY_ANGLE_REPRESENTATION` with one `PLANE_ANGLE_MEASURE` in degrees) and a `PROPERTY_DEFINITION('orientation')` on the ply | angle measured from the ply's own rosette | RP 3.1.2.2 |
| ply thickness | `PROPERTY_DEFINITION('thickness')` -> `REPRESENTATION` with one `LENGTH_MEASURE` item | RP 3.1.2.1 (the property name is mine: the figure is not readable) |
| base surface of the table | `PRODUCT_DEFINITION_SHAPE` + `SHAPE_ASPECT('base_surface')` + `SHAPE_REPRESENTATION` whose first item is the `PLANE` / `CYLINDRICAL_SURFACE` / `CONICAL_SURFACE` / `SPHERICAL_SURFACE` named `base_surface` and second a `DIRECTION('material side')`; not written for a NURBS tool | RP 3.1.1 |
| ply boundary | per ply a `GEOMETRIC_SET` of closed `POLYLINE`s through the polygon vertices mapped onto the tool surface, as `GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION` ("laid ply shape") and `SHAPE_REPRESENTATION` ("outer edge"), related by `SHAPE_REPRESENTATION_RELATIONSHIP`, each under a `SHAPE_ASPECT` of the ply's `PRODUCT_DEFINITION_SHAPE` | RP 3.1.2.3 |
| composite validation properties (`PROPERTY_DEFINITION('composite validation property', $, ...)`, representation name `''`, `INTEGER_REPRESENTATION_ITEM` with a REAL value) | part: `number of tables / sequences / plies / cores / materials / orientations / rosettes`, `total ply surface area`, `ordered list of orientation values`; table: the counts, `ordered sequences per laminate table` (`ROW_REPRESENTATION_ITEM` of `LIST_REPRESENTATION_ITEM`), `total ply surface area`; sequence: `number of plies`; ply: `curve length measure`, `number of ply pieces per ply`; rosette (on an `ITEM_IDENTIFIED_REPRESENTATION_USAGE`): `number of plies`, `total boundary curve length`; material: `total ply surface area` | VP 4.1 to 4.6 |

**Not written, and why.** Cores and processed cores, thickness / percentage laminate tables, smeared material, zones and core samples (`point_zone_shape`), "associated shape"
(nominal / manufacturing edge of part), flat pattern and projected ply shapes, courses and sectors, LLAI, `curve_11` / `cylindrical_11` rosettes (they need a guide curve:
translational, cylindrical and edge rosettes are written as `cartesian_11`, llull's method is kept in its own record), `user_defined_11`, a NURBS base surface, B-spline / arc
boundary curves (polylines through vertices are written, chords on curved faces), the `composite_sheet_representation` surface of a ply (the defining model holds the curves only),
and the validation properties `centre point of all contours / plies`, `total core volume`, `total ply volume`, `ordered list of orientation names`, `notional rosette centroid`,
`number of facets`, `guide curve ...` and the ply-level `volume measure / centre point / surface area measure` (the ply solids carry the 04 XCH geometric validation properties
instead). The property names `thickness` and `orientation` on a ply and the aspect names `base_surface` / `laid ply shape` / `outer edge` follow the text of the practice where it
gives names; where only a figure shows them they are my reading.

**What was checked against what** (VC-CMP-19, partly met: structural conformance and form, not interoperability):

1. *AP242 ed4 MIM long form (S43)*: `tests/helpers/expressSchema.ts` reads the EXPRESS and checks every Part 21 record for a known entity, the schema's attribute count
   (supertype attributes first; partial entities of complex instances against their own), `$` only on OPTIONAL attributes, aggregates where the schema has aggregates, and that
   every `#n` reference points at an instance of the attribute's type or a subtype (SELECT and alias types resolved). Result with the live native kernel
   (`server/tests/nativeCompositeAp242.test.ts`, `LLULL_AP242_MIM` set): **every record of the exported panel file, OpenCascade's base records and the 345 composite records, 1117 to 1837
   records depending on the run, 0 violations**; unit exports (a fake XDE base; only the appended records) of a plane, cylinder, cone and sphere part: 0 violations
   (`ap242Schema.test.ts`); the checker is shown to flag a missing argument, a `$` on a mandatory attribute and a reference of the wrong entity type. **Not evaluated**: WHERE rules,
   UNIQUE rules, derived and redeclared attributes, global rules, literal ranges (for example `make_from_usage_option` WR1 is not run), and the ISO 10303-1770 / -1771 / -1772 mapping
   tables (not downloaded).
2. *The practice's own examples (S42)*: `validation/cax-if-rp-examples.p21` holds the Part 21 examples of VP 4.1 to 4.5. `ap242RpExamples.test.ts` checks that every entity that appears there and
   that llull writes is written with the same number of attributes, that every validation item name of the examples that llull writes is the practice's name, and (with the schema) that the examples' own
   records have known entities and the schema's attribute counts. Also compared by eye: `INTEGER_REPRESENTATION_ITEM` with a REAL value, `ROW_REPRESENTATION_ITEM` of `LIST_REPRESENTATION_ITEM`,
   `ITEM_IDENTIFIED_REPRESENTATION_USAGE`, the complex rosette instance in alphabetical partial order.
3. *llull's own read-back*: `standardReader.ts` reads the structure back and `export_composite_ap242` refuses (`CMP_AP242_SELFCHECK_RED`) unless 56 and more comparisons (structure: table, ordered
   sequences and plies, per ply material / rosette / orientation angle / thickness / ply pieces; every validation property above recomputed from the plies and the tool surface) are green; on import
   the same comparisons run against the rebuilt plies (`data.validation`, bands green <= 1e-6, yellow <= 1e-3, red, not_checkable). Tampering is detected (number of plies, a ply angle, a
   sequence name, an orientation list: red; a renamed property: not checkable).
4. *Not done*: reading by another CAD system or by a CAx-IF checker, the CAx-IF composite test cases (none downloadable), reading composite files of other systems (refused,
   `CMP_AP242_NO_COMPOSITE`).

**OpenCascade finding.** OpenCascade's STEP reader (XDE) loses the ply solids when they hang by `NEXT_ASSEMBLY_USAGE_OCCURRENCE` below the shapeless ply products: reading the written file raw yields only the tool
product. `import_composite_ap242` therefore passes `import_step_exact` the text without the usages of the composite structure (`withoutCompositeUsages`, ids of other assemblies kept) and reads the
usages itself; a consumer built on OpenCascade that reads the raw file will see the tool solid only (the geometric validation properties and the solids are in the file).

**Import.** `import_composite_ap242` (kernel needed unless `importSolids` is false): `import_step_exact` on the text without the structural usages (solids named as in the file), then the part is built from the
recorded part frame (deviation from the task wording: not by re-running `create_composite_part`, because a sphere or NURBS tool does not re-import as a face that `faceNear` can re-resolve), rosettes and
lamina materials the document lacks (materials `basis: 'unknown'` with the original basis in `source`, so results from them are flagged unverified), plies in stacking order through the `add_ply`
helper (step-scoped ids), `syncOutlines`. Always `reviewRequired` (`composite_import_unverified`, plus `validation_<band>` when not green).

**Measured** (native kernel, Windows GNU toolchain, OCCT 7.9.2): flat panel 200 x 100 on a box, 3 plies (full 0, +45 polygon of another material, -45 polygon), exact slabs: 4 `MANIFOLD_SOLID_BREP`, 345 composite
records, mass 12.48, thickness 0.625; re-import gives the same plies (name, order, orientation, material, sequence, boundary polygons exactly), same outline and surface, every comparison green (56 and more, relative
difference 0), ply solid volumes 5000 / 1600 / 1200 within 3.3e-16 of area x thickness, all solids linked. Hemisphere R100, 2 draped plies, triangle ply solids (no exact slab on a sphere): same plies, drape settings and
sphere surface back, validation green, ply area 62349.90371 (written, 10 digits) against 62349.90371048 recomputed, file 11.9 MB.

**Not done.** The items under "Not written"; a CAx-IF conformance round (needs a second system or the CAx-IF test cases); import of other systems' composite files; regeneration of the ply solids when plies change (snapshot);
exact slabs on the sphere cap (the explicit solids there are triangle B-reps, hence the file size).

**Review fixes (same day).** Readers are linear (`lex.ts`: no backtracking regular expression on file content; a megabyte of digits, a megabyte of `#` in a string or of blanks reads in under a second, tested); references are scanned outside string literals and names are compared decoded (`#`, `'`, `\`, non-ASCII in tool, part and ply names round-trip; the file is written ASCII only, `\X2\` / `\X4\`, and `\X\hh`, `\S\c`, `\X2\`, `\X4\` are decoded, also by the 04 summary reader `lib/step21/decode.ts`). The imported data is validated with the plugin's `compositesErrors` (now also plane, cylinder and cone records) before it enters the document: a lamina without E1, nu12 out of range, a surface without radius, an unknown rosette method refuse with `CMP_AP242_MALFORMED` and paths; at most 10 000 plies and 50 000 vertices per polygon; the base64 size is checked before decoding. Import red findings: a ply solid the file lists that did not import under its name (`solids_unlinked`), a tool solid that did not import (`tool_not_imported`), a ply solid volume (from the import report) that differs from ply area x thickness (green to 1 %, yellow to 5 %, else red: the offset adds a curvature term, §13.5). A ply with several solids ("B piece 1.1", "B piece 1.2": the names `create_ply_solids` gives to the pieces of a split region) is exported with all of them (they were dropped before). Plies sharing a sequence label keep their stacking order by the usage reference designator. `data.notWritten.cores` counts cores, `reviewRequired` lists `cores_not_written` and `unverified_material_basis`. `import_composite_ap242` no longer declares `requiresKernel` (only `importSolids` needs it). Found on the way, not fixed (04 XCH / sidecar): the native reader answers null for any file with a non-ASCII product name (also files from `export_step_ap242`), and the OpenCascade writer does not escape backslashes in names, so a name that contains an escape-like sequence (`\X2\0041\X0\`) is misread.
