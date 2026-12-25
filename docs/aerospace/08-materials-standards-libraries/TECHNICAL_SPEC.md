# Gap 08 — Aerospace materials & standard parts — Technical spec

Gap id **MAT** · Status: specification (no implementation) · Written 2026-10-15
Functional: [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) · Validation: [validation/README.md](validation/README.md)

---

## 1. Current state in llull

| Area              | File(s)                                                                                                     | Today                                                                                                                                                                  | Limit for aerospace                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Material record   | `packages/core/src/model/types.ts` (`Material`, `MaterialFinish`, `CadDocument.materials`)                  | `{ name, density, color, metalness, roughness, finish? }`, keyed by name                                                                                               | No form/temper/spec/basis/provenance; density unit implicit                                 |
| Material commands | `packages/core/src/commands/document/materials.ts`                                                          | `create_material` (replace by name), `assign_material` (sets `BaseEntity.materialId`)                                                                                  | One scalar density; PBR mixed with physics                                                  |
| Mass              | `packages/core/src/commands/inspect/measureSolid.ts` (`mass_properties`), `inspect/solidVolume.ts`          | volume closed-form (primitives) / `exact` (OCC topology) / `mesh`; mass = V × density, `unit: 'g'` always; instance children resolve own → instance → fallback density | In an `in` document a density of 0.101 (lb/in³) would be reported as "g" — wrong unit label |
| Persistence       | `commands/persistence/guards.ts` `validateMaterialValue`, `serialization.ts` (`CURRENT_SCHEMA_VERSION = 2`) | validates density > 0, hex colour, PBR ranges                                                                                                                          | Unknown fields? must be extended + migrated                                                 |
| BOM               | `commands/assembly/billOfMaterials.ts`                                                                      | rows per `componentId` (count, perEntityKindCounts)                                                                                                                    | No part number, no standard part, no material lines                                         |
| Assemblies        | `commands/assembly/assemblies.ts` (`create_component`, `insert_instance`)                                   | `Component {id, name, entities, order}`; `InstanceEntity.componentId`                                                                                                  | Usable as the fastener-instance mechanism                                                   |
| Kernel            | `packages/core/src/geometry/kernel.ts` (`GeometryKernel.evaluate/tessellate/topology/exportStep`), KI5      | Recipes with `boolean` nodes; OCC exact                                                                                                                                | Hole cut for fastener stack = boolean difference recipe (exists)                            |
| Toolsets          | `packages/mcp/src/toolsets.ts`                                                                              | `create_material assign_material` in `3d`; `mass_properties` in `measure`; `bill_of_materials` in `assembly`                                                           | No `materials`/`fasteners` toolset                                                          |
| Domain plugins    | `src/app/plugins.ts` installs building / industrial / civil from `@aec`                                     | `steel/profiles.ts` is a precedent for a catalogue in a plugin                                                                                                         | No aerospace plugin                                                                         |

## 2. Target architecture

### 2.1 Layer placement (laws L1–L10)

| Concern                                                                                                                                                           | Layer                                                                                                                                                                                     | Why                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Unit conversion (exact constants, dimension algebra for density/stress/temperature)                                                                               | `packages/core/src/lib/quantity.ts` (pure leaf)                                                                                                                                           | Pure helper used by core and plugins                                                                           |
| Material record envelope (`MaterialRecord`, `PropertyValue`, `Provenance`, `Basis`, markings)                                                                     | `packages/core/src/model/material.ts`                                                                                                                                                     | Materials are core document data (already in `CadDocument`); gap 06 composite records extend the same envelope |
| Material commands (`create_material` v2, `set_material_property`, `import_material_library`, `get_material`, `get_material_allowable`, `diff_material_libraries`) | `packages/core/src/commands/document/` (new files, registered in `document/catalog.ts`)                                                                                                   | Generic CAD capability, not aerospace-only                                                                     |
| `mass_properties` unit-awareness                                                                                                                                  | `commands/inspect/measureSolid.ts`                                                                                                                                                        | Fix in place                                                                                                   |
| Private library access                                                                                                                                            | Injected port `ctx.libraries: MaterialLibraryProvider` (type in `commands/types.ts`), implemented in `server/` (desktop reads `~/.llull/libraries/`) and in `src/ui` (browser: IndexedDB) | Core cannot touch fs/DOM (L2); same pattern as `ctx.kernel` (L9)                                               |
| Fastener catalogue model, selection, stack insertion, rows, joint hook                                                                                            | **New plugin package `packages/domain-aero/`** (`@aero`), plugin `aeroFasteners` (`toolset: 'fasteners'`)                                                                                 | Domain capability ⇒ plugin (L10); core never imports it                                                        |
| BOM standard-part / material rows                                                                                                                                 | `commands/assembly/billOfMaterials.ts` reads optional `Component.partRef` + `materials` (generic, no aero knowledge)                                                                      | BOM is core; plugin only fills `partRef`                                                                       |
| Export-control / licence gating                                                                                                                                   | Core: marking propagation + `exportGate()` pure check; `server/` + `@mcp` enforce on share/cloud paths                                                                                    | L6 thin server: it calls the same pure check                                                                   |
| Composition                                                                                                                                                       | `src/app/plugins.ts` adds `installPlugin(aeroFastenersPlugin)`                                                                                                                            | Composition root only                                                                                          |

Dependency: `@aero → @core` only (same as `@aec`). Needs `tsconfig.base.json` alias `@aero/*`, dependency-cruiser
rule clone of `domain-aec`, knip workspace entry.

### 2.2 Technical requirements

| Id        | Pri    | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR                   |
| --------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| TR-MAT-01 | MUST   | `lib/quantity.ts`: parse/convert units with exact factors; dimension check; rel error ≤ 1e-12                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | FR-MAT-02            |
| TR-MAT-02 | MUST   | `mass_properties` returns `mass`, `massUnit`, `densityQuantity`, `densitySource`; legacy `unit:'g'` field kept when massUnit = g                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | FR-MAT-05            |
| TR-MAT-10 | MUST   | Density resolution order: record preferred density → legacy `Material.density` (g/(doc unit)³) → `density` param; the source used is reported. An `unresolved` private record stops the chain (mass `available:false`, TR-MAT-16), never a fallback. Implemented **once** as `resolveDensity(doc, entity, fallback)` in core `geometry/` returning `{ kgPerM3, perDocUnit³, source, defaulted, unverified }`; it replaces the inline copies in `inspect/measureSolid.ts` and (after the dynamics merge) `dynamics/simulationModel.ts`, whose `add_rigid_body.density` (kg/m³) and steel 7850 kg/m³ default become an explicit `fallback` reported as `densitySource: 'default:steel'`, `defaulted: true` (AF-31) | FR-MAT-05, FR-MAT-23 |
| TR-MAT-11 | MUST   | `MaterialRecord` / `PropertyValue` / `Provenance` types (§3.1) with zod schemas; one `preferred` per key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-MAT-01/03/04      |
| TR-MAT-12 | MUST   | `get_material_allowable` exact-key match; no basis substitution; `forCertification` refuses `superseded`, `typical`, `supplier_unstated`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-MAT-06            |
| TR-MAT-13 | SHOULD | Temperature tables: linear interpolation, no extrapolation, `percentOfRT` mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | FR-MAT-07            |
| TR-MAT-14 | MUST   | Persistence v3 + migration 2→3; legacy materials unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | FR-MAT-23            |
| TR-MAT-15 | SHOULD | `diff_material_libraries` keyed by `(material.id, PropertyValue.id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | FR-MAT-24            |
| TR-MAT-16 | MUST   | Private-library resolution is the host-dispatched session command `resolve_material_libraries` after `load_document` (§3.2); exact sha256 match only; otherwise records stay `unresolved` with the last snapshot hash and value queries return `available:false`                                                                                                                                                                                                                                                                                                                                                                                                                                                 | FR-MAT-08, FR-MAT-21 |
| TR-MAT-20 | MUST   | `FastenerFamily` model with part-number grammar; integer sixteenths/32nds arithmetic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | FR-MAT-11            |
| TR-MAT-21 | MUST   | `select_fastener` algorithm §5.2 (grip modes, washer shim ≤ 1/8 in, protrusion ≥ 1 pitch)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | FR-MAT-12/13/14      |
| TR-MAT-22 | MUST   | `insert_fastener_stack`: one FeatureStep; boolean cut via `ctx.kernel`; component per part number; derivation guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-MAT-15            |
| TR-MAT-23 | MUST   | `Component.partRef` + BOM `standardParts` / `materials` sections, backward-compatible `rows`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | FR-MAT-16            |
| TR-MAT-24 | SHOULD | Geometry from catalogue dims; unknown dims ⇒ `representative`, excluded from mass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | FR-MAT-17            |
| TR-MAT-25 | SHOULD | `insert_fastener_row` pitch/edge checks; batched boolean                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | FR-MAT-18            |
| TR-MAT-26 | SHOULD | Catalogue files loaded at runtime (no code per family)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | FR-MAT-19            |
| TR-MAT-30 | MUST   | Licence + export marking on libraries/records; document marking = most restrictive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | FR-MAT-09            |
| TR-MAT-31 | MUST   | Values of `storage:'private'` libraries never serialized (save, snapshot, live-sync log, export_code)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | FR-MAT-08, FR-MAT-21 |
| TR-MAT-32 | MUST   | MCP responses redact private-licensed values for non-local clients; `exportGate()` enforced in server for share/cloud                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | FR-MAT-09            |
| TR-MAT-40 | MUST   | Seed library = public-domain values only, each with primary locator                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | FR-MAT-10            |
| TR-MAT-41 | MUST   | `sources.lock.json` pins primary PDFs by sha256; CI check that every seed value's `sourceId` is locked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | FR-MAT-04, FR-MAT-10 |
| TR-MAT-50 | MUST   | `unverified` = basis ∈ {typical, supplier_unstated, unspecified} or provenance `legacy` or source status not verified; it is carried as `unverified` + `unverifiedReasons[]` by every derived result (mass, BOM material rows, allowables, gap 05 `FeaMaterialView` and margins, joint capacity); `check_materials` reports `MAT_VALUE_UNVERIFIED`                                                                                                                                                                                                                                                                                                                                                               | FR-MAT-25            |
| TR-MAT-51 | MUST   | Human-gated acts (export of marked content, lowering a marking, certification acceptance) need a human confirmation token from the desktop app (gap 09 signing port); CLI/MCP agent callers get `MAT_HUMAN_GATE`; `reviewRequired: true` on every allowable                                                                                                                                                                                                                                                                                                                                                                                                                                                      | FR-MAT-29, FR-MAT-30 |

### 2.3 Kernel needs

- Hole cut: `boolean` recipe node `{ op: 'boolean', boolean: 'subtract', a: plate, b: cylinder }` already exists (KI5). OCC exact; Manifold
  mesh fallback acceptable for preview (`supports('boolean')` true on both).
- Fastener solids: revolve of a 2D half-profile (a `revolve_profile` solid, entering recipes as a `solid` leaf) or primitive composition
  (cylinder shank + head). Generated once per part number into a `Component`; instances reuse it (KI5 cache
  keys by `recipeKey`, so N instances cost one evaluation).
- Stack thickness measurement along an axis: ray–solid intersection. MVP: analytic for boxes/cylinders and
  `topology()`-based face-plane intersection for exact solids; V1: `GeometryKernel.intersectLine?(handle, origin,
dir)` optional method (new, `supports`-gated) → list of entry/exit parameters (OCC `IntCurvesFace_ShapeIntersector`
  / `BRepIntCurveSurface_Inter`).

## 3. Data model

### 3.1 Material record (core, `model/material.ts`)

```ts
export type Basis = 'A' | 'B' | 'S' | 'typical' | 'supplier_unstated' | 'company' | 'unspecified';
export type GrainDirection = 'L' | 'LT' | 'ST' | 'isotropic';
export type LicenceFlag = 'public-domain-us-gov' | 'licensed-no-redistribution' | 'company-proprietary' | 'vendor-catalogue' | 'legacy';
export type ExportMarking =
  | { readonly regime: 'none' }
  | { readonly regime: 'EAR99' }
  | { readonly regime: 'EAR'; readonly eccn: string }
  | { readonly regime: 'ITAR'; readonly category?: string };

export interface Provenance {
  readonly sourceId: string; // key into MaterialLibrary.sources
  readonly locator?: string; // "Table 3.2.3.0(b1)", "Fig. 3.2.3.1.1(a)"
  readonly accessed?: string; // ISO date
  readonly note?: string;
}
export interface Quantity {
  readonly value: number;
  readonly unit: string;
} // unit grammar: lib/quantity.ts
export interface PropertyValue {
  readonly id: string; // stable within the material, e.g. "Ftu.L.A.t0.020-0.128"
  readonly property: MaterialPropertyName; // 'density' | 'E' | 'Ec' | 'G' | 'nu' | 'Ftu' | 'Fty' | 'Fcy' | 'Fsu' | 'Fbru' | 'Fbry' | 'elongation' | 'cte' | 'k' | 'cp'
  readonly quantity: Quantity;
  readonly basis: Basis;
  readonly direction?: GrainDirection;
  readonly thickness?: { readonly min: number; readonly max: number; readonly unit: string };
  readonly edOverD?: number; // bearing e/D (1.5 | 2.0)
  readonly temperature?: TemperatureDependence; // absent = room temperature
  readonly provenance: Provenance;
  readonly preferred?: true; // at most one preferred per (property, direction, basis, thickness, edOverD)
}
export interface TemperatureDependence {
  readonly mode: 'absolute' | 'percentOfRT';
  readonly exposureHours?: number;
  readonly points: ReadonlyArray<readonly [tempValue: number, value: number]>; // strictly increasing T
  readonly temperatureUnit: 'degF' | 'degC' | 'K';
}
export interface MaterialRecord {
  readonly id: string; // "aa7075_t6_sheet"
  readonly name: string; // display
  readonly designation: string;
  readonly temper?: string;
  readonly productForm?: string;
  readonly specs: ReadonlyArray<{ readonly body: string; readonly id: string; readonly revision?: string }>;
  readonly properties: ReadonlyArray<PropertyValue>;
  readonly licence: LicenceFlag;
  readonly exportMarking: ExportMarking;
  readonly superseded?: { readonly by: string; readonly note: string }; // MIL-HDBK-5J → MMPDS
  readonly libraryRef?: { readonly libraryId: string; readonly version: string; readonly sha256: string };
}
```

`Material` (existing) becomes the **render + legacy** view: `CadDocument.materials[name]` keeps
`{name, density, color, metalness, roughness, finish?}` and gains optional `recordId?: string` linking to
`CadDocument.materialRecords[recordId]` (new optional section). Density resolution order for mass
(TR-MAT-10): record preferred density → legacy `density` (interpreted g/(doc unit)³) → `mass_properties` param.

### 3.2 Library (import/export unit)

```ts
export interface MaterialLibrary {
  readonly format: 'llull-material-library';
  readonly schemaVersion: 1;
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly licence: LicenceFlag;
  readonly exportMarking: ExportMarking;
  readonly storage: 'embedded' | 'private';
  readonly sources: Record<string, { citation: string; url?: string; edition?: string; sha256?: string; accessed?: string }>;
  readonly materials: ReadonlyArray<MaterialRecord>;
}
```

Document stores `materialLibraries: Record<libraryId, { version, sha256, storage, licence, exportMarking, title }>`.
`storage: 'private'` ⇒ `materialRecords` entries from it are **not serialized**. The saved document keeps, per
private library, `{ libraryId, version, sha256 }` (the hash of the library snapshot last resolved) and per record only
`{ id, libraryRef }`.

**Resolution step (TR-MAT-16).** Persistence stays pure and port-free (`load_document` and `DocumentExtension.restore` get no
`ctx`). Private values are filled by a separate mutating command `resolve_material_libraries {}` that reads the injected port
`ctx.libraries.get(libraryId, version, sha256)`:

1. The host (`server/` for CLI and desktop, `src/ui` for the browser) dispatches it right after every `load_document`, and the
   UI offers it again after a library file is registered (`register_material_library file=…`).
2. For each `libraryRef` whose provider snapshot has the **same sha256**, it fills the records. It is a session command: it is
   not appended to `featureHistory` (today `execute` exempts only `readOnly` and `metaHistory` commands from the
   step append, so this needs a new `session` annotation, OQ-MAT-09) and it is never serialized (TR-MAT-31), so undo/redo and replay never carry private values.
3. Provider missing, library missing, or **different sha256** ⇒ the record stays a stub `{ id, libraryRef, unresolved: true,
reason: 'provider missing' | 'library missing' | 'hash mismatch' }`. It keeps the last snapshot hash; values are **never**
   silently replaced by another version or by the legacy density.

**Replay without the provider.** `replay_history` re-runs steps against the stubs: mutating steps that need a private value
(for example `assign_material` of an unresolved record) still apply their structural effect, while every query that needs the
value (`mass_properties`, `get_material_allowable`, `select_fastener` material checks) returns `available: false` with the
reason, never a number. Once the provider appears with the recorded hash, `resolve_material_libraries` restores the same values,
so a replay is value-identical; with a new hash the user must run `import_material_library` for the new version explicitly
(a recorded, diffable step, TR-MAT-15).

### 3.3 Fastener catalogue (plugin `@aero`, `fasteners/catalogModel.ts`)

```ts
export interface FastenerFamily {
  readonly id: string; // "NAS6203-6220"
  readonly kind: 'bolt' | 'hi_lok_pin' | 'solid_rivet' | 'blind_rivet' | 'lockbolt' | 'nut' | 'washer' | 'collar' | 'insert';
  readonly standard: { body: string; id: string; revision?: string };
  readonly partNumber: PartNumberGrammar; // ordered fields: literal | code(table) | int(scale, unit)
  readonly gripIncrement?: Quantity; // 0.0625 in
  readonly gripMode?: 'min_grip_ge_stack' | 'max_grip_range'; // NAS bolts vs Hi-Lok
  readonly lengthRule?:
    | { readonly kind: 'grip_plus_thread' }
    | { readonly kind: 'stack_plus_k_d'; readonly k: number; readonly round: 'up' | 'nearest'; readonly step: Quantity };
  readonly sizes: ReadonlyArray<FastenerSize>;
  readonly availableGripDash?: { readonly min: number; readonly max: number }; // per family or per size
  readonly licence: LicenceFlag;
  readonly provenance: Provenance;
}
export interface FastenerSize {
  readonly dash: string;
  readonly nominalDiameter: Quantity;
  readonly thread?: string;
  readonly threadsPerInch?: number;
  readonly threadLength?: Quantity; // grip_plus_thread
  readonly dims: Record<string, { min?: number; max?: number; nominal?: number; unit: string; provenance: Provenance }>; // headDiameter, headHeight, acrossFlats, height, od, id, thickness …
  readonly holeDiameter?: { min: number; max: number; unit: string; provenance: Provenance }; // close-tolerance hole (V1, from catalogue)
}
```

Catalogues are plugin document data: `CadDocument.aero?.fastenerCatalogs: Record<familyId, FastenerFamily>` via
`DocumentExtension` (validate / restore), plus private catalogues through the same `ctx.libraries` port
(`kind: 'fastener-catalog'`).

### 3.4 Fastener stack (plugin document data)

```ts
export interface FastenerStack {
  readonly id: string; // step-scoped "fst-<step>.<k>" (L8)
  readonly axis: { origin: Vec3; direction: Vec3 };
  readonly layers: ReadonlyArray<{ entityId: string; thickness: number }>; // measured stack, document units
  readonly fastener: { family: string; partNumber: string; instanceId: string };
  readonly washers: ReadonlyArray<{ partNumber: string; instanceId: string; side: 'head' | 'nut' }>;
  readonly nut?: { partNumber: string; instanceId: string };
  readonly holeStepRef: string; // FeatureStep id of the boolean cut
  readonly checks: SelectionChecks; // gap, washerTotal, protrusion, edge/pitch results
}
```

Components get optional `partRef?: { family: string; partNumber: string; description?: string; unitMass?: Quantity }`
(core type, generic) so `bill_of_materials` can group by part number without importing the plugin.

### 3.5 Document version / migration

- `CURRENT_SCHEMA_VERSION` 2 → **3**. Reader accepts 1, 2, 3. Migration 2→3: each legacy `Material` stays as is
  (no `recordId`); new optional sections `materialRecords`, `materialLibraries`, `aero` absent ⇒ empty.
- `validateMaterialValue` accepts optional `recordId` (string, must reference an existing record or a declared
  private library stub). New `validateMaterialRecord` checks: units parse; `basis` enum; `preferred` uniqueness;
  temperature points strictly increasing; licence/marking enums.
- Saved v3 files never contain values of `storage: 'private'` libraries (TR-MAT-31; fuzz VC-MAT-14).

## 4. Commands

All pure (`(doc, params, ctx) → CommandResult`), zod `params`, `snake_case`. Query commands carry
`annotations: { readOnly: true }` and return `data`. Mutating ones append a FeatureStep.

### 4.1 Core — materials (`commands/document/`)

| Command                                           | Kind                                                          | Params sketch                                                                                                                                           | Tags                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_material` (extended, backward compatible) | mutating                                                      | existing + `density?: number` OR `densityQuantity?: {value, unit}`; `recordId?`                                                                         | `@affects materials[name]` `@invariant legacy call ⇒ identical output to today` `@failure unit not a density ⇒ no-op`                                                                                                                                                                          |
| `define_material_record`                          | mutating                                                      | `{ id, name, designation, temper?, productForm?, specs[], licence, exportMarking }`                                                                     | `@affects materialRecords[id]` `@failure duplicate id without replace:true ⇒ no-op`                                                                                                                                                                                                            |
| `set_material_property`                           | mutating                                                      | `{ material, property, value, unit, basis, direction?, thickness?, edOverD?, temperature?, source: {citation, locator?, accessed?, url?}, preferred? }` | `@affects materialRecords[m].properties` `@invariant one preferred per key` `@failure unit dimension mismatch (e.g. MPa for density) / basis missing ⇒ no-op`                                                                                                                                  |
| `import_material_library`                         | mutating                                                      | `{ library: MaterialLibrary } \| { libraryId, version, sha256 }` (private: resolved via `ctx.libraries`)                                                | `@affects materialLibraries, materialRecords (embedded only)` `@failure hash mismatch / schema error / licence=licensed-no-redistribution with storage=embedded and no override ⇒ no-op`                                                                                                       |
| `delete_material_library`                         | mutating                                                      | `{ libraryId }`                                                                                                                                         | `@failure records still assigned ⇒ no-op listing entities`                                                                                                                                                                                                                                     |
| `resolve_material_libraries`                      | mutating, session (not in `featureHistory`, never serialized) | `{}` (uses `ctx.libraries`)                                                                                                                             | `@affects materialRecords of private libraries` `@invariant fills only on exact sha256 match; never changes a value of an embedded record` `@failure provider/library missing or hash mismatch ⇒ records stay unresolved with reason` (§3.2, TR-MAT-16)                                        |
| `assign_material` (extended)                      | mutating                                                      | existing; `materialName` may be a record id (auto-creates render view)                                                                                  | unchanged invariants                                                                                                                                                                                                                                                                           |
| `get_material`                                    | query                                                         | `{ material }`                                                                                                                                          | returns record + resolved preferred values + markings                                                                                                                                                                                                                                          |
| `get_material_allowable`                          | query                                                         | `{ material, property, direction?, basis, thickness?: { value, unit }, temperature?: { value, unit }, edOverD?, forCertification?: boolean }`           | `@invariant never returns a different basis than requested; forCertification refuses superseded/typical` `@failure none matching ⇒ data.available=false + candidates[]` · every returned value carries `basis`, `provenance`, `unverified`, `reviewRequired: true` (TR-MAT-50/51)              |
| `diff_material_libraries`                         | query                                                         | `{ a: {libraryId, version}, b: {...} }`                                                                                                                 | returns changed/added/removed PropertyValues                                                                                                                                                                                                                                                   |
| `mass_properties` (fixed)                         | query                                                         | unchanged + `massUnit?: 'g'\|'kg'\|'lb'`                                                                                                                | `@invariant mass unit correct for doc units & density unit`; data adds `massG`, `massKg`, `massLb`, `densitySource` (record, property id, basis, provenance), `densityQuantity`, `unverified`, `unverifiedReasons[]` (TR-MAT-50)                                                               |
| `convert_quantity`                                | query                                                         | `{ value, from, to }` (unit strings of `lib/quantity.ts`)                                                                                               | returns `{ value, unit, factor }`; `@failure MAT_UNIT_INVALID / MAT_UNIT_DIMENSION`                                                                                                                                                                                                            |
| `check_materials`                                 | query                                                         | `{ entityIds? }`                                                                                                                                        | read-only readiness check (AF-20): `data { status, items: [{ code, severity, ids[], message, remediation }] }` over unverified values in use, superseded sources, unresolved libraries, preferred conflicts, representative fastener geometry, regrip needed, markings and pending human gates |
| ✱ `register_material_library`                     | transport (host, like `import_step`)                          | `{ file, storage: 'private'\|'embedded' }`                                                                                                              | copies a library file into the workstation store read by `ctx.libraries` (`~/.llull/libraries/`); returns `{ libraryId, version, sha256, licence, exportMarking }`; no document change                                                                                                         |

### 4.2 Plugin `@aero` — fasteners (toolset `fasteners`)

| Command                   | Kind                       | Params sketch                                                                                                                                                     | Tags                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `import_fastener_catalog` | mutating                   | `{ catalog: FastenerCatalogFile } \| { libraryId, version, sha256 }`                                                                                              | `@failure grammar invalid / unit errors / missing provenance ⇒ no-op`                                                                                                                                                                                                |
| `list_fastener_families`  | query                      | `{ kind? }`                                                                                                                                                       | families, sizes, licence                                                                                                                                                                                                                                             |
| `decode_part_number`      | query                      | `{ partNumber }`                                                                                                                                                  | fields (family, diameter, grip, material code); `@failure no grammar matches ⇒ data.matches=[]`                                                                                                                                                                      |
| `select_fastener`         | query                      | `{ family, diameterDash, stack?: { value, unit }, stackIds?: string[], axisPoint?, axis?, nut?, washer?, washerSide?: 'nut'\|'head', maxWasherTotal?: Quantity }` | `@invariant algorithm §5.2`; `@failure out of range / protrusion short / washer total > max ⇒ data.ok=false, reasons[]`                                                                                                                                              |
| `insert_fastener_stack`   | mutating, `requiresKernel` | `{ selection \| (select_fastener params), holeMode: 'cut_close_tolerance'\|'cut_clearance'\|'none', holeDiameter? }`                                              | `@affects plates (boolean cut), components (one per part number, created once), instances (fastener, washers, nut), aero.stacks` `@invariant one step; undo restores exactly; ids step-scoped` `@failure selection not ok ⇒ no-op (reasons)`; kernel missing ⇒ no-op |
| `insert_fastener_row`     | mutating, `requiresKernel` | `{ from: Vec3, to: Vec3 \| path, pitch \| count, edgeDistance?, ...select params, allowViolations?: boolean }`                                                    | `@failure pitch < 3D or edge < 2D (rivets; bolts: catalogue/company rule) ⇒ no-op unless allowViolations (then warnings)`                                                                                                                                            |
| `check_fastener_layout`   | query                      | `{ stackIds? }`                                                                                                                                                   | edge distance / pitch / grip consistency after upstream edits (stack thickness changed ⇒ flag "regrip")                                                                                                                                                              |
| `joint_capacity` (V2)     | query                      | `{ stackId, sheetMaterial, basis }`                                                                                                                               | single shear & bearing with basis propagation                                                                                                                                                                                                                        |

Derivation guard: fastener instances and hole cuts created by a stack are **plugin-owned** (`guards`): direct
`delete_entities` on a fastener instance is redirected to `delete_fastener_stack` semantics (or refused with a
hint), so BOM and stack data never diverge (L8 derivation guards).

### 4.3 BOM (`bill_of_materials`, core, backward compatible)

`params: { includeStandardParts?: boolean (default true when any partRef exists), includeMaterials?: boolean }`.
`data` keeps `rows/totalInstances/distinctComponents` and adds `standardParts: { partNumber, family, description?, count, unitMass?, totalMass? }[]`
and `materials: { materialId, specs, productForm?, solidCount, totalVolume, totalMass, massUnit }[]`.

## 5. Kernel / algorithms

### 5.1 Units (`lib/quantity.ts`)

- Base: mm, g, s, K; exact factors: in = 25.4 mm, ft = 304.8 mm, lb = 453.59237 g, lbf = 4.4482216152605 N,
  psi = lbf/in², ksi = 1000 psi, MPa = N/mm²; °F→K: (T+459.67)·5/9 (affine; percentOfRT tables stay
  in their own unit).
- Parse unit strings `g/cm^3`, `lb/in^3`, `kg/m^3`, `ksi`, `MPa`, `GPa`, `Msi`, `%`, `-`; dimension vectors checked
  (density = M·L⁻³). Conversions are pure multiplicative except temperature.
- Expected: 1 lb/in³ = 27.679904710 g/cm³ (453.59237 / 16.387064), VC-MAT-03.

### 5.2 Grip / length selection (`@aero/fasteners/selectFastener.ts`)

Inputs: stack `t` (document units → catalogue unit), family F, size S, washer family W (thickness set
`{w_i}`), nut N (height max `h_n`), `maxWasher` (default 1/8 in, AC 43.13-1B 7-37).

1. **min_grip_ge_stack** (NAS/AN bolts): `g = max(gMin, ceil(t / Δg − ε))`, ε = 1e-9·t to absorb float noise.
   If `g > gMax` ⇒ fail `stack exceeds largest grip`.
   **max_grip_range** (Hi-Lok): `g = ceil(16·t − ε)`; covered range `((g−1)/16, g/16]`.
2. Grip value `G = g·Δg`; gap `δ = G − t` (≥ 0).
3. Washers: smallest-cardinality multiset of `{w_i}` (≤ 3 washers) with `Σ ≥ δ` and `Σ ≤ maxWasher`; ties → smallest Σ.
   None ⇒ fail `cannot shim gap δ`. (δ = 0 ⇒ no washer unless user requests bearing washers, which then count in Σ
   and may force g−1: out of MVP.)
4. Length `L = G + threadLength(S)` (grip_plus_thread) — checked against catalogue checkpoints (VC-MAT-06).
5. Protrusion `p = L − t − Σ − h_n,max`; require `p ≥ 1/TPI` (≥ one full thread, AC 43.13-1B) when `h_n` known;
   else report `protrusion: unknown` (not a pass). **llull choices, not source text:** (a) AC 43.13-1B says "at least one
   thread" protrudes; llull reads that as one thread pitch beyond the nut's _maximum_ height (conservative: a short nut only
   adds protrusion). (b) `L` is the catalogue length rounded to 0.001 in as distributors list it (0.5625 + 0.323 = 0.8855 →
   0.885), and `p` is computed from that rounded `L`, so it can be up to 0.0005 in below the unrounded value (0.124 vs 0.1245
   for NAS6203-9 on 0.510 in).
6. Rivets (stack_plus_k_d): `L_raw = t + 1.5·D`; `L = ceil(L_raw/step − ε)·step` (`round:'up'` default; `'nearest'`
   selectable, OQ-MAT-04); report shop head ≥ 1.5D × 0.5D, edge ≥ 2D, pitch ≥ 3D.

Complexity O(|W|³) per selection (|W| ≤ 8) — negligible.

### 5.3 Stack measurement

Axis ray `o + s·d`. For each selected solid compute entry/exit parameters; sort; merge contiguous intervals
(gap ≤ `contactTol` = 1e-4 in / 0.0025 mm ⇒ same stack; larger gap ⇒ `fail: gap between layers`). `t = s_exit,last − s_entry,first`.
Exact (OCC) solids: intersect with each face (`BRepIntCurveSurface_Inter`), classify. Boxes/cylinders: closed form.
Non-perpendicular axis vs face normal > 2° ⇒ warning (countersink/angled-surface fasteners out of MVP).

### 5.4 Fastener geometry

Revolve profile from dims (nominal = midpoint of min/max when only range is known; flagged). Hex head: extrude
hexagon (across flats) ∩ chamfer cone. Thread not modelled (cosmetic: gap 07 thread feature). Unknown dims ⇒
`representative: true` proportions (head Ø = 2D, head h = 0.5D) **excluded from mass** unless `allowRepresentativeMass`.

### 5.5 Temperature interpolation

Linear in T between bracketing points; outside [T_min, T_max] ⇒ `available:false, reason:'out of tabulated range'`
(no extrapolation). `percentOfRT` multiplies the RT value of the same key (basis preserved, provenance list = both).

### 5.6 Basis propagation (V2 joint capacity)

Bases are **not a total order** (S carries no statistical assurance and is not comparable with A or B). Result
basis = A only if all inputs are A; B if all ∈ {A, B}; otherwise `mixed` with the per-input list. Never upgraded.

### 5.7 Numerical tolerances

| Quantity                      | Tolerance                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| Unit conversion               | rel 1e-12 (exact factors)                                                                 |
| Mass, exact OCC / closed form | rel 1e-6                                                                                  |
| Mass, mesh fallback           | rel 5e-3 (display tessellation, see `solidVolume.ts` note ~1 %) — flagged `method:'mesh'` |
| Grip arithmetic               | exact rationals (1/16, 1/32) — implement with integer sixteenths/32nds                    |
| Stack measurement             | 1e-6 in (exact), contact tol 1e-4 in                                                      |

## 6. Interop & persistence

### 6.1 Files

| File                   | Schema                                                                                                                            | Notes                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `*.llull-matlib.json`  | `MaterialLibrary` (§3.2)                                                                                                          | Import/export; JSON Schema generated from zod (`toJSONSchema`) and published in `docs/schemas/` |
| `*.llull-fastcat.json` | `FastenerCatalogFile { format:'llull-fastener-catalog', schemaVersion:1, families[], nuts, washers, installationRules, licence }` | Sample: `validation/fastener_catalog_sample.json` (draft v0.1)                                  |
| `sources.lock.json`    | `{ sourceId: { url, sha256, size, retrieved } }`                                                                                  | Primary-source pinning for the seed library                                                     |
| BOM CSV                | `export_bom_csv` (V1; core `exchange`)                                                                                            | columns: level, partNumber, description, qty, material, spec, mass, massUnit                    |

### 6.2 STEP / AP242

Material name + density can be written as STEP `material_designation` / property definitions on export (gap 04
XCH owns AP242 mapping). Fastener instances export as assembly occurrences named by part number (existing
component export path). No allowables in STEP.

### 6.3 Seed library policy

- `packages/domain-aero/data/seed-mil-hdbk-5j.llull-matlib.json`: **only** values re-read from the primary
  MIL-HDBK-5J PDF (hash in `sources.lock.json`), each with table locator; `licence: public-domain-us-gov`;
  `superseded: { by: 'MMPDS', note: 'cancelled 2003; use current MMPDS for certification' }`.
- Typical-value materials (MatWeb/AA) may appear only with `basis: 'typical'` and are excluded from
  `forCertification` queries. MatWeb terms of use must be checked before bundling (OQ-MAT-06) — until then they
  stay in the validation folder only.
- Fastener sample catalogue ships **encoding rules + distributor-published facts**, `licence: 'vendor-catalogue'`,
  after legal review (OQ-MAT-01).

## 7. UI / CLI / MCP surfaces

- **UI** (review and approval surface only; `src/ui/panels/MaterialsPanel`, `FastenersPanel`): library list with licence and
  marking badges; record inspector with property table (filter by basis/direction/thickness), provenance popover;
  fastener insert dialog with live `select_fastener` preview (read-only dispatch) and a confirm that dispatches
  `insert_fastener_stack`; BOM panel sections.
- **CLI** (primary operator surface): no new verbs — `llull <command> …` and `llull run <plan.json>` (`build_project`) cover
  everything. Library files are registered with the `register_material_library file=…` transport (host file management, like
  `import_step file=…`), not a CLI subcommand (AF-01). `llull guide` gains a materials/fasteners section (AF-03).
- **MCP**: new toolset `materials` (`get_material get_material_allowable diff_material_libraries define_material_record set_material_property import_material_library delete_material_library resolve_material_libraries create_material assign_material`).
  `create_material` and `assign_material` **move** out of `3d` (one toolset per command, the `toolsets.ts` invariant);
  `search_tools` still finds them from any toolset. `TOOLSET_NAMES` gains `materials` and `fasteners`; toolset `fasteners` comes from
  the plugin. Private library values are returned to MCP clients only if the library's licence allows
  (`licensed-no-redistribution` ⇒ values returned to local desktop CLI only; cloud MCP gets
  `redacted:true` + basis/locator) — TR-MAT-32.
- **Export gate**: `export_step*`, `export_gltf`, `save/share`, live-sync to a non-loopback server consult
  `exportGate(doc, target)`; ITAR/EAR-marked content ⇒ `MAT_EXPORT_CONTROLLED`; the export proceeds only after a human confirmation in the desktop app
  (TR-MAT-51; an agent passing `confirmExportControlled` gets `MAT_HUMAN_GATE`); cloud: refusal with reason.

### 7.1 Stable error and check codes (AF-11)

Exit code 1 on every refusal; `data.code`, `data.ids` (or `data.path`) and `data.remediation` are always set. `check_materials`
items use the same codes with a severity.

| Code                           | Severity                                                  | When                                                                                                    | Offending ids / path            | Remediation                                                                     |
| ------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------- |
| `MAT_UNIT_INVALID`             | error                                                     | a unit string does not parse                                                                            | param path                      | use a unit listed by `llull describe convert_quantity`                          |
| `MAT_UNIT_DIMENSION`           | error                                                     | wrong dimension (e.g. MPa for density)                                                                  | param path, expected dimension  | give a unit of the right dimension                                              |
| `MAT_BASIS_MISSING`            | error                                                     | a strength property without `basis`                                                                     | material, property              | add `basis` (A, B, S, typical, …)                                               |
| `MAT_PROVENANCE_MISSING`       | error                                                     | a value without `source`                                                                                | material, property              | add `source.citation` (and locator)                                             |
| `MAT_PREFERRED_CONFLICT`       | error                                                     | a second `preferred` value for the same key                                                             | material, property ids          | clear `preferred` on the other value                                            |
| `MAT_RECORD_NOT_FOUND`         | error                                                     | unknown material / record id                                                                            | id                              | `get_material` / `list` to find the id                                          |
| `MAT_RECORD_IN_USE`            | error                                                     | removing a library whose records are assigned                                                           | entity ids                      | reassign those entities first                                                   |
| `MAT_ALLOWABLE_NOT_AVAILABLE`  | error                                                     | no value for the exact (property, direction, basis, thickness, temperature) key                         | key, `candidates[]`             | pick a candidate explicitly or supply a sourced value; never substitute a basis |
| `MAT_SOURCE_SUPERSEDED`        | error (with `forCertification`) / warning                 | the value comes from a superseded source (MIL-HDBK-5J)                                                  | material, property              | use the current MMPDS value (licensed library)                                  |
| `MAT_VALUE_UNVERIFIED`         | warning (not suppressible); error with `forCertification` | a result uses an `unverified` value (typical, supplier_unstated, unspecified, legacy)                   | material, property ids          | replace with a verified, sourced value                                          |
| `MAT_TEMPERATURE_OUT_OF_RANGE` | error                                                     | temperature outside the tabulated range                                                                 | material, property, temperature | stay inside the table; no extrapolation                                         |
| `MAT_LIBRARY_HASH_MISMATCH`    | error                                                     | imported file / provider sha256 ≠ the requested one                                                     | library id                      | import the new version explicitly                                               |
| `MAT_LIBRARY_UNRESOLVED`       | warning                                                   | private library not available on this machine                                                           | library id, record ids          | register the library file (`register_material_library`)                         |
| `MAT_LICENCE_EMBED_FORBIDDEN`  | error                                                     | `licensed-no-redistribution` with `storage: embedded`                                                   | library id                      | use `storage: private`                                                          |
| `MAT_EXPORT_CONTROLLED`        | error                                                     | export / share / cloud sync of marked content                                                           | marked record and library ids   | hand over to a human (export-control officer)                                   |
| `MAT_HUMAN_GATE`               | error                                                     | an agent attempts a human-gated act (export confirmation, lowering a marking, certification acceptance) | act, ids                        | ask the owner to do it in the desktop app                                       |
| `FAST_PART_NUMBER_UNKNOWN`     | error                                                     | no grammar matches                                                                                      | part number                     | `list_fastener_families`                                                        |
| `FAST_STACK_OUT_OF_RANGE`      | error                                                     | stack beyond the catalogue grip range                                                                   | stack, family, size             | another diameter/family, or check the stack                                     |
| `FAST_WASHER_GAP`              | error                                                     | gap cannot be shimmed within `maxWasherTotal`                                                           | gap, washer set                 | next grip dash or a different washer set                                        |
| `FAST_PROTRUSION_SHORT`        | error                                                     | protrusion < 1 thread pitch                                                                             | protrusion, pitch               | next grip dash                                                                  |
| `FAST_PROTRUSION_UNKNOWN`      | warning                                                   | nut height unknown                                                                                      | nut part number                 | import the nut dimensions                                                       |
| `FAST_LAYER_GAP`               | error                                                     | gap between stacked solids > contact tolerance                                                          | entity ids, gap                 | close the gap or select the right solids                                        |
| `FAST_AXIS_ANGLE`              | warning                                                   | axis > 2° from the face normal                                                                          | stack id                        | angled/countersunk fasteners are out of MVP                                     |
| `FAST_EDGE_DISTANCE`           | error / warning with `allowViolations`                    | edge distance < rule (2 D rivets)                                                                       | stack ids                       | move the row                                                                    |
| `FAST_PITCH`                   | error / warning with `allowViolations`                    | pitch < rule (3 D rivets)                                                                               | stack ids                       | increase pitch or reduce count                                                  |
| `FAST_GEOMETRY_REPRESENTATIVE` | warning                                                   | fastener solid built from placeholder proportions; excluded from mass                                   | part number                     | import catalogue dimensions                                                     |
| `FAST_REGRIP_NEEDED`           | warning                                                   | stack thickness changed after an upstream edit                                                          | stack ids                       | re-run `select_fastener` / re-insert                                            |
| `FAST_KERNEL_REQUIRED`         | error                                                     | hole cut needs a kernel                                                                                 | command                         | install a kernel (`--kernel occt` on desktop)                                   |

### 7.2 Agent-first compliance (`../AGENT_FIRST.md`)

| AF           | Where satisfied                                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AF-01        | every capability is a registry command (§4); library files go through the `register_material_library` transport, no CLI subcommand (§7)                  |
| AF-02, AF-03 | descriptions state units, refusal codes and next command; `llull guide` materials/fasteners section: unit grammar, basis meanings, minimal fastener plan |
| AF-04        | FR-MAT-31; `{ value, unit }` params (`stack`, `thickness`, `densityQuantity`)                                                                            |
| AF-05        | `validation/plans/*` as single plans, `llull run --validate`                                                                                             |
| AF-10        | `mass_properties` (`massG`, `massKg`, `massLb`, `densitySource`), `get_material_allowable`, `select_fastener` (`…In` fields), BOM                        |
| AF-11        | §7.1 (FR-MAT-27; VC-MAT-24)                                                                                                                              |
| AF-12        | BOM CSV and library files only via `--save` / `file=`                                                                                                    |
| AF-13        | integer sixteenths arithmetic; deterministic selection order (§5.2)                                                                                      |
| AF-20        | `check_materials` (FR-MAT-26)                                                                                                                            |
| AF-21        | no visual-only analysis; the stack preview has `select_fastener` data                                                                                    |
| AF-22        | `render_view --save` shows inserted stacks                                                                                                               |
| AF-23        | validation README "CLI harness"                                                                                                                          |
| AF-30        | AC 43.13-1B rules and catalogue rules held as data with sources (`installationRules`, §5.2)                                                              |
| AF-31        | FR-MAT-28 (VC-MAT-26)                                                                                                                                    |
| AF-32        | FR-MAT-25, TR-MAT-50 (VC-MAT-22, 23)                                                                                                                     |
| AF-33        | FR-MAT-29 (VC-MAT-23)                                                                                                                                    |
| AF-34        | FR-MAT-30, TR-MAT-51 (VC-MAT-25)                                                                                                                         |
| AF-35        | `provenance` on every value; `densitySource` in mass results                                                                                             |
| AF-36        | result summaries: computed, verified/unverified, needs a human                                                                                           |
| AF-40        | library import and row insertion report progress; cheap to re-run (hash-keyed)                                                                           |
| AF-41        | no network on desktop; libraries are local files                                                                                                         |
| AF-42        | `--dry-run` on every mutating material/fastener command (pure)                                                                                           |

## 8. Performance & robustness budgets

| Operation                                                         | Budget (desktop, OCC, mid laptop)                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| `select_fastener` (numeric stack)                                 | ≤ 1 ms                                                            |
| `select_fastener` (2 exact solids, ray)                           | ≤ 20 ms                                                           |
| `insert_fastener_stack` (first of a part number: build component) | ≤ 300 ms                                                          |
| `insert_fastener_stack` (subsequent, cached component)            | ≤ 60 ms incl. boolean cut on a ≤ 50-face plate                    |
| `insert_fastener_row` 100 fasteners, one plate pair               | ≤ 10 s; hole cuts batched into one multi-tool boolean recipe node |
| Document growth per fastener instance                             | ≤ 1 KB (instance + stack record), component shared                |
| Library import 1,000 records × 50 properties                      | ≤ 2 s, validation errors listed with JSON pointers                |
| `mass_properties` on assembly with 10⁴ fastener instances         | ≤ 1 s (unit mass per component cached by recipeKey)               |

Robustness: every failure is a no-op with summary + `data.reasons[]` (never throw); private-library absence
degrades with explicit warnings; replay with changed library hash ⇒ step warning "library changed since step k".

## 9. Test strategy (→ VC ids in validation/README.md)

| Level           | Location                                                | Covers                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit (core)     | `tests/unit/materials/*.test.ts`                        | quantity parsing/conversion (VC-MAT-03), record validation, preferred uniqueness, allowable query incl. basis refusal (VC-MAT-05), temperature interpolation (VC-MAT-16), legacy load (VC-MAT-01), multi-source (VC-MAT-02), library diff (VC-MAT-13), `is pure` for each mutating command |
| Unit (mass)     | `tests/unit/inspect/massProperties.units.test.ts`       | VC-MAT-04 table from `validation/expected_results.json` (closed-form primitives; OCC in server suite)                                                                                                                                                                                      |
| Unit (plugin)   | `tests/unit/aero/fasteners/*.test.ts`                   | grammar decode, catalogue checkpoints (VC-MAT-06), grip selection (VC-MAT-07/08/09) driven by `expected_results.json`                                                                                                                                                                      |
| Contract        | `tests/unit/contract/`                                  | toolset membership, `toToolSchemas()` snapshot, plugin install, derivation guard on fastener instances, persistence v3 round-trip, private-library non-serialization fuzz (VC-MAT-14)                                                                                                      |
| Golden          | `tests/golden/plans.ts`                                 | `mass_7075_block_current` (exists today: 140.5 g), `fastener_stack_nas6203` (VC-MAT-10/11), id-normalized + replay equality                                                                                                                                                                |
| Server (OCC)    | `server/tests/aeroFasteners.occt.test.ts`               | exact hole cut volume = plate − πr²t (rel 1e-6), stack measurement on exact solids, mass rel 1e-6                                                                                                                                                                                          |
| Integration     | `tests/integration/`                                    | dispatch insert → undo → redo; export gate on ITAR marking (VC-MAT-15)                                                                                                                                                                                                                     |
| Quality gate    | `npm run quality`                                       | `validation/generate_mat_reference.py --check` (expected JSON fresh)                                                                                                                                                                                                                       |
| Agent-first     | `tests/unit/materials/agentFirst.test.ts` + CLI harness | unverified propagation, `reviewRequired`, human gate, named defaults, error codes (VC-MAT-22…26) from `expected_results.json`                                                                                                                                                              |
| Production gate | `docs/PRODUCTION_GATE.md` scenario                      | "bracket splice": 2 plates, 8 NAS6204 stacks, BOM matches expected rows, mass in lb & kg                                                                                                                                                                                                   |

## 10. Delivery plan

| Milestone                                                                                  | Content                                                                                                                                                                                                                                                                                                                             | Depends on                                                        | Effort |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------ |
| M1 Units + mass fix (**done 2026-10-17, AERO-1, §13**; `lib/quantity.ts` came from PHY-01) | `lib/quantity.ts`, `resolveDensity` (TR-MAT-10), `mass_properties` unit-correct output, `create_material` density quantity; after the dynamics merge, `add_rigid_body` / `simulate_motion` read `resolveDensity` (+0.5 d)                                                                                                           | — (dynamics merge for the last step only)                         | 3.5 d  |
| M2 Material records                                                                        | model, commands, persistence v3, allowable query, provenance, legacy migration. **Revised 2026-10-17:** the record extends `Material`; its values are PHY-01 `PropertyModel`s (basis, provenance, preferred, validity, unverified already built), so `PropertyValue` is not a second type (`../README.md` § Alignment with physics) | M1                                                                | 6 d    |
| M3 Libraries & IP                                                                          | import/export, `ctx.libraries` provider (server fs + browser IndexedDB), licence/marking flags, export gate                                                                                                                                                                                                                         | M2; gap 09 marking semantics                                      | 6 d    |
| M4 Seed library                                                                            | re-verify MIL-HDBK-5J values from primary PDF, `sources.lock.json`, ~10 materials                                                                                                                                                                                                                                                   | M2; human access to PDF                                           | 4 d    |
| M5 Fastener catalogue + select                                                             | `@aero` package scaffolding (aliases, arch rules, knip), catalogue model, decode, `select_fastener`                                                                                                                                                                                                                                 | M1                                                                | 7 d    |
| M6 Stack insertion                                                                         | geometry generation, hole cut, components/instances, guards, BOM rows                                                                                                                                                                                                                                                               | M5; gap 01 KRN (OCC default), gap 07 FTR (hole feature, optional) | 8 d    |
| M7 Rows + layout check                                                                     | `insert_fastener_row`, `check_fastener_layout`                                                                                                                                                                                                                                                                                      | M6                                                                | 5 d    |
| M8 Temperature + diff                                                                      | temperature tables, `diff_material_libraries`                                                                                                                                                                                                                                                                                       | M2                                                                | 3 d    |
| M9 V2 joint hook                                                                           | `joint_capacity`, gap 05 hand-off                                                                                                                                                                                                                                                                                                   | M6, gap 05                                                        | 5 d    |

Total MVP (M1–M5) ≈ 26 d (M2 revised 2026-10-17); V1 (M6–M8) ≈ 16 d.

## 11. Open questions / decisions needed

| Id        | Question                                                                                                                                                                                       | Proposed default                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ-MAT-01 | Legal review: may llull ship a sample catalogue with distributor-published NAS/MS dimensions?                                                                                                  | **Decided 2026-10-17 (owner):** catalogue dimensions stay user-imported; the NAS6203 strength minimums stay in the seed library as `supplier_unstated` (unverified). 2026-12-24 (audit U-11): the ISO metric set (ISO 4017 / 4032 / 7089, `add_metric_fasteners`) is bundled; NAS / MS dimensions still are not |
| OQ-MAT-02 | S-basis semantics: MMPDS text (S3) says S applies where T99 fails A-basis requirements; common usage = spec minimum.                                                                           | Store as given; display "S (specification minimum / no statistical assurance)"; never treat S ≥ A                                                                                                                                                                                                               |
| OQ-MAT-03 | New package `domain-aero` vs folder inside `domain-aec`?                                                                                                                                       | New package (AEC and aero toolsets differ; clean knip/arch boundaries)                                                                                                                                                                                                                                          |
| OQ-MAT-04 | Rivet length rounding: "nearest 1/16" (S19 secondary) vs "up".                                                                                                                                 | `up` (conservative: protrusion ≥ 1.5D); configurable                                                                                                                                                                                                                                                            |
| OQ-MAT-05 | AN bolt dash: total length (1/8 in) or grip code? Sources disagree.                                                                                                                            | Do not ship AN rules until read from the NASM/AN sheet                                                                                                                                                                                                                                                          |
| OQ-MAT-06 | Can MatWeb typical values be bundled (terms of use)?                                                                                                                                           | No; validation folder only                                                                                                                                                                                                                                                                                      |
| OQ-MAT-07 | Private library values to cloud MCP: redact always, or per-library opt-in?                                                                                                                     | Redact by default; opt-in flag per library                                                                                                                                                                                                                                                                      |
| OQ-MAT-09 | `resolve_material_libraries` must change the in-memory document without a FeatureStep. Add a `session` command annotation next to `readOnly` / `metaHistory`, or resolve outside the registry? | `session` annotation: still validated, broadcast locally, never logged or synced (TR-MAT-31)                                                                                                                                                                                                                    |
| OQ-MAT-08 | Bearing washers under bolt head (always required by some company standards) — model as mandatory washer counted in grip?                                                                       | V1 option `headWasher: partNumber` included in Σ before gap                                                                                                                                                                                                                                                     |

## 12. References

See FUNCTIONAL_SPEC §11 [R1]–[R28] and `validation/sources.md` [S1]–[S40]. Additionally:

- [T1] KI5 — The kernel boundary is a shape, not a mesh — llull — `docs/decisions/KI5-shape-kernel-boundary.md`
- [T2] KI6 — Desktop app (Electron); local agents use the CLI — llull — `docs/decisions/KI6-desktop-app-cli-first.md`
- [T3] AC 43.13-1B Chapter 7 (bolts: grip, washers ≤ 1/8 in, thread protrusion) — FAA — https://www.faa.gov/sites/faa.gov/files/2023-08/AC_43.13-1B_Ch7.pdf (accessed 2026-10)
- [T4] NAS6203…NAS6206 thread-length/grip rule — Airfasco — https://airfasco.com/products/NAS/NAS6203THRUNAS6220/NAS6204.php (accessed 2026-10)
- [T5] MMPDS design allowables definitions — Battelle — https://www.mmpds.org/wp-content/uploads/2015/03/mmpds_2015_2007aeromat_presentation.pdf (accessed 2026-10)
- [T6] NASA RP-1228 Fastener Design Manual — NASA NTRS — https://ntrs.nasa.gov/citations/19900009424 (accessed 2026-10)
- [T7] Open CASCADE Technology reference — `BRepIntCurveSurface_Inter`, `IntCurvesFace_ShapeIntersector` — https://dev.opencascade.org/doc/refman/html/ (not fetched in this session; class names from OCCT public API — verify against the bundled opencascade.js build)

## 13. Implementation status (2026-10-17): M1 built (aerospace step AERO-1)

| Item                                                                                                                                                                                                                                                                                                                                                                              | Where                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `lib/quantity.ts` (unit grammar, `MAT_UNIT_INVALID` / `MAT_UNIT_DIMENSION`)                                                                                                                                                                                                                                                                                                       | built earlier by PHY-01; reused unchanged                     |
| `resolveDensity(doc, materialId, fallback?)` (TR-MAT-10) → `{ kgPerM3, gPerDocUnit3, source, materialId?, modelId?, basis?, defaulted, unverified, unverifiedReasons }` or `available: false` with a code                                                                                                                                                                         | `packages/core/src/geometry/resolveDensity.ts`                |
| `mass_properties` (TR-MAT-02): density param `number` (g/(doc unit)³, legacy) or `{ value, unit }`; `massUnit` g / kg / lb; data adds `densityUnit`, `densityKgPerM3`, `massUnit`, `massG`, `massKg`, `massLb`, `densitySource` (`densitySources` for an assembly with several), `densityDefaulted`, `unverified`, `unverifiedReasons`; legacy `unit: 'g'` kept when massUnit = g | `commands/inspect/measureSolid.ts`                            |
| `create_material.densityUnit` (density given in any unit, stored in g/(doc unit)³)                                                                                                                                                                                                                                                                                                | `commands/document/materials.ts`                              |
| Dynamics reads the same resolver: `bodyMassProperties` returns `densitySources`, `densityDefaulted`, `unverifiedReasons`; `add_rigid_body.density` is the fallback; the steel 7850 kg/m³ default is named `default:steel` and `inspect_dynamics` warns `DYN_DENSITY_DEFAULTED`                                                                                                    | `dynamics/simulationModel.ts`, `commands/dynamics/inspect.ts` |

Tests: `tests/unit/aeroMassDensity.test.ts`. It covers VC-MAT-01, VC-MAT-03 (rel 1e-9), VC-MAT-04 a/b/c/e (read from `validation/expected_results.json`) and the legacy row of VC-MAT-22. It also covers refusals and dynamics.

**Deviations from the spec (before M2):**

- There is no `MaterialRecord` yet. The "record preferred density" of TR-MAT-10 is the material's PHY-01 `density` property model.
  When several models exist, the preferred one is used. Models are read at 20 °C (293.15 K). When a material has density models
  that cannot be used (several and none preferred, or not valid at 20 °C), the chain **stops**: the command returns `error.code` =
  the PHY-01 code (`PROP_NO_MODEL_FOR_PROPERTY`, `PROP_OUT_OF_RANGE`) and does not fall back to the legacy value or the param.
- `unverified` reasons are `provenance legacy` (plain `Material.density`), `basis <basis>` (a model on typical / supplier_unstated /
  unspecified basis), and `given by the caller (…)` / `defaulted (…)` for a param or a default. The last two are additions to TR-MAT-50:
  a bare number has no source.
- The default `massUnit` is g in every document unit, so existing callers keep working. The masses in g, kg and lb are always all present.
- VC-MAT-04 d (plate with a Ø10 hole) needs a kernel boolean. It is covered when 01 M3 lands (AERO-2). VC-MAT-02 and the rest of
  VC-MAT-22 need M2 records and `check_materials`.
- Codes added: `MAT_DENSITY_INVALID` (density ≤ 0, or a model that gives ≤ 0) and `DYN_DENSITY_DEFAULTED` (warning).
- Legacy numbers are unchanged to the last digit. A legacy `Material.density` or a bare-number param is used as given in
  g/(doc unit)³; kg/m³ is only derived from it, never the other way round. A legacy density ≤ 0 or NaN in a loaded document is
  refused with `MAT_DENSITY_INVALID`.
- Follow-up: in dynamics, a density refusal reaches `add_rigid_body` / `simulate_motion` as a message prefixed with the code
  (`PROP_…: body 'b': …`). It is not yet a structured `CommandResult.error`. This is part of the AGENT*FIRST rule 5 dynamics
  follow-up (`DYN*\*` codes).

## 14. Implementation status (2026-10-17): M2, M3, M5, M6, M7, M8 built (aerospace step AERO-3)

Package layout: decision 1 taken, `docs/decisions/AERO3-package-layout.md` (`packages/domain-aero`, plugin `fasteners`).

| Item                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Where                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record = `Material.record?: MaterialRecordInfo` (designation, temper, form, specs, licence, export marking, superseded, libraryRef, unresolved); values are PHY-01 `propertyModels` (PROP-08: no second `PropertyValue` type; `set_material_property` is the TR-PROP-07 adapter: value → `constant`, absolute temperature table → `table1d`, percent-of-RT → `ratioOf`)                                                                                  | `model/materialLibrary.ts`, `model/types.ts`, `commands/materials/`                                                                                                             |
| Commands (toolset `materials`): `define_material_record`, `set_material_property`, `get_material`, `get_material_allowable`, `convert_quantity`, `import_material_library`, `delete_material_library`, `diff_material_libraries`, `resolve_material_libraries` (new `session` annotation: no FeatureStep, never logged), `set_export_marking`, `check_materials`; `create_material` / `assign_material` moved from `3d` to `materials`                   | `commands/materials/catalog.ts`                                                                                                                                                 |
| Private libraries (TR-MAT-16/31): `ctx.libraries` (`MaterialLibraryProvider.get(libraryId, version)`, core compares sha256), server store `LLULL_LIBRARIES_DIR` (default `~/.llull/libraries`, files 0600), transport `register_material_library`; save and the live snapshot strip private values to stubs; `resolveDensity`, allowables, `evaluate_property`, `sample_property` and FE decks refuse an unresolved record with `MAT_LIBRARY_UNRESOLVED` | `commands/types.ts`, `commands/persistence/serialization.ts`, `server/src/libraries/libraryStore.ts`, `packages/mcp/src/libraryTools.ts`, `domain-cae/src/decks/deckBuilder.ts` |
| Export gate (TR-MAT-30/51): pure `exportGate(doc, target)`; `export_step_ap242`, `export_gltf`, `export_stl`, `export_obj`, `export_code` (and `export_step` through them) refuse ITAR / EAR-ECCN content in use with `MAT_EXPORT_CONTROLLED`; `confirmExportControlled` passes only with a signature verified by `ctx.humanSignature`, otherwise `MAT_HUMAN_GATE`; lowering a marking is gated the same way, raising is free                            | `commands/materials/`, `commands/{exchange,brep}/`                                                                                                                              |
| Fasteners plugin (toolset `fasteners`): `import_fastener_catalog`, `list_fastener_families`, `decode_part_number`, `select_fastener` (§5.2 in integer ticks), `insert_fastener_stack`, `insert_fastener_row`, `check_fastener_layout`, `delete_fastener_stack`; derivation guard on fastener instances; `fasteners` document slice validated on load                                                                                                     | `packages/domain-aero/src/fasteners/**`, `model/fasteners.ts`                                                                                                                   |
| BOM: `standardParts` (by `Component.partRef.partNumber`) and `materials` (`includeMaterials`, resolveDensity, unverified) sections; `rows` unchanged                                                                                                                                                                                                                                                                                                     | `commands/assembly/billOfMaterials.ts`, `bomMaterials.ts`                                                                                                                       |

Tests: `tests/unit/materials/*` (VC-MAT-01, 02, 03, 05, 13, 14, 15 core, 16, 22 a–c, 23, 24 material codes, 25; VC-PROP-22), `tests/unit/aero/fasteners/*` and `tests/unit/aero/bomStandardParts.test.ts` (VC-MAT-06, 07, 08, 09, 10, 11, 12, 19, 20, 24 fastener codes, 26), `tests/unit/contract/{materialLibraries,fastenersPlugin}.test.ts`, server `materialLibraries.test.ts`, `aeroFasteners.occt.test.ts` (exact hole volume and BOM mass rel 1e-6 on OCC).

**Deviations and open items:**

- Library files hold PHY-01 `propertyModels` directly (`coefficientsSha256` recomputed on import); `diff_material_libraries` is keyed (material id, model id).
- `set_material_property.source` needs `citation` (no bare `sourceId`); missing source → `MAT_PROVENANCE_MISSING`.
- Replay without the provider: `import_material_library` by reference is refused (the record ids are unknown without the file); replay with the provider is value-identical.
- Not built: cloud-MCP redaction of private-licensed values (TR-MAT-32; only save and live snapshot are redacted), the browser IndexedDB provider, M4 seed library (needs the MIL-HDBK-5J PDF), `joint_capacity` (M9), `sources.lock.json` CI check (VC-MAT-18), VC-MAT-17 performance at 10⁴ instances.
- Stack measurement ray-casts entity triangles (exact on flat faces); after a cut, `check_fastener_layout` re-measures beside the hole. `edgeDistance` of a row is declared by the caller and checked, not measured.
- Length = grip truncated to 0.001 in + thread length (reproduces the distributor table). Washer part numbers are descriptors (`NAS1149(.063)`).
- `includeMaterials` defaults to false to keep the legacy BOM shape.
- Codes added beyond §7.1: `MAT_LIBRARY_PRIVATE_INLINE`, `FAST_CATALOG_INVALID`, `FAST_CATALOG_CONFLICT`, `FAST_FAMILY_UNKNOWN`, `FAST_SIZE_UNKNOWN`, `FAST_FAMILY_NOT_SELECTABLE`, `FAST_STACK_MISSING`, `FAST_STACK_NOT_FOUND`, `FAST_AXIS_MISS`, `FAST_LAYER_MISSING`, `FAST_INSTANCE_MISSING`, `FAST_HOLE_DIAMETER_UNKNOWN`, `FAST_HOLE_CUT_FAILED`, `FAST_ROW_INVALID`. `FAST_KERNEL_REQUIRED` is never raised: `execute` refuses `requiresKernel` commands with `CMD_KERNEL_UNAVAILABLE`.
- Manifold facets small holes coarsely in inch documents (segment count follows the radius in mm): use OCC for volumes.
- Hi-Lok pins have no listed length (representative); collars are not selected.

**Review fixes (cad-reviewer, 2026-10-17):** private values fail closed (any record whose `libraryRef` does not resolve to a declared
embedded library is saved as a stub; `import_code` and history replay carry libraries only through their import step); a replace import
that lowers a marking needs the human gate; **every** registered `export_*` command and the FE deck precheck consult `exportGate`
(contract test `tests/unit/contract/exportGateAll.test.ts`); the signed payload is `sha256(canonicalJson({act, ids, details, nonce}))`
bound to the lowered markings or the exported document hash, and `confirmation` is not stored in step params; library records are
read-only for every model command (`MAT_RECORD_READONLY`); the server store treats `<id>@<version>` as immutable (`MAT_LIBRARY_EXISTS`).
Open: live sync still broadcasts raw params (a `confirmation` signature), the desktop signing UI must sign the new payload.

**Round 2 (2026-10-17): the rest of the 08 scope.**

| Item                                                                                                                                                                                                                                                                                                                        | Where / evidence                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| M9 `joint_capacity` (fasteners, query): single shear Fsu·πD²/4 and bearing Fbru·D·t per layer at e/D, values only through `get_material_allowable` with the exact basis; basis propagation §5.6 (VC-MAT-21 A+A→A, A+B→B, B+S→mixed with the per-input list)                                                                 | `packages/domain-aero/src/fasteners/jointCapacity.ts`, `tests/unit/aero/fasteners/jointCapacity.test.ts` |
| M4 seed library mechanism: `npm run seed:materials` (`--check`) builds `packages/domain-aero/data/seed.llull-matlib.json` and `sources.lock.json` from the `verified` entries of `validation/materials_dataset.json` only (MatWeb S10/S12 excluded, OQ-MAT-06); installed with `import_material_library`; VC-MAT-18 CI test | `scripts/build-seed-library.mjs`, `tests/unit/materials/seedLibrary.test.ts`                             |
| TR-MAT-32: `licensed-no-redistribution` values redacted (`redacted: true`, basis / locator kept) for non-loopback MCP and REST callers                                                                                                                                                                                      | `packages/mcp/src/redactLicensed.ts`, `server/tests/licensedRedaction.test.ts`                           |
| Confirmation signatures never stored or broadcast (feature steps, plan steps and loops, live `command` events)                                                                                                                                                                                                              | `lib/withoutConfirmations.ts`, `server/tests/liveConfirmationRedaction.test.ts`                          |
| ~~Browser `ctx.libraries` provider over IndexedDB~~ removed in LC1 step 6 (nothing in the renderer registered libraries; the backend's `~/.llull/libraries/` provider is the only one)                                                                                                                                      | core port `commands/libraryPort.ts`                                                                      |
| VC-MAT-17: 10⁴ instances of 3 part numbers — `bill_of_materials` ≈ 110 ms, `mass_properties` ≈ 0.5 s, ≈ 349 B per instance                                                                                                                                                                                                  | `tests/unit/aero/fastenerScale.test.ts`                                                                  |
| UI: Materials record inspector (basis / direction filter, provenance), library list with licence and marking badges; Fasteners tab (catalogue, live `select_fastener` preview, insert, layout check, BOM sections)                                                                                                          | `src/ui/panels/{materials,fasteners}/`                                                                   |

**Blocked on data, not on code (owner action):** the seed holds no MIL-HDBK-5J A/B/S allowables and no Fbru: the primary PDF and every
source host were refused by this environment's network proxy (CONNECT 403), and the dataset has no verified allowable to bundle — values
are never invented. The seven unpinned sources carry `sha256: null` with that reason. `joint_capacity` therefore computes capacities only
from allowables the user imports. Two seed records need an owner decision: the NAS6203 Ftu / Fsu specification minimums (distributor /
AIA facts, OQ-MAT-01) and Ti-6Al-4V `density_supplier_alt` (supplier unidentified in the dataset). `joint_capacity` keeps a single
non-A/B basis shared by every input (e.g. all S) instead of `mixed`; `sheetBasis` is one value for all layers.

**Round-2 review fixes (cad-reviewer):** remote redaction is fail-closed — any read-only answer whose params reference a licensed material
(directly, through an entity, a fastener stack or a `build_project` alias) is redacted, per `build_project` step; MCP sessions are bound to
the locality they were created with; more proxy headers mark a caller as relayed; embedded libraries and inline records may not carry
`licensed-no-redistribution` values (`MAT_LICENCE_EMBED_FORBIDDEN`); seed fastener allowables take the dataset basis and otherwise
`supplier_unstated` (unverified), never an assumed S basis.

**Round 3 (2026-10-17, lane K): every validation case run and recorded.** `validation/RESULTS.json` / `RESULTS.md` hold one record per
VC of `validation/README.md`; `tests/unit/contract/aeroValidationMatrix.test.ts` checks them (a case without a record, a listed test
file that is missing or does not name the case, a blocked case without a reason all fail). 24 of 26 cases pass. Blocked, with the
cause: VC-MAT-18 (seven lock sources unpinned and no MIL-HDBK-5J values: the primary PDF is out of reach of the authoring network; the
mechanism checks pass) and VC-MAT-21 (capacity values are TBD in the pack until verified Fsu / Fbru allowables exist; basis propagation
passes). `server/tests/packReplay08.test.ts` runs the CLI-phrased cases through `runCli --json`: VC-MAT-22 (three densities), VC-MAT-24
(nine wrong inputs, exit 1), VC-MAT-26, VC-MAT-15 / 25 (a) the CLI agent and (b) the cloud `/mcp` path, and the plans on the exact
kernel: `mass_7075_block_current` (140.5 g), `mass_ti_cylinder` (69.56719 g, both supplier densities), `fastener_stack_nas6203`
(plate volumes at 1e-6, one insert step, instances x1, undo / redo deep-equal, replay id-stable) and VC-MAT-04 d (137.9083 g, exact
1e-6 / mesh 5e-3). Plans: `fastener_catalog_llull.json` is the sample catalogue in `llull-fastener-catalog` format. Tightened:
VC-MAT-01 (v2 file load, v3 re-save), VC-MAT-09 (dimensions to the pack's 5 decimals), VC-MAT-17 (the pack's 1 s, no x3 allowance).
Fixed on the way: a command's own refusal (`error` without `rejected`) now exits 1 in the CLI (`insert_fastener_row` FAST_PITCH,
`decode_part_number` FAST_PART_NUMBER_UNKNOWN, VC-MAT-24).

**Owner decisions (2026-10-17, closing AERO-3):** (1) VC-MAT-18 and VC-MAT-21 are accepted as **data-blocked**: the code (seed-library
mechanism, `joint_capacity`, basis propagation) is complete and tested; the values arrive when MIL-HDBK-5J (hosts refused by the session
network policy) or a licensed MMPDS library is imported. (2) OQ-MAT-01: the NAS6203 Ftu / Fsu minimums from distributor / AIA catalogue
data **stay in the seed, marked `supplier_unstated` (unverified)**.
