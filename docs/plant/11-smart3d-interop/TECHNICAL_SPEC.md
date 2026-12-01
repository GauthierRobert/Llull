# Gap 11 S3D — Smart 3D interoperability: technical specification

Companion of [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md). Laws: `.claude/rules/architecture.md` (L1–L10). Agent-first
requirements: [../../aerospace/AGENT_FIRST.md](../../aerospace/AGENT_FIRST.md). Validation:
[validation/README.md](validation/README.md). Source ids `S-nn`: [validation/sources.md](validation/sources.md).

## 1. Current state in llull (before this gap)

Read from the source files on 2026-11-30; `llull describe` was not run.

| Exporter                                | Where                                                                                                                                                                                                                                   | What it writes today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Limit for Smart 3D                                                                                                                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `export_ifc`                            | `packages/domain-aec/src/building/exchange/ifcBuild.ts` (+ `ifcPiping*`, `ifcPorts`, `ifcPlant*`, `ifcIndustrialExport`, `ifcEquipmentExport`, `ifcVesselExport`)                                                                       | `schema` `IFC4` (default) or `IFC4X3_ADD2`; `IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)`; site placement at (0, 0, 0), no `IfcMapConversion`; walls, slabs, steel members as `IfcColumn` / `IfcBeam` / `IfcMember` with parametric profiles; routed pipes as `IfcPipeSegment` / `IfcPipeFitting` / `IfcValve` with `IfcDistributionPort`, `IfcRelConnectsPorts`, one `IfcDistributionSystem` per line (both schemas); equipment as `IfcBuildingElementProxy` in IFC4, typed class in IFC4X3; `Tag` = plant tag; stable GlobalIds (`ifcGuid`, FNV-1a of `<building uid>:<seed>`) | no S3D profile: no origin offset, no name rules, no IFC4X3-entity guard for a profile, `Pset_llull*` may hold non-simple values; IFC4X3 hierarchy (`IfcFacility…`) is the only plant hierarchy written |
| `export_pcf`                            | `packages/domain-aec/src/plant/fabrication/commands/exportPcf.ts`, `pcf/pcfWrite.ts`, `pcf/pcfMap.ts`                                                                                                                                   | one PCF per line (routed, imported, legacy): `ISOGEN-FILES`, `UNITS-BORE`, `UNITS-CO-ORDS`, `UNITS-BOLT-DIA`, `UNITS-BOLT-LENGTH` (+ `UNITS-WEIGHT` when stored), `PIPELINE-REFERENCE`, `PIPING-SPEC`, components with END-POINT / CENTRE-POINT / BRANCH1-POINT, SKEY where confirmed (ELBW, ELSW, TEBW, FLWN, REBW; welds WW / WS / WF), `ITEM-CODE`, MATERIALS; `units` mm / inch; `strictSkey`; `stressModelId` writes COMPONENT-ATTRIBUTE1..10                                                                                                                             | spec name is llull's; inch bore is **converted by value, not to NPS** (param description); no offset; no mapping to target short codes / commodity codes                                               |
| `import_pcf`                            | same plugin                                                                                                                                                                                                                             | PCF reader, `preview: true` returns counts without changing the document                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | usable as the L4 reader of the PCF route                                                                                                                                                               |
| `export_pipe_step`, `export_step_ap242` | `plant/piping/commands/exportPipeStep.ts`, `packages/core/src/commands/exchange/exportStepAp242.ts`                                                                                                                                     | exact STEP AP242 / 214 / 203 through the kernel (`requiresKernel`), validation properties, self-check                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | no per-equipment-tag files at a local datum                                                                                                                                                            |
| `export_dexpi`                          | `plant/pid/commands/exportDexpi.ts`                                                                                                                                                                                                     | DEXPI 1.3 (Proteus 4.1.1) or 2.0.1, deterministic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | none for this gap (Smart 3D does not import it)                                                                                                                                                        |
| `export_plant_data`, `export_handover`  | `plant/data/commands/`                                                                                                                                                                                                                  | XLSX / CSV of class properties; CSV registers with an UNVERIFIED `cfihos-subset` profile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | no S3D sheet layout (nozzles, plant coordinates, codelists)                                                                                                                                            |
| `check_pid_3d`                          | `plant/pid/link3d/`                                                                                                                                                                                                                     | eight codes `P3D_TAG_AMBIGUOUS`, `P3D_UNPLACED`, `P3D_NOT_IN_PID`, `P3D_SIZE_MISMATCH`, …                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | reused by the PID rules                                                                                                                                                                                |
| `check_piping`, `check_plant_data`      | `plant/piping/commands/checkPiping.ts`, `plant/data/check.ts` (`DataFinding { code, severity: fail / warn / info, ids, paths, message, remediation }`)                                                                                  | model integrity checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | reused by L1                                                                                                                                                                                           |
| Steel                                   | `industrial/framing/memberSteelCommands.ts` (`add_steel_member`: `profile` catalogue name, `start`, `end`, `role`, `roll` rad, `material` default S355), `steel/profiles.ts` (families IPE, HEA, HEB, UPN, C, SHS, RHS, CHS, L, FL, RD) | straight members; section depth up for beams, along +X for vertical columns, `roll` about the axis; the IFC export places the parametric profile at its bounding-box centre on the axis                                                                                                                                                                                                                                                                                                                                                                                        | no CIS/2, no SDNF; European names only, so an AISC-based S3D catalogue never resolves them without a map                                                                                               |
| Equipment                               | `plant/equipment/` (`add_vessel`, `add_nozzle`: `mark`, `dn` / `nps`, `rating` CL / PN, `facing` RF / FF / RTJ, location, `projection`; `NozzleRecord` in `plantData.ts`)                                                               | nozzles as ports `<tag>:<mark>` with world position and unit direction pointing out of the equipment                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | no flow direction, schedule, end practice or end standard on a nozzle                                                                                                                                  |
| Plant data                              | `plant/data/` (`define_plant_hierarchy` kinds site / plant / area / unit / system, tag registry)                                                                                                                                        | Plant / Area / Unit exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | no S3D system path                                                                                                                                                                                     |
| Readers                                 | `packages/core/src/lib/stepRead.ts` (ISO 10303-21 tokenizer, promoted by 08 DAT), `ifc_summary`                                                                                                                                         | generic Part 21 parsing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | usable as the L4 reader of IFC and CIS/2                                                                                                                                                               |

No SAT, DGN, DWG-3D, CIS/2 or SDNF writer exists. OCCT does not write ACIS SAT.

## 2. Target architecture

- **Plugin** `s3d-interop` in `packages/domain-aec/src/plant/interop/s3d/`, toolset **`plant_interop`**, slice
  **`doc.plant.s3d`** (a new optional member of `PlantModel` in `plant/types.ts`, declared by the plugin's
  `DocumentExtension` with validate / restore; additive, format version unchanged). Installed by
  `src/app/plugins.ts`; `packages/core` never imports it (L10).
- **Rule engine** `plant/interop/s3d/rules/`: one file per area (`gen.ts`, `ref.ts`, `stl.ts`, `pip.ts`, `eqp.ts`,
  `dat.ts`, `pid.ts`), each exporting a list of `S3dRule` values (§3.3). New rules are new entries, not new branches in a
  switch (C6). The engine runs pure functions over **views** (read-only projections of the document and of the written
  text), never over the live store.
- **Writers** stay next to the code they extend: the S3D options of `export_ifc` live in
  `building/exchange/ifcS3d.ts` (a pure post-placement option set read by `ifcBuild.ts`); the PCF mapping in
  `plant/fabrication/pcf/pcfS3d.ts`; the new CIS/2 and SDNF writers in `plant/interop/s3d/steel/cis2Write.ts`,
  `sdnfWrite.ts` (with their readers `cis2Read.ts` on `@lib/stepRead`, `sdnfRead.ts`). The building and fabrication
  plugins import only the S3D **profile view** (`plant/interop/s3d/view.ts`), which imports nothing from them (no cycle,
  checked by `npm run arch`).
- **Orchestration**: `export_s3d_package` composes the route exporters through `execute` (`ctx.registry`, L10) with the
  profile applied, gathers their `data.files`, adds the sheets, the manifest and the report, and returns them. It never
  writes the document.
- **Kernel**: equipment geometry files reuse `export_step_ap242` and need `ctx.kernel`. `export_s3d_package` is
  **kernel-optional** (`@invariant kernel-optional`): without a kernel the geometry files are skipped with the warning
  `S3D_EQP_NO_KERNEL` and every other route still runs; both paths are tested (L9).
- **Determinism** (AF-13): GUIDs derive from llull ids (`ifcGuid` for IFC, the same FNV-1a scheme with seed
  `cis2:<memberId>` for CIS/2); every list is sorted (natural order of tags, then ids); `timestamp` is a param with a
  fixed default; mapping tables are stored sorted by source key.
- **No network, no host tools** (AF-41): everything runs in TypeScript inside the command. Nothing calls SIP, Smart 3D
  or a converter.

```
packages/domain-aec/src/plant/interop/s3d/
  plugin.ts            CadPlugin s3d-interop, toolset plant_interop, document extension
  model.ts             S3dModel, S3dProfile, MappingTable types; getS3d(doc), withS3d(doc, s3d)
  validate.ts          DocumentExtension.validate (profile shape, table keys unique)
  view.ts              s3dProfileView(doc) — the only module other plugins import
  mapping/             csvRows.ts, jsonRows.ts, xlsxRows.ts (via @lib/xlsxRead), tables.ts (columns per table), diff.ts
  rules/               engine.ts, layers.ts, gen.ts, ref.ts, stl.ts, pip.ts, eqp.ts, dat.ts, pid.ts
  steel/               memberView.ts (axis, orientation, cardinal point), cis2Write.ts, cis2Read.ts, sdnfWrite.ts, sdnfRead.ts
  equipment/           sheets.ts (equipment, nozzles, hierarchy), codelists.ts, geometryFiles.ts, catalogPack.ts (V1)
  package/             manifest.ts, report.ts, layout.ts
  commands/            setS3dProfile.ts, importS3dMapping.ts, checkS3dExport.ts, exportS3dPackage.ts, exportCis2.ts, exportSdnf.ts
  codes.ts             S3D_* codes, remediation texts
```

### 2.1 Technical requirements

| Id        | Pri    | Requirement                                                                                                                                                                   | FR             | AF           |
| --------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------ |
| TR-S3D-01 | MUST   | Plugin `s3d-interop`, toolset `plant_interop`, slice `doc.plant.s3d` declared by a `DocumentExtension`; no core import of it (L10).                                           | all            | AF-01        |
| TR-S3D-02 | MUST   | Profile model with named defaults for every field (§3.1); `set_s3d_profile` refuses IFC4X3 and Delete-and-Replace (§4).                                                       | 01, 02, 17     | AF-04, AF-31 |
| TR-S3D-03 | MUST   | Nine mapping tables with fixed columns (§3.2); import from CSV / JSON / XLSX with preview and apply; rows sorted, keys unique.                                                | 03, 04         | AF-05, AF-30 |
| TR-S3D-04 | MUST   | Rule engine with layers L0–L4, severities error / warning / info, overrides, source grade per rule (§5.1).                                                                    | 05, 06, 24, 25 | AF-20, AF-11 |
| TR-S3D-05 | MUST   | Export gate: errors → `S3D_EXPORT_BLOCKED`; `force` + `forceReason`; L0 / L4 errors unforceable (§5.2).                                                                       | 07             | AF-33        |
| TR-S3D-06 | MUST   | `export_ifc` param `profile: "s3d"`: IFC4, offset, names, simple properties, schema guard, S3D system path property (§5.3).                                                   | 08, 09         | AF-10, AF-13 |
| TR-S3D-07 | MUST   | `export_pcf` param `profile: "s3d"`: mapped spec, nominal bore, item codes, strict SKEY, offset, sidecar map (§5.4).                                                          | 13             | AF-11        |
| TR-S3D-08 | MUST   | Steel member view: axis, orientation vector, frame determinant, cardinal point (§5.5).                                                                                        | 10, 11         | AF-21        |
| TR-S3D-09 | MUST   | `export_cis2`: LPM6 design model writer + reader (§5.6).                                                                                                                      | 10             | AF-10        |
| TR-S3D-10 | SHOULD | `export_sdnf`: SDNF 3.0 packets 00 / 10 (V1: 20) writer + reader (§5.7).                                                                                                      | 12             | AF-10        |
| TR-S3D-11 | MUST   | Equipment, nozzle and hierarchy sheets; codelist resolution with `defaulted` flags; one geometry file per tag at the local datum (§5.8).                                      | 14, 15, 16, 18 | AF-10, AF-31 |
| TR-S3D-12 | SHOULD | Catalog pack writer, Append mode only, codelists first (§5.9).                                                                                                                | 17             | AF-31        |
| TR-S3D-13 | MUST   | P&ID consistency rules over `check_pid_3d` (§5.10).                                                                                                                           | 19             | AF-20        |
| TR-S3D-14 | MUST   | `export_s3d_package`: orchestration, manifest, report, layout (§5.11, §7).                                                                                                    | 20, 21         | AF-10, AF-12 |
| TR-S3D-15 | MUST   | L4 self-check readers: IFC (`@lib/stepRead`), PCF (`import_pcf` parser), CIS/2 (`stepRead`), SDNF (`sdnfRead`), CSV (`@lib/csvRead`), DEXPI (`import_dexpi` preview) (§5.12). | 06             | AF-21        |
| TR-S3D-16 | MUST   | Determinism: byte-identical output, stable GUIDs, sorted rows, fixed default timestamp.                                                                                       | 22             | AF-13        |
| TR-S3D-17 | SHOULD | Change set against a previous manifest (V1, §5.13).                                                                                                                           | 23             | AF-13        |
| TR-S3D-18 | MUST   | `llull guide` section "S3D interop" (routes, layers, minimal plan, open questions).                                                                                           | 26             | AF-03        |
| TR-S3D-20 | MUST   | Rules S3D-GEN-nn (§6).                                                                                                                                                        | 05–09, 22      | AF-20        |
| TR-S3D-21 | MUST   | Rules S3D-REF-nn (§6).                                                                                                                                                        | 08, 09         | AF-20        |
| TR-S3D-22 | MUST   | Rules S3D-STL-nn (§6).                                                                                                                                                        | 10–12          | AF-20        |
| TR-S3D-23 | MUST   | Rules S3D-PIP-nn (§6).                                                                                                                                                        | 13             | AF-20        |
| TR-S3D-24 | MUST   | Rules S3D-EQP-nn (§6).                                                                                                                                                        | 14–17          | AF-20        |
| TR-S3D-25 | MUST   | Rules S3D-DAT-nn (§6).                                                                                                                                                        | 18, 20         | AF-20        |
| TR-S3D-26 | MUST   | Rules S3D-PID-nn (§6).                                                                                                                                                        | 19, 20         | AF-20        |

## 3. Data model

### 3.1 Profile

```ts
// packages/domain-aec/src/plant/interop/s3d/model.ts
export interface S3dModel {
  readonly schema: 'llull-s3d/1';
  readonly profile: S3dProfile;
  readonly tables: Readonly<Partial<Record<MappingTableKind, MappingTable>>>;
}

export interface S3dProfile {
  readonly target: { readonly product: 'smart3d'; readonly version: string /* "14" */; readonly sipVersion?: string /* "17" */ };
  readonly units: { readonly length: 'mm' | 'm'; readonly npdSystem: 'in' | 'mm' };
  /** llull model origin -> plant global (E, N, El in metres) and a rotation about +Z (degrees, counter-clockwise). */
  readonly origin: {
    readonly offsetM: readonly [number, number, number];
    readonly rotationDeg: number;
    readonly mode: 'site_placement' | 'none';
  };
  readonly coordinateLimitM: number; // default 1e5 (S3D-GEN-03)
  readonly ifc: { readonly schema: 'IFC4' | 'IFC2X3' /* IFC2X3: V1 */; readonly maxFacetsPerProduct: number /* 50 000 */ };
  readonly pcf: {
    readonly units: { readonly bore: 'INCH' | 'MM'; readonly coords: 'MM' | 'INCH' };
    readonly boreMode: 'nominal'; // the only S3D mode; 'value' is today's behaviour, kept outside the profile
    readonly strictSkey: boolean; // default true
    readonly itemCode: 'commodity' | 'llull' | 'none'; // default 'commodity' (mapped commodity code)
    readonly shortCodeAttribute?: string; // e.g. 'COMPONENT-ATTRIBUTE20'; absent = sidecar CSV only (OQ-S3D-10)
  };
  readonly steel: {
    readonly routes: readonly ('cis2' | 'sdnf')[];
    readonly cardinalPoints: readonly number[] /* [1..10] */;
    readonly sdnfVersion: '3.0';
  };
  readonly equipment: {
    readonly nozzleDirection: 'outward'; // fixed: llull ports point out of the equipment
    readonly geometry: 'step' | 'none'; // SAT: OQ-S3D-06
    readonly catalogMode: 'reference' | 'catalog_pack';
    readonly bulkloadMode: 'append'; // 'delete_replace' refused (S3D_BULKLOAD_MODE)
    readonly sheetFormat: 'csv' | 'xlsx';
  };
  readonly naming: { readonly maxNameLength: number /* 30 */; readonly forbiddenCharacters: string /* \/:*?"<>| */ };
  readonly severity: Readonly<Record<string /* rule id */, 'error' | 'warning' | 'info'>>; // overrides (FR-S3D-25)
}
```

Defaults (`DEFAULT_S3D_PROFILE`, each documented in the command description, AF-31): version "14", length mm, NPD
in, offset (0, 0, 0), rotation 0, mode `site_placement`, limit 1 × 10⁵ m, IFC4, 50 000 facets, PCF bore INCH /
coords MM, strict SKEY, item code `commodity`, steel `["cis2"]`, cardinal points 1–10, SDNF 3.0, geometry `step`,
catalog mode `reference`, Append, CSV sheets, 30 characters, `\/:*?"<>|`.

### 3.2 Mapping tables

```ts
export type MappingTableKind =
  | 'spec'
  | 'component'
  | 'size'
  | 'section'
  | 'material'
  | 'member_type'
  | 'codelist'
  | 'equipment_class'
  | 'hierarchy';
export interface MappingTable {
  readonly kind: MappingTableKind;
  readonly rows: readonly Readonly<Record<string, string | number | boolean>>[]; // sorted by key columns
  readonly source: { readonly name: string; readonly sha256: string; readonly format: 'csv' | 'json' | 'xlsx' };
  readonly unverified: boolean; // true for the shipped example table and for rows the agent typed (AF-32)
}
```

| Table             | Key columns                                                                                                                    | Value columns                                                                                  | Used by                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| `spec`            | `llullSpec`                                                                                                                    | `s3dSpec`                                                                                      | S3D-PIP-05, PCF `PIPING-SPEC`      |
| `component`       | `pcfType` (PIPE, ELBOW, TEE, …), `endType` (BW, SW, SC, FL, `*`), `llullKey` (catalogue part key or `*`)                       | `s3dShortCode`, `commodityCode?`, `skey?`                                                      | S3D-PIP-06, ITEM-CODE, sidecar map |
| `size`            | `s3dSpec`, `npdSystem`, `npd`                                                                                                  | — (presence = allowed)                                                                         | S3D-PIP-07, S3D-EQP-03             |
| `section`         | `llullSection`                                                                                                                 | `s3dSection`, `standard?`                                                                      | S3D-STL-01                         |
| `material`        | `llullGrade`                                                                                                                   | `s3dMaterial`, `s3dGrade`                                                                      | S3D-STL-02                         |
| `member_type`     | `llullRole`                                                                                                                    | `s3dTypeCategory`, `s3dType`                                                                   | S3D-STL-03                         |
| `codelist`        | `codelist` (EndPreparation, PressureRating, EndPractice, ScheduleThickness, EndStandard, FlowDirection, NpdUnit), `llullValue` | `s3dValue`, `isDefault`                                                                        | S3D-EQP-04 / 05                    |
| `equipment_class` | `llullClass`                                                                                                                   | `mode` (catalog / designed / imported_shape / catalog_pack), `s3dPartClass?`, `s3dPartNumber?` | S3D-EQP-02                         |
| `hierarchy`       | `llullNode` (code or path)                                                                                                     | `s3dSystemPath` (`Plant\Area\Unit`), `permissionGroup?`                                        | S3D-DAT-01, Pset `S3D_SystemPath`  |

The pack ships `validation/data/mapping_example.json` (authored, illustrative names, `unverified: true`) as a template;
llull never loads it implicitly.

### 3.3 Rules and findings

```ts
export type S3dLayer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';
export type S3dSeverity = 'error' | 'warning' | 'info';
export type S3dRoute = 'reference' | 'steel' | 'piping' | 'equipment' | 'pid';
export interface S3dRule {
  readonly id: string; // 'S3D-STL-01'
  readonly code: string; // 'S3D_STL_SECTION_UNMAPPED'
  readonly routes: readonly S3dRoute[];
  readonly layer: S3dLayer;
  readonly severity: S3dSeverity; // default
  readonly grade: 'L' | 'A' | 'B' | 'C'; // L = decided by llull data alone (closed form or project table / profile value)
  readonly overridable: boolean; // may the profile lower it?
  readonly sources: readonly string[]; // 'S19', ...
  readonly check: (view: S3dRuleView) => readonly S3dFinding[];
}
export interface S3dFinding {
  readonly ruleId: string;
  readonly code: string;
  readonly severity: S3dSeverity;
  readonly layer: S3dLayer;
  readonly grade: S3dRule['grade'];
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly message: string;
  readonly fixHint: string;
}
```

`S3dRuleView` holds the profile, the tables, read-only views of the routes (`ifcView`, `pcfLineViews`, `memberViews`,
`equipmentViews`, `pidLinkFindings`) and, for L0 / L4, the text and the parse of the written files.

## 4. Commands (toolset `plant_interop`)

All carry `@affects / @invariant / @failure` tags; units of physical params are in the descriptions (AF-04).

| Name                   | Kind                         | Params (sketch)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Result `data`                                                                                                                                                                                                                        | Failure codes                                                                                                                                                                 |
| ---------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `set_s3d_profile`      | mutating                     | `z.object({ profile: S3dProfileSchema.partial() /* deep partial merged on the current or default profile */, reset: z.boolean().optional() })`                                                                                                                                                                                                                                                                                                                                                             | `{ profile, changed: string[] /* paths */, hash }`                                                                                                                                                                                   | `S3D_PROFILE_INVALID`, `S3D_PROFILE_SCHEMA`, `S3D_BULKLOAD_MODE`                                                                                                              |
| `import_s3d_mapping`   | mutating (preview read-only) | `z.object({ table: z.enum(MAPPING_TABLES), format: z.enum(['csv','json','xlsx']), content: z.string().optional() /* csv text */, base64: z.string().optional() /* xlsx */, rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))).optional() /* json */, sheet: z.string().optional(), mode: z.enum(['preview','apply']).default('preview'), merge: z.enum(['replace','merge']).default('replace'), sourceName: z.string().optional(), unverified: z.boolean().optional() })` | `{ table, accepted: n, rejected: [{ row, code, column, message }], rows (preview), hash }`                                                                                                                                           | `S3D_MAPPING_TABLE_UNKNOWN`, `S3D_MAPPING_FORMAT`, `S3D_MAPPING_COLUMN`, `S3D_MAPPING_DUPLICATE`, `S3D_MAPPING_EMPTY` (apply with 0 accepted)                                 |
| `check_s3d_export`     | read-only                    | `z.object({ routes: z.array(z.enum(ROUTES)).optional() /* default all present */, scope: z.string().optional() /* hierarchy node */, layers: z.array(z.enum(['L0','L1','L2','L3'])).optional(), minSeverity: z.enum(['info','warning','error']).optional(), limit: z.number().int().optional(), offset: z.number().int().optional() })`                                                                                                                                                                    | `{ status: 'pass' \| 'warn' \| 'fail', counts: { error, warning, info }, byRoute, findings: S3dFinding[], profileHash, tablesHash, rulesRun: n }`                                                                                    | `S3D_PROFILE_MISSING`, `S3D_ROUTE_EMPTY` (no object for any route), `DAT_HIERARCHY_UNKNOWN` (scope)                                                                           |
| `export_s3d_package`   | read-only, kernel-optional   | `z.object({ routes: z.array(z.enum(ROUTES)).optional(), scope: z.string().optional(), force: z.boolean().optional(), forceReason: z.string().min(1).optional(), timestamp: z.string().optional(), previousManifest: z.string().optional() /* V1 change set */, confirmExportControlled })`                                                                                                                                                                                                                 | `{ files: [{ name, route, content \| base64, sha256, bytes }], manifest, report: { status, counts, findings }, forced, reviewRequired, summaryByRoute }`                                                                             | `S3D_PROFILE_MISSING`, `S3D_EXPORT_BLOCKED` (`data.ruleIds`, `data.findings`), `S3D_FORCE_REASON_MISSING`, `S3D_SELFCHECK_FAILED`, `S3D_ROUTE_EMPTY`, `MAT_EXPORT_CONTROLLED` |
| `export_cis2`          | read-only                    | `z.object({ memberIds: z.array(z.string()).optional(), scope: z.string().optional(), view: z.enum(['design']).default('design') /* 'analysis' V2 */, fileName: z.string().optional(), timestamp: z.string().optional(), force, forceReason, confirmExportControlled })`                                                                                                                                                                                                                                    | `{ filename, step /* text */, sha256, schema: 'STRUCTURAL_FRAME_SCHEMA', memberCount, sections: Record<name, n>, grades, cardinalPoint, unitsLength, selfCheck: { ok, members, unresolvedRefs }, findings, forced, reviewRequired }` | as `export_s3d_package`; `S3D_STL_NONE` (no member)                                                                                                                           |
| `export_sdnf` (V1)     | read-only                    | `z.object({ version: z.literal('3.0'), memberIds, scope, packets: z.array(z.enum(['00','10','20'])).optional(), units: z.enum(['millimeters','meters']).optional(), force, forceReason, confirmExportControlled })`                                                                                                                                                                                                                                                                                        | `{ filename, text, sha256, packets, memberCount, plateCount, maxLineLength, selfCheck, findings }`                                                                                                                                   | as above                                                                                                                                                                      |
| `export_ifc` (changed) | read-only                    | new `profile: z.enum(['s3d']).optional()` (+ `force`, `forceReason`); with `profile` the `schema` must be `IFC4` (V1 also `IFC2X3`)                                                                                                                                                                                                                                                                                                                                                                        | adds `data.s3d = { lengthUnit, sitePlacementMm, bboxModelM, bboxPlantM, ifc4x3EntityCount, proxies, findings, selfCheck }`                                                                                                           | `S3D_PROFILE_SCHEMA` (IFC4X3_ADD2 with profile), `S3D_PROFILE_MISSING`, `S3D_EXPORT_BLOCKED`                                                                                  |
| `export_pcf` (changed) | read-only                    | new `profile: z.enum(['s3d']).optional()` (+ `force`, `forceReason`); overrides `units`, sets `strictSkey` from the profile                                                                                                                                                                                                                                                                                                                                                                                | per file adds `s3d = { spec, boreValues, itemCodeCoverage: 'all' \| 'none', sidecar: { name, content }, findings }`, `selfCheck`                                                                                                     | `S3D_EXPORT_BLOCKED`, existing `ISO_*` codes                                                                                                                                  |

`check_s3d_export` and the exports run the **same** rule list; an export runs L0–L4 on its own route only.

## 5. Algorithms

### 5.1 Layers and the engine (TR-S3D-04)

```
check(view, routes, layers):
  rules = ALL_RULES filtered by route ∈ routes and layer ∈ layers
  findings = rules.flatMap(rule => rule.check(view)).map(withSeverityOverride(profile.severity))
  sort by severity (error, warning, info), route, ruleId, natural(ids[0])
  status = any error ? 'fail' : any warning ? 'warn' : 'pass'
```

- **L0 syntax / schema** runs on the text the writer produced, before it is returned: header lines, schema string,
  entity names against the schema's entity list, record shapes, line length. A writer bug is an L0 finding, never a
  thrown exception (`CMD_THREW` is a test failure).
- **L1 model integrity** runs on llull views: geometry (degenerate members, zero-length pipes), ids, tags, ports,
  connectivity; it reuses `check_piping`, `check_plant_data` and the nozzle checks of 03 EQP (their codes are kept in
  `sourceCode`).
- **L2 target profile** runs on views plus the profile: schema choice, coordinates, names, SKEYs, cardinal points,
  conventions.
- **L3 mapping** runs on views plus the tables: every lookup that would fall back or be skipped on the target side.
- **L4 self-check** re-parses the written text with an independent reader (§5.12) and compares counts by type, ids /
  GUIDs, names and key values with the view the writer used.

**Severity policy** (FR-S3D-24): the default severity is `error` only when the rule's grade is `L` (the condition is
decided by llull data: a closed form, the project's own table or profile) or `A`; rules backed only by B / C evidence
default to `warning` or `info`. Exception: L0 format rules are errors at any grade (a file that breaks the format as
documented is never useful), and the profile's own conservative refusals (IFC4X3) are refusals, not findings. The grade
of the **evidence that Smart 3D needs it** is shown on every finding.

### 5.2 Export gate and force (TR-S3D-05)

```
findings = run L0–L3 for the route(s)
if errors(findings) and not force        -> refuse S3D_EXPORT_BLOCKED, data.ruleIds (sorted, unique), data.findings
if force and forceReason is empty         -> refuse S3D_FORCE_REASON_MISSING
write; run L0 on the text and L4 on the parse
if any L0 or L4 error                     -> refuse S3D_SELFCHECK_FAILED (not forceable; nothing returned)
return files, findings, forced = force && errors(findings) > 0, reviewRequired = forced || any grade-C warning
```

The manifest of a forced export lists `forced: true`, `forceReason`, and the forced rule ids with their counts.

### 5.3 IFC S3D profile (TR-S3D-06)

- **Schema**: `IFC4`; the writer path is today's IFC4 path. Entities that exist only in IFC4X3 (`IfcFacility`,
  `IfcFacilityPart`, `IfcFacilityPartCommon`, and every entity absent from the IFC4 schema list in
  `data/ifc4_entity_names.json`, generated from IfcOpenShell's IFC4 schema at M2) are an L0 error S3D-REF-02.
- **Origin**: `site_placement` writes the IfcSite `ObjectPlacement` as `IfcAxis2Placement3D` at
  `offsetM × 1000` (mm, the IFC length unit) with `RefDirection (cos θ, sin θ, 0)`, θ = `rotationDeg`; every other
  placement stays relative, so resolved coordinates are plant coordinates. `IfcMapConversion` is not written (does not
  exist in IFC2X3; no evidence SIP reads it, S3D-REF-12). `data.s3d.bboxPlantM = R(θ)·bboxModelM + offsetM` (axis-aligned
  box of the rotated corners).
- **Names**: `Name` = tag, else mark, else llull id; names are trimmed and checked against the naming rules (S3D-GEN-06 / 07).
- **Properties**: all `Pset_llull*` values written as `IfcPropertySingleValue` with `IfcLabel`, `IfcReal`,
  `IfcInteger` or `IfcBoolean`; a list or table value is joined into a label with `; ` and flagged S3D-REF-09 (info,
  because the writer already simplified it).
- **System path**: `Pset_llullS3D.S3D_SystemPath` on every product whose plant object maps through the `hierarchy` table;
  Site / Building names take the mapped Plant / Area names (S3D-REF-13); storeys stay the llull levels.
- **Equipment**: IFC4 keeps `IfcBuildingElementProxy` (+ `ObjectType` = plant class) unless the class has an IFC4
  mapping (`IfcTank`, `IfcPump` exist in IFC4); every proxy is listed (S3D-REF-10).

### 5.4 PCF S3D profile (TR-S3D-07)

- `PIPING-SPEC` = `spec` table value of the line's llull spec (S3D-PIP-05).
- **Bore**: nominal size of the end in the profile NPD system: DN → NPS through the llull nominal-size table
  (`plant/catalog/nominal.ts`, `npsToDn` / pairing), written as the NPS label (`4`, `1-1/2` written `1.5`) for INCH, the
  DN integer for MM. The value must be a row of the `size` table for the mapped spec (S3D-PIP-07). This replaces today's
  value conversion only under the profile.
- `ITEM-CODE` = the `component` row's `commodityCode` (`itemCode: "commodity"`) or the llull item code (`"llull"`), on
  every component or none (S3D-PIP-09); the MATERIALS block follows the same choice.
- `SKEY`: the confirmed llull key or the `component` row's `skey`; `strictSkey` from the profile.
- Coordinates: model coordinates rotated and offset as in §5.3, in the profile coords unit (0.1 mm / 4 decimals in).
- **Sidecar** `<line>.s3dmap.csv`: `componentId, pcfType, endType, npd, s3dSpec, s3dShortCode, commodityCode` — the
  short codes a converter needs, kept out of the PCF unless `shortCodeAttribute` names a slot (OQ-S3D-10; S3D-PIP-16
  refuses slots 1–10 when `stressModelId` is used).
- Each file's result says `handoff: true` and the info S3D-PIP-01.

### 5.5 Steel member view (TR-S3D-08)

For a member with ends `p0`, `p1` (document units → mm), axis `a = (p1 − p0)/|p1 − p0|`:

- **Reference direction** (llull's convention, `add_steel_member` description): non-vertical members use the depth
  direction `d0 = normalise(Z − (Z·a)a)`; vertical members use `d0 = +X`. The verticality threshold and the frame are
  taken from the same frame function `sweptSolids` (`ifcIndustrialExport.ts`) uses, so IFC, CIS/2 and SDNF agree.
- **Orientation vector** `o = rotate(d0, a, roll)` (right-hand rotation about `a`); rules: `| |o| − 1 | ≤ 1e-9`,
  `|o·a| ≤ 1e-6` (S3D-STL-06).
- **Frame** `(a, o, a × o)`, determinant +1 by construction; an imported member whose stored frame has determinant −1 is
  S3D-STL-07.
- **Cardinal point**: llull's axis is the centre of the section bounding box (the IFC parametric profile position) →
  cardinal point **5**; for doubly symmetric sections 5 coincides with the centroid (10). Written as 5; S3D-STL-08 warns
  when 5 is not in `profile.steel.cardinalPoints`.
- **SDNF rotation**: 0 when `o` is written as the orientation vector (always, FR-S3D-12), so rotation quantisation is
  not needed (S3D-STL-16 info states it).

### 5.6 CIS/2 writer (TR-S3D-09)

ISO 10303-21 text, `FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'))`, `FILE_DESCRIPTION(('CIS/2 LPM6 design model'),'2;1')`
(grade C wording), header timestamp from the param. Body (minimal design-model chain, entity names **grade C, to be
fixed against the LPM6 documentation before M4 starts**, OQ-S3D-04; the authored skeleton is
`validation/data/cis2_design_skeleton.stp`):

1. context: project, structure, length unit (`si_unit` milli metre), plane-angle unit, provenance
   (application, person and organisation);
2. one section profile per distinct mapped section name, referenced by name (catalogue section), one material per
   mapped grade;
3. per member: a design part (prismatic, section + material), a linear structural member with the role mapped through
   `member_type`, axis start / end points (plant coordinates, §5.3 transform), the orientation vector `o`, cardinal
   point 5, and a persistent `global_unique_id` derived from `cis2:<memberId>`;
4. entity instance numbers assigned in a fixed traversal order (members by natural id), so two exports are identical.

The reader `cis2Read.ts` (on `@lib/stepRead`) resolves every `#n`, rebuilds members, and returns
`{ members, sections, grades, unresolvedRefs }` for L4.

### 5.7 SDNF 3.0 writer (TR-S3D-10, V1)

Packet 00 first and once (title, firm, client, structure id, project id, date, time, revision, issue code), Packet 10
header with the length unit name and the member count, then per member: record 1 (id, cardinal point, status, class,
type, piece mark), record 2 (section, grade, rotation 0, mirror 0 0), record 3 (orientation vector, start, end, cutbacks
0 0), offsets 0, releases from `startJoint` / `endJoint` (pinned → rotational releases). String fields quoted; no line
over 132 characters; `#` and `"` never inside a value (substituted, S3D-STL-14). Field order is **grade B / C** from
AVEVA, Tekla, CATIA and kupdf extracts [S23–S26]: the writer is not released before one record layout is confirmed
against the AVEVA E3D SDNF format page or an E3D import (OQ in validation, VC-S3D-09 not gated).

### 5.8 Equipment package (TR-S3D-11)

- **equipment sheet** (one row per equipment plant object, natural order of tags): `Tag, Class, S3dPartClass,
S3dPartNumber, Mode, SystemPath, PermissionGroup, E_m, N_m, El_m, RotationDeg, DatumDescription, OperatingWeight_kg,
GeometryFile, Unverified`. Position = equipment datum (plan location, bottom of support) in plant coordinates.
- **nozzle sheet**: `EquipmentTag, NozzleMark, PortId, E_m, N_m, El_m, DirX, DirY, DirZ, SecX, SecY, SecZ, NPD,
NpdUnit, EndPreparation, PressureRating, EndPractice, ScheduleThickness, EndStandard, FlowDirection, PipingSpec,
Defaulted`. Direction = llull port direction (unit, out of the equipment, FR-S3D-16); secondary vector = the
  equipment's local +Z projected perpendicular to the direction, or local +X when parallel.
  `EndPreparation` = codelist(`facing`), `PressureRating` = codelist(`rating`), `FlowDirection` = codelist(`in` when
  every connected line has the equipment as `to`, `out` when as `from`, `both` otherwise or unconnected → S3D-EQP-08),
  `EndPractice`, `ScheduleThickness`, `EndStandard` = the codelist row with `isDefault` (flagged in `Defaulted`,
  S3D-EQP-05).
- **hierarchy sheet**: `LlullNode, Kind, S3dSystemPath, PermissionGroup` for every node used.
- **geometry**: one STEP AP242 file per tag through `export_step_ap242` with the equipment body at its **local datum**
  (the equipment's own frame, nozzles included), file name `sanitise(tag) + '.stp'` (forbidden characters → `_`;
  collisions after sanitising are S3D-EQP-09).

### 5.9 Catalog pack (TR-S3D-12, V1)

For classes with `mode: catalog_pack`: one codelist workbook (new codelist values only) and one part-class workbook per
class, each sheet with `Head` / `Start` / `End` rows, data rows between `Start` and `End`, unique part numbers;
`LOAD_ORDER.txt` lists codelists first, then parts, mode Append, and "exit Bulkload after each run" [S14, S45–S47].
The column layout is **grade C** (OQ-S3D-09); the writer is released only after a licensed check.

### 5.10 P&ID consistency (TR-S3D-13)

Run `check_pid_3d` through `execute`; map `P3D_UNPLACED` and `P3D_NOT_IN_PID` on equipment to S3D-PID-01, on lines to
S3D-PID-03, size or nozzle-count differences to S3D-PID-02, keep the original code in `sourceCode`. No P&ID in the
document → S3D-PID-05 info and the route is skipped.

### 5.11 Package and manifest (TR-S3D-14)

Order of work: check (L0–L3, all routes) → gate (§5.2) → route exporters through `execute` with the profile →
sheets → L0 / L4 per file → manifest → report. The manifest (`manifest.json`, canonical JSON, keys sorted):

```json
{
  "format": "llull-s3d-package/1",
  "target": { "product": "smart3d", "alsoKnownAs": "Octave Forte 3D", "version": "14", "sipVersion": "17" },
  "units": { "length": "mm", "npdSystem": "in", "angle": "deg" },
  "coordinateSystem": { "axes": "E,N,El (Z up)", "offsetM": [0, 0, 0], "rotationDeg": 0, "mode": "site_placement" },
  "conventions": {
    "nozzleDirection": "outward unit vector at the flange face",
    "cardinalPoint": 5,
    "pcf": "hand-off, not a native Smart 3D import"
  },
  "profileHash": "sha256:…",
  "tables": [{ "kind": "section", "sha256": "…", "rows": 0, "unverified": false }],
  "files": [{ "name": "reference/unit.ifc", "route": "reference", "sha256": "…", "bytes": 0, "schema": "IFC4" }],
  "loadOrder": ["reference", "steel", "equipment", "piping", "pid"],
  "validation": { "status": "pass", "counts": { "error": 0, "warning": 0, "info": 0 }, "report": "validation-report.json" },
  "forced": false,
  "forceReason": null,
  "forcedRules": [],
  "unconfirmed": ["OQ-S3D-01", "OQ-S3D-04"],
  "generator": "llull",
  "timestamp": "1970-01-01T00:00:00"
}
```

### 5.12 Self-check readers (TR-S3D-15)

| Route         | Reader                                            | Compared                                                                                                |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| reference IFC | `@lib/stepRead` + the `ifc_summary` counting code | schema string, unit, products by class, GlobalIds (unique, 22 characters, equal to the writer's), names |
| PCF           | the `import_pcf` parser (preview)                 | `PIPELINE-REFERENCE`, `PIPING-SPEC`, counts by type, bores, ITEM-CODE coverage                          |
| CIS/2         | `cis2Read` on `@lib/stepRead`                     | members, section and grade names, GUIDs, unresolved references = 0                                      |
| SDNF          | `sdnfRead`                                        | packet order, member count = header count, line lengths                                                 |
| sheets        | `@lib/csvRead` / `@lib/xlsxRead`                  | row counts, key columns, header row                                                                     |
| DEXPI         | `import_dexpi` preview                            | equipment and nozzle tag lists                                                                          |

### 5.13 Change set (TR-S3D-17, V1)

Compare object keys (tag or llull id) and content hashes per object with `previousManifest.objects`; classify new /
changed / unchanged / deleted; write `changes.csv` and list deleted keys explicitly (S3D-DAT-08).

## 6. Rule catalogue

Grade = evidence that the target needs the rule (`L` = decided by llull data: closed form, project table or profile
value). Severity = default (§5.1). Routes: R reference, S steel, P piping, E equipment, D data (runs with the equipment route, and on every plant object any route writes; a model object without a plant object is checked by D only when it is equipment), I P&ID.

| Rule       | TR  | Route   | Check                                                                                                                        | Layer | Severity            | Grade            | Code                         |
| ---------- | --- | ------- | ---------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------- | ---------------- | ---------------------------- |
| S3D-GEN-01 | 20  | all     | an S3D profile is set                                                                                                        | L1    | error               | L                | `S3D_PROFILE_MISSING`        |
| S3D-GEN-02 | 20  | all     | document length unit known; every written file declares its unit                                                             | L1    | error               | L (B [S12])      | `S3D_UNITS_UNDECLARED`       |
| S3D-GEN-03 | 20  | R S P E | a coordinate after offset exceeds `coordinateLimitM`                                                                         | L2    | warning             | C [S10, S16]     | `S3D_COORD_LARGE`            |
| S3D-GEN-04 | 20  | all     | model extent < 10 or > 10⁷ length units (likely mm / m mix-up)                                                               | L1    | warning             | C                | `S3D_UNITS_SUSPECT`          |
| S3D-GEN-05 | 20  | R S P E | offset is zero and the model minimum lies > 1 km from the origin                                                             | L2    | info                | C                | `S3D_ORIGIN_UNDECLARED`      |
| S3D-GEN-06 | 20  | all     | names / tags without leading or trailing space or a forbidden character                                                      | L2    | error               | L                | `S3D_NAME_CHARS`             |
| S3D-GEN-07 | 20  | all     | name length ≤ `maxNameLength` (Area / Unit names, tags)                                                                      | L2    | warning             | C [S53]          | `S3D_NAME_LENGTH`            |
| S3D-GEN-08 | 20  | all     | two in-memory writes give the same GUIDs / ids                                                                               | L4    | error               | L                | `S3D_ID_UNSTABLE`            |
| S3D-GEN-09 | 20  | all     | export-controlled document confirmed                                                                                         | L1    | error               | L                | `MAT_EXPORT_CONTROLLED`      |
| S3D-GEN-10 | 20  | all     | a mapping row is never used                                                                                                  | L3    | info                | L                | `S3D_MAP_UNUSED`             |
| S3D-GEN-11 | 20  | all     | a mapping table used is `unverified`                                                                                         | L3    | warning             | L                | `S3D_MAP_UNVERIFIED`         |
| S3D-GEN-12 | 20  | all     | the written file re-parses                                                                                                   | L4    | error (unforceable) | L                | `S3D_SELFCHECK_PARSE`        |
| S3D-GEN-13 | 20  | all     | re-parsed counts, ids, names equal the model view                                                                            | L4    | error (unforceable) | L                | `S3D_SELFCHECK_MISMATCH`     |
| S3D-GEN-14 | 20  | all     | export was forced (lists the forced rules)                                                                                   | —     | info                | L                | `S3D_FORCED`                 |
| S3D-GEN-15 | 20  | all     | a rule severity is overridden by the profile                                                                                 | —     | info                | L                | `S3D_SEVERITY_OVERRIDDEN`    |
| S3D-REF-01 | 21  | R       | `FILE_SCHEMA` ∈ {IFC4, IFC2X3}                                                                                               | L0    | error               | B [S7, S9]       | `S3D_REF_SCHEMA`             |
| S3D-REF-02 | 21  | R       | every entity name belongs to the chosen schema (no IFC4X3-only entity)                                                       | L0    | error               | L                | `S3D_REF_ENTITY_SCHEMA`      |
| S3D-REF-03 | 21  | R       | exactly one length unit in the unit assignment                                                                               | L0    | error               | L                | `S3D_REF_UNITS`              |
| S3D-REF-04 | 21  | R       | every product with a body has a non-empty Name                                                                               | L1    | warning             | C [S10]          | `S3D_REF_NAME_EMPTY`         |
| S3D-REF-05 | 21  | R       | GlobalIds unique, 22 characters of the IFC base-64 alphabet                                                                  | L4    | error               | A [08 S2, S3]    | `S3D_REF_GUID`               |
| S3D-REF-06 | 21  | R       | a product has no body representation                                                                                         | L1    | warning             | L                | `S3D_REF_NO_BODY`            |
| S3D-REF-07 | 21  | R       | a tessellated body is open or has zero-area triangles                                                                        | L1    | warning             | C                | `S3D_REF_OPEN_BODY`          |
| S3D-REF-08 | 21  | R       | facets per product > `maxFacetsPerProduct`                                                                                   | L2    | warning             | B [S13]          | `S3D_REF_FACETS`             |
| S3D-REF-09 | 21  | R       | a property value had to be simplified to a single label                                                                      | L2    | info                | C [S10]          | `S3D_REF_PSET_COMPLEX`       |
| S3D-REF-10 | 21  | R       | equipment written as `IfcBuildingElementProxy`                                                                               | L2    | info                | C                | `S3D_REF_PROXY`              |
| S3D-REF-11 | 21  | R       | a body has no surface style (colour)                                                                                         | L2    | info                | C                | `S3D_REF_NO_STYLE`           |
| S3D-REF-12 | 21  | R       | georeferencing (`IfcMapConversion`) not written; offset in the site placement                                                | L2    | info                | C                | `S3D_REF_GEOREF_IGNORED`     |
| S3D-REF-13 | 21  | R       | spatial names differ from the mapped S3D system names                                                                        | L3    | info                | C                | `S3D_REF_SPATIAL_NAMES`      |
| S3D-STL-01 | 22  | S       | member section has a `section` row                                                                                           | L3    | error               | L (B [S19])      | `S3D_STL_SECTION_UNMAPPED`   |
| S3D-STL-02 | 22  | S       | member grade has a `material` row                                                                                            | L3    | error               | L (B [S19])      | `S3D_STL_GRADE_UNMAPPED`     |
| S3D-STL-03 | 22  | S       | member role has a `member_type` row                                                                                          | L3    | warning             | B [S19]          | `S3D_STL_TYPE_UNMAPPED`      |
| S3D-STL-04 | 22  | S       | member is straight and prismatic (2 end points, one catalogue section)                                                       | L1    | error               | L (B [S29])      | `S3D_STL_NOT_PRISMATIC`      |
| S3D-STL-05 | 22  | S       | axis length ≥ 1 mm                                                                                                           | L1    | error               | L                | `S3D_STL_DEGENERATE`         |
| S3D-STL-06 | 22  | S       | orientation vector unit and not parallel to the axis (§5.5)                                                                  | L1    | error               | L                | `S3D_STL_ORIENTATION`        |
| S3D-STL-07 | 22  | S       | member frame right-handed (no mirroring)                                                                                     | L1    | error               | L                | `S3D_STL_MIRRORED`           |
| S3D-STL-08 | 22  | S       | written cardinal point ∈ `cardinalPoints`                                                                                    | L2    | warning             | C (OQ-S3D-05)    | `S3D_STL_CARDINAL`           |
| S3D-STL-09 | 22  | S       | member ids unique; GUID derived from the member id                                                                           | L1    | error               | L                | `S3D_STL_ID`                 |
| S3D-STL-10 | 22  | S       | plates, gratings, stairs, ladders, railings not exported natively (go to the reference IFC)                                  | L2    | info                | C                | `S3D_STL_NOT_NATIVE`         |
| S3D-STL-11 | 22  | S       | _Import Structure_ creates, does not update: re-import may duplicate                                                         | L2    | info                | B [S20]          | `S3D_STL_CREATE_ONLY`        |
| S3D-STL-12 | 22  | S       | CIS/2 header: schema `STRUCTURAL_FRAME_SCHEMA`, description names the design view                                            | L0    | error               | L                | `S3D_CIS2_HEADER`            |
| S3D-STL-13 | 22  | S       | every CIS/2 `#n` reference resolves                                                                                          | L4    | error               | L                | `S3D_CIS2_REFERENCE`         |
| S3D-STL-14 | 22  | S       | SDNF lines ≤ 132 characters; no `"` or `#` inside a value                                                                    | L0    | error               | B [S23]          | `S3D_SDNF_SYNTAX`            |
| S3D-STL-15 | 22  | S       | SDNF Packet 00 first and once; header member count = records                                                                 | L0    | error               | B [S25, S23]     | `S3D_SDNF_PACKETS`           |
| S3D-STL-16 | 22  | S       | SDNF roll written as an orientation vector, rotation 0                                                                       | L2    | info                | B [S26]          | `S3D_SDNF_ROLL_VECTOR`       |
| S3D-STL-17 | 22  | S       | SDNF unit ∈ {millimeters, meters, inches, feet}                                                                              | L0    | error               | B [S26]          | `S3D_SDNF_UNITS`             |
| S3D-PIP-01 | 23  | P       | PCF is a hand-off, not a native Smart 3D import                                                                              | —     | info                | C [S1, S39]      | `S3D_PIP_HANDOFF`            |
| S3D-PIP-02 | 23  | P       | header: ISOGEN-FILES, UNITS-BORE, UNITS-CO-ORDS, UNITS-BOLT-DIA, UNITS-BOLT-LENGTH; UNITS-WEIGHT when a WEIGHT record exists | L0    | error               | A [S30–S33]      | `S3D_PCF_HEADER`             |
| S3D-PIP-03 | 23  | P       | one PIPELINE-REFERENCE per file; no component of another line                                                                | L0    | error               | B [S36]          | `S3D_PCF_FOREIGN`            |
| S3D-PIP-04 | 23  | P       | END-POINT / CENTRE-POINT / BRANCH1-POINT counts per component type                                                           | L0    | error               | A [S30, S31]     | `S3D_PCF_GEOMETRY`           |
| S3D-PIP-05 | 23  | P       | line spec has a `spec` row                                                                                                   | L3    | error               | L (B [S36, S39]) | `S3D_PIP_SPEC_UNMAPPED`      |
| S3D-PIP-06 | 23  | P       | component (type, end, key) has a `component` row                                                                             | L3    | error               | L (C [S37])      | `S3D_PIP_COMPONENT_UNMAPPED` |
| S3D-PIP-07 | 23  | P       | each end's nominal size is a `size` row of the mapped spec                                                                   | L3    | error               | L (B [S14, S37]) | `S3D_PIP_SIZE_NOT_IN_SPEC`   |
| S3D-PIP-08 | 23  | P       | fittings, flanges, valves, reducers carry a SKEY                                                                             | L2    | warning             | B [S36, S38]     | `S3D_PIP_SKEY_MISSING`       |
| S3D-PIP-09 | 23  | P       | ITEM-CODE on all components or none                                                                                          | L0    | error               | B [S32]          | `S3D_PCF_ITEMCODE_PARTIAL`   |
| S3D-PIP-10 | 23  | P       | a free end that is not a nozzle, tie-in or battery limit                                                                     | L1    | warning             | L                | `S3D_PIP_OPEN_END`           |
| S3D-PIP-11 | 23  | P       | zero-length pipe or duplicate component                                                                                      | L1    | error               | L                | `S3D_PIP_DEGENERATE`         |
| S3D-PIP-12 | 23  | P       | reducer ends differ; tee branch ≤ run; other components equal ends                                                           | L1    | error               | L                | `S3D_PIP_BORE_INCONSISTENT`  |
| S3D-PIP-13 | 23  | P       | bores written as nominal sizes of the profile NPD system                                                                     | L2    | error               | L (B [S14])      | `S3D_PCF_BORE_NOT_NOMINAL`   |
| S3D-PIP-14 | 23  | P       | UNITS-BORE / UNITS-CO-ORDS equal the profile                                                                                 | L2    | warning             | B [S5]           | `S3D_PCF_UNITS`              |
| S3D-PIP-15 | 23  | P       | SUPPORT records present (may not import)                                                                                     | L2    | warning             | B [S36]          | `S3D_PIP_SUPPORTS`           |
| S3D-PIP-16 | 23  | P       | short-code attribute slot collides with stress attributes 1–10                                                               | L1    | error               | L                | `S3D_PCF_ATTR_COLLISION`     |
| S3D-PIP-17 | 23  | P       | legacy line with derived fittings                                                                                            | L1    | warning             | L                | `S3D_PIP_LEGACY`             |
| S3D-PIP-18 | 23  | P       | a routed run no longer derives (`RTE_*` in `sourceCode`)                                                                     | L1    | error               | L                | `S3D_PIP_NOT_DERIVED`        |
| S3D-EQP-01 | 24  | E       | equipment has a tag (plant tag or equipment mark)                                                                            | L1    | error               | L                | `S3D_EQP_UNTAGGED`           |
| S3D-EQP-02 | 24  | E       | equipment has a plant class with an `equipment_class` row (unclassified equipment fails)                                     | L3    | error               | L (C)            | `S3D_EQP_CLASS_UNMAPPED`     |
| S3D-EQP-03 | 24  | E       | nozzle NPD is a `size` row for the profile NPD system                                                                        | L3    | error               | L (B [S14])      | `S3D_EQP_NPD`                |
| S3D-EQP-04 | 24  | E       | nozzle facing, rating, flow direction have `codelist` rows                                                                   | L3    | error               | L (B [S44])      | `S3D_EQP_CODELIST`           |
| S3D-EQP-05 | 24  | E       | end practice / schedule / end standard taken from the codelist default                                                       | L3    | warning             | L                | `S3D_EQP_FIELD_DEFAULTED`    |
| S3D-EQP-06 | 24  | E       | nozzle direction unit (±1e-6) and secondary vector perpendicular                                                             | L1    | error               | L                | `S3D_EQP_NOZZLE_DIR`         |
| S3D-EQP-07 | 24  | E       | nozzle direction convention stated (outward)                                                                                 | L2    | info                | B [S14]          | `S3D_EQP_DIR_CONVENTION`     |
| S3D-EQP-08 | 24  | E       | flow direction not derivable (unconnected or mixed lines)                                                                    | L2    | warning             | B [S44]          | `S3D_EQP_FLOW_UNKNOWN`       |
| S3D-EQP-09 | 24  | E       | one geometry file per tag; sanitised names unique                                                                            | L1    | error               | L (B [S14])      | `S3D_EQP_FILE_NAME`          |
| S3D-EQP-10 | 24  | E       | equipment STEP body is a closed solid                                                                                        | L4    | error               | L                | `S3D_EQP_GEOMETRY_OPEN`      |
| S3D-EQP-11 | 24  | E       | no kernel: geometry files skipped                                                                                            | L1    | warning             | L                | `S3D_EQP_NO_KERNEL`          |
| S3D-EQP-12 | 24  | E       | no SAT writer: _Place Imported Shape_ needs an external conversion                                                           | —     | info                | A [S43]          | `S3D_EQP_NO_SAT`             |
| S3D-EQP-13 | 24  | E       | catalog pack in Append mode only                                                                                             | L0    | error               | A [S14, S45]     | `S3D_BULKLOAD_MODE`          |
| S3D-EQP-14 | 24  | E       | catalog pack: codelists first, rows inside Start / End, unique part numbers, codelist references resolve                     | L0    | error               | B [S46, S47]     | `S3D_BULKLOAD_STRUCTURE`     |
| S3D-DAT-01 | 25  | D       | equipment item or plant object sits at a hierarchy node with a `hierarchy` row                                               | L3    | error               | L (B [S53])      | `S3D_DAT_HIERARCHY_UNMAPPED` |
| S3D-DAT-02 | 25  | D       | equipment placed above unit level                                                                                            | L2    | warning             | C [S53]          | `S3D_DAT_HIERARCHY_DEPTH`    |
| S3D-DAT-03 | 25  | D       | tag unique within the plant (`DAT_TAG_DUPLICATE`)                                                                            | L1    | error               | L (B [S48])      | `S3D_DAT_TAG_DUPLICATE`      |
| S3D-DAT-04 | 25  | D       | `check_plant_data` has a fail finding                                                                                        | L1    | error               | L                | `S3D_DAT_CHECK_FAILED`       |
| S3D-DAT-05 | 25  | D       | unverified property values in the package                                                                                    | L1    | warning             | L                | `S3D_DAT_UNVERIFIED`         |
| S3D-DAT-06 | 25  | D       | manifest has units, coordinate system, NPD system, conventions, files with sha256                                            | L0    | error               | L                | `S3D_MANIFEST_INCOMPLETE`    |
| S3D-DAT-07 | 25  | D       | CFIHOS-like register is unverified                                                                                           | —     | info                | C [S51]          | `S3D_DAT_CFIHOS_UNVERIFIED`  |
| S3D-DAT-08 | 25  | D       | objects deleted since the previous package (V1)                                                                              | L1    | info                | C [S42]          | `S3D_DAT_DELETED`            |
| S3D-PID-01 | 26  | I       | equipment tag in 3D only or in the P&ID only                                                                                 | L2    | warning             | B [S48]          | `S3D_PID_TAG_MISMATCH`       |
| S3D-PID-02 | 26  | I       | nozzle count or NPD differ between P&ID and 3D                                                                               | L2    | warning             | B [S48]          | `S3D_PID_NOZZLE_MISMATCH`    |
| S3D-PID-03 | 26  | I       | line number on one side only or different                                                                                    | L2    | warning             | B [S48]          | `S3D_PID_LINE_MISMATCH`      |
| S3D-PID-04 | 26  | I       | DEXPI is a hand-off, not a Smart 3D import                                                                                   | —     | info                | B [S49, S50]     | `S3D_PID_DEXPI_HANDOFF`      |
| S3D-PID-05 | 26  | I       | no P&ID in the document: route skipped                                                                                       | —     | info                | L                | `S3D_PID_ABSENT`             |

Total: **90 rules** (GEN 15, REF 13, STL 17, PIP 18, EQP 14, DAT 8, PID 5). The same table as data is
`validation/data/s3d_rules.json`; a contract test keeps the code's rule list equal to it.

## 7. Interop and persistence

### 7.1 Package layout

```
manifest.json                    §5.11
validation-report.json           findings of every route, L0–L4
reference/<scope>.ifc            IFC4, S3D profile
steel/<scope>.cis2.stp           CIS/2 LPM6 design model
steel/<scope>.sdnf               SDNF 3.0 (V1, when "sdnf" ∈ profile.steel.routes)
piping/<line>.pcf                one per line, S3D PCF profile
piping/<line>.s3dmap.csv         short codes and commodity codes per component
equipment/equipment.csv|xlsx     §5.8
equipment/nozzles.csv|xlsx
equipment/hierarchy.csv|xlsx
equipment/geometry/<TAG>.stp     one per tag, local datum
pid/<project>.dexpi.xml          DEXPI 1.3 (2.0 on request)
registers/*.csv                  export_handover (generic or cfihos-subset, unverified)
catalog/LOAD_ORDER.txt, *.xlsx   V1 catalog pack (Append only)
```

`--save <dir>` writes `data.files[]` with these relative names (existing `server/src/cli/saveFiles.ts` behaviour).

### 7.2 Persistence

`doc.plant.s3d` is plain JSON in the document; `validate` checks the profile shape, table kinds and key uniqueness;
`restore` fills defaults for a missing profile field (additive). Mapping tables keep the source name and sha256, never the
original file.

## 8. Error codes (command refusals; finding codes are in §6)

| Code                                                                                                                      | Raised by                       | Meaning                                                                                       | Remediation                                                           |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `S3D_PROFILE_MISSING`                                                                                                     | check, exports                  | no `doc.plant.s3d` profile                                                                    | `set_s3d_profile` with the client's values (or `{}` for the defaults) |
| `S3D_PROFILE_INVALID`                                                                                                     | `set_s3d_profile`               | a field fails its schema (paths)                                                              | fix the listed paths                                                  |
| `S3D_PROFILE_SCHEMA`                                                                                                      | `set_s3d_profile`, `export_ifc` | IFC4X3_ADD2 asked for the S3D reference route                                                 | use IFC4 (V1: IFC2X3)                                                 |
| `S3D_BULKLOAD_MODE`                                                                                                       | `set_s3d_profile`               | `delete_replace` requested                                                                    | Append is the only mode                                               |
| `S3D_MAPPING_TABLE_UNKNOWN` / `S3D_MAPPING_FORMAT` / `S3D_MAPPING_COLUMN` / `S3D_MAPPING_DUPLICATE` / `S3D_MAPPING_EMPTY` | `import_s3d_mapping`            | unknown table, unreadable content, unknown or missing column, duplicate key, nothing accepted | columns per §3.2                                                      |
| `S3D_ROUTE_EMPTY`                                                                                                         | check, exports                  | no object for the requested routes / scope                                                    | add objects or change routes                                          |
| `S3D_STL_NONE`                                                                                                            | `export_cis2`, `export_sdnf`    | no steel member in scope                                                                      | —                                                                     |
| `S3D_EXPORT_BLOCKED`                                                                                                      | exports                         | error findings present (`data.ruleIds`, `data.findings`)                                      | fix them, or `force` + `forceReason` (reviewer decision)              |
| `S3D_FORCE_REASON_MISSING`                                                                                                | exports                         | `force` without a reason                                                                      | give `forceReason`                                                    |
| `S3D_SELFCHECK_FAILED`                                                                                                    | exports                         | L0 / L4 error on the written text (never forceable)                                           | report a writer bug; nothing was written                              |
| `MAT_EXPORT_CONTROLLED`, `DAT_HIERARCHY_UNKNOWN`, `ISO_*`, `RTE_*`                                                        | reused                          | as in their packs                                                                             | —                                                                     |

## 9. Performance and robustness budgets

| Operation                                   | Size                                       | Budget                                        |
| ------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| `check_s3d_export` all routes, L0–L3        | 20 000 objects, 2 000 lines, 5 000 members | < 2 s                                         |
| `import_s3d_mapping` preview                | 50 000 rows CSV                            | < 1 s                                         |
| `export_cis2` + L4                          | 5 000 members                              | < 2 s, output linear in members               |
| `export_s3d_package` without geometry files | the first row's model                      | < 15 s (dominated by `export_ifc`, 08 DAT §8) |
| per-tag STEP                                | 200 equipment items                        | kernel-bound; progress reported (AF-40)       |

Findings are paged (`limit`, `offset`); files go through `--save` (AF-12). A malformed table or a writer fault returns a
code, never throws.

## 10. Test strategy, milestones and effort

### 10.1 Tests (mapped to VCs)

| Test                                                  | Kind                                                                                                                                   | VCs            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `tests/unit/plant/interop/s3d/profile.test.ts`        | defaults, merge, IFC4X3 / delete_replace refusals, `is pure`, undo                                                                     | 01, 19         |
| `tests/unit/plant/interop/s3d/mapping.test.ts`        | CSV / JSON / XLSX rows, preview vs apply, duplicates, columns, one feature step                                                        | 21             |
| `tests/unit/plant/interop/s3d/rules.contract.test.ts` | code rule list = `validation/data/s3d_rules.json` (ids, codes, layers, severities, grades)                                             | all            |
| `tests/unit/plant/interop/s3d/rules.test.ts`          | one happy and one failing case per rule on hand-built views (names, hierarchy, units, coordinates)                                     | 15             |
| `tests/unit/plant/interop/s3d/ifcProfile.test.ts`     | SC-S3D-01: schema, unit, no IFC4X3 entity, names, GUIDs, site placement, bbox relation                                                 | 02, 03, 04     |
| `tests/unit/plant/interop/s3d/pcfProfile.test.ts`     | SC-S3D-03: spec name, nominal bores, ITEM-CODE coverage, sidecar, L4 with the `import_pcf` parser; unmapped elbow, size not in spec    | 10, 11, 12     |
| `tests/unit/plant/interop/s3d/steel.test.ts`          | member view (orientation vs the IFC RefDirection of the same member), CIS/2 write + read, SDNF write + read, refusals                  | 06, 07, 08, 09 |
| `tests/unit/plant/interop/s3d/equipment.test.ts`      | sheets, codelists, defaulted flags, file names, kernel and no-kernel paths                                                             | 13, 14         |
| `tests/unit/plant/interop/s3d/package.test.ts`        | manifest content, determinism, force semantics, self-check refusal with a faulty writer stub (registered test command, isolated suite) | 17, 18, 20     |
| `tests/unit/plant/interop/s3d/pid.test.ts`            | `P3D_*` → `S3D_PID_*` mapping                                                                                                          | 16             |
| `tests/unit/plant/interop/s3d/scenarioPlans.test.ts`  | runs `validation/plans/*.json` (steps not `unbuilt`)                                                                                   | all            |
| `tests/golden/plant-s3d-sc-s3d-04`                    | package of SC-S3D-04, id-normalised snapshot, replay equality                                                                          | 18             |
| `tests/unit/contract/toolSchemas` snapshot            | new tools, `profile` params of `export_ifc` / `export_pcf`                                                                             | —              |
| `tests/perf/s3dInterop.bench.ts`                      | §9                                                                                                                                     | 23             |

Coverage 90 / 85 / 90 / 90 on `packages/domain-aec/src/**` (non-negotiable 3).

### 10.2 Delivery plan

| Milestone        | Content                                                                                                                                                                    | Depends on                              | Effort    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------- |
| S3D-M1 core      | slice, profile, mapping import, rule engine, GEN / DAT / PID rules, `check_s3d_export` (L1–L3)                                                                             | 08 DAT, 04 PID                          | 2 weeks   |
| S3D-M2 reference | `export_ifc` S3D profile, REF rules, IFC4 entity list, L0 / L4 for IFC                                                                                                     | M1                                      | 1.5 weeks |
| S3D-M3 piping    | `export_pcf` S3D profile (nominal bore, spec / component / size maps, sidecar), PIP rules, L4 via the PCF parser                                                           | M1, 05 ISO                              | 1.5 weeks |
| S3D-M4 steel     | member view, `export_cis2` + `cis2Read`, STL rules (CIS/2 part) — starts only after the LPM6 entity chain is confirmed from the CIS/2 documentation (OQ-S3D-04 first half) | M1                                      | 2.5 weeks |
| S3D-M5 package   | equipment / nozzle / hierarchy sheets, codelists, per-tag STEP, `export_s3d_package`, manifest, report, golden                                                             | M2–M4, 03 EQP                           | 2 weeks   |
| S3D-M6 (V1)      | `export_sdnf`, IFC2X3 option, catalog pack, change set                                                                                                                     | M5 + licensed confirmations (VC-S3D-22) | 4 weeks   |

MVP (M1–M5) ≈ **9.5 weeks** for one engineer-agent lane; total with V1 ≈ 13.5 weeks.

### 10.3 Stack (C7)

TypeScript throughout: commands and zod schemas must be TS (L1 / L5), the writers sit next to the existing TS IFC /
PCF writers and read the same pure views, and the work is small text generation and lookups with no heavy numerics, so
Rust brings no performance or quality gain (C7: Rust is the default only when equivalent; here the TS location is
required by the layer). Exact equipment geometry goes through the existing native OCCT sidecar via
`export_step_ap242`. No new dependency; XLSX through `@lib/xlsxWrite` / `xlsxRead`, Part 21 through `@lib/stepRead`.
A SAT writer would need a licensed ACIS component and is not part of this plan (OQ-S3D-06).

## 11. Open questions

See FUNCTIONAL_SPEC §11 (OQ-S3D-01 … 14). Technical ones decided here, revisable: site-placement offset (OQ-02),
cardinal point 5 (OQ-05), no COMPONENT-ATTRIBUTE slot by default (OQ-10), STEP per tag instead of SAT (OQ-06).

## 12. References

Sources `S-nn`: [validation/sources.md](validation/sources.md). llull files: those listed in §1 (this repository).

## 13. As built

Built 2026-11-30 (S3D-M1 … M5, plus `export_sdnf` and the change set of M6) in `packages/domain-aec/src/plant/interop/s3d/` (plugin `s3d-interop`, toolset `plant_interop`).
Every VC except VC-S3D-05 / 22 (licence) is a test; the five scenario plans run whole (`scenarioPlans.test.ts`); the code's 90 rules equal `validation/data/s3d_rules.json`
(`rules.contract.test.ts`). Not built: the IFC2X3 option (refused `S3D_PROFILE_SCHEMA`), SDNF Packet 20 plates, the catalog pack writer (§5.9, released only after the licensed
check of OQ-S3D-09; S3D-EQP-14 checks a pack's structure if one is written), the CIS/2 analysis model and SAT (V2).

### 13.1 Core (S3D-M1)

- **Files**: `model.ts`, `profileSchema.ts`, `profileMerge.ts`, `validate.ts`, `view.ts` (profile view, `lookupRow` exact-before-wildcard, the checker port other plugins' exporters call),
  `mapping/{tables,rowsSource}.ts`, `views/{objects,extent,names}.ts`, `rules/{types,define,engine,gate,catalog,gen,dat,pid}.ts`, `commands/{setS3dProfile,importS3dMapping,checkS3dExport}.ts`, `plugin.ts`
  (document extension: validate + restore filling missing profile defaults; no `carry`, the slice is written by recipe steps).
- **`set_s3d_profile`**: `profile` optional (`{}` = the named defaults); the patch schema accepts `IFC4X3_ADD2` and `delete_replace` so the command refuses them by code (`S3D_PROFILE_SCHEMA`,
  `S3D_BULKLOAD_MODE`); a zod-invalid value is the generic invalid-params refusal, `S3D_PROFILE_INVALID` covers ranges, shapes and illegal severity overrides.
- **Overridable** (the JSON has no column): a rule may be lowered only when its grade is B or C and it is forceable; raising is always allowed; each applied override is an S3D-GEN-15 info.
- **L0 / L4 are never overridable** (review round): `defineRule` sets `overridable` false for layer L0 / L4 whatever the grade; `set_s3d_profile` refuses lowering one (`S3D_PROFILE_INVALID`, path `profile.severity.<id>`) and the engine ignores such an override, so `selfCheckGate` always sees the default severity.
- **Export-control confirmation and scope reach the rules** (review round): `export_ifc` / `export_pcf` with profile s3d pass `exportControlConfirmed` and the `plant.scope` ids into the rule view; a forced export re-runs the meta layer with `forcedRules` (S3D-GEN-14); without the installed checker (`s3dCheckerInstalled()`) they refuse `S3D_PARAM_INVALID`.
- **previousManifest bound** (review round): text at most 16 MB (param `.max`, refused before parsing), at most 200000 objects, keys up to 1024 characters; over a bound is `S3D_PARAM_INVALID`. Finding order uses ordinal string comparison (no locale), so bytes do not depend on the host ICU.
- **`import_s3d_mapping`**: apply needs a profile (`S3D_PROFILE_MISSING`); apply with some rows rejected stores the accepted ones and lists the rest; an unknown column is reported once at the header and dropped;
  `S3D_MAPPING_TABLE_UNKNOWN` cannot occur (`table` is an enum).
- **Rules**: D rules run on the equipment route; S3D-DAT-04 takes only `fail` findings of `check_plant_data` (a legacy pipe without a plant object is a `warn` there); S3D-DAT-01 is an error for
  unclassified equipment (SC-S3D-05). S3D-PID-01..03 map `check_pid_3d` findings by object kind (equipment → 01, nozzle or size → 02, line / inline / other → 03); `P3D_CLASS_MISMATCH` is not mapped
  (Correlate with Design Basis matches by name, §5.10). GEN-10 traces the section, material, member_type, spec and equipment_class tables. GEN-02 / 08 / 12 / 13 and DAT-06 / 07 / 08 read the written
  files (`selfCheck`, `meta.unitDeclared`, `changes.csv`, `registers/*`).
- **Routes**: `check_s3d_export` defaults to the routes with objects in the model; a requested route with none is skipped, `S3D_ROUTE_EMPTY` when no requested route has objects.

### 13.2 Steel route (S3D-M4, `export_sdnf` from M6)

- **Files**: `plant/interop/s3d/steel/{memberView,cis2Write,cis2Read,sdnfWrite,sdnfRead,steelNames,steelParse,steelVerify,steelExport}.ts`,
  `commands/{exportCis2,exportSdnf}.ts`, `rules/stl.ts`. Tests: `tests/unit/plant/interop/s3d/steel.test.ts`.
- **CIS/2 entity chain: NOT confirmed (OQ-S3D-04, first half).** On 2026-11-30 an attempt to fetch the LPM6 EXPRESS schema from public
  sources failed: the session proxy reaches `raw.githubusercontent.com`, but no CIS/2 `STRUCTURAL_FRAME_SCHEMA` file was found there
  (guessed stepcode / usnistgov paths returned 404) and the NIST, Georgia Tech and search hosts are not reachable. The writer therefore
  emits the authored skeleton chain (`validation/data/cis2_design_skeleton.stp`), grade C: `LENGTH_UNIT`, `SI_UNIT`, `PLANE_ANGLE_UNIT`,
  `MANAGED_APPLICATION_INSTALLATION`, `PROJECT`, `STRUCTURE`, `SECTION_PROFILE`, `MATERIAL`, `CARTESIAN_POINT`, `DIRECTION`,
  `AXIS2_PLACEMENT_3D`, `DESIGN_PART`, `ASSEMBLY_DESIGN_STRUCTURAL_MEMBER_LINEAR`, `GLOBAL_UNIQUE_ID`. Attribute lists beyond the skeleton are llull's
  own: `DESIGN_PART($,id,mark,#section,#material)`; `ASSEMBLY_DESIGN_STRUCTURAL_MEMBER_LINEAR(#part,id,type,cardinalPoint,#frame,#endPoint)`;
  `AXIS2_PLACEMENT_3D(name,#start,#axis,#orientation)`; `GLOBAL_UNIQUE_ID(#member,guid)`. `data.entityChain` of `export_cis2` says so. Part 21
  syntax, `FILE_SCHEMA`, instance numbering and GUIDs are gated; entity names are not.
- **Orientation vector** (deviation from §5.5 as written): the vector written is the sweep-frame profile X axis `u`, which is the IFC
  `RefDirection` of the same member (`framePlacement(..., frame.d, frame.u)`), as VC-S3D-08 requires. §5.5's `o = rotate(d0, a, roll)`
  with `d0` = depth direction describes the profile Y axis (`v` in `sweepFrame`, exposed as `depth` in the member view), which for a vertical
  column at roll 0 is +X (the skeleton's value); `u` for the same column is (0, -1, 0). IFC and SDNF/CIS/2 agree to the 6 decimals IFC writes
  directions with; the files carry 10 decimals. Which axis Smart 3D / AVEVA read as "orientation" is OQ-S3D-05 and unconfirmed.
- **SDNF 3.0 field order** (grade B / C, `data.fieldOrder`): `00`, title, firm, client, structure id, project id, `"date" "time"`, revision 1, issue code,
  application, 0 remark lines; `10`, `"<unit>" <count>`; per member 40 values: `id cardinal "status" "class" "type" "mark"`, `"section" "grade" 0 0 0`,
  orientation (3), start and end (6), cutbacks (2), offsets (6), releases (12, pinned beam ends release the three rotations). Packet 20 is accepted
  as a parameter but plates are not exported (`plateCount` 0). Values containing `"`, `#` or control characters are written with `_`.
- **Scope**: `memberIds` and `scope` (hierarchy node, via `ifcScopeOf`) both narrow the members; the rules see them as `view.scope`.
- **Measured**: `export_cis2` + L0 / L4 for 5006 members, 0.5 s on the dev machine (budget 2 s).

### 13.3 Reference IFC and PCF profile (S3D-M2, S3D-M3)

- **IFC4 entity list**: `packages/domain-aec/src/building/exchange/data/ifc4_entity_names.json` (it lives with the writer so `export_ifc` can use it without importing the S3D rules).
  Generated 2026-11-30 from IfcOpenShell 0.9.0.post1 (`pip install ifcopenshell` in a scratch venv, `schema_by_name("IFC4")`): 776 entity declarations (types, selects
  and enumerations excluded), 419 of them under `IfcRoot` (`rooted`, GlobalId first), and the `PredefinedType` enumeration items of the `IfcDistributionElement`
  subtypes and `IfcBuildingElementProxy` (`predefinedTypes`, 67 entries). S3D-REF-02 counts every written entity outside `entities`; the IFC4 class mapping of equipment
  accepts a plant class only when its entity and PredefinedType are in `predefinedTypes` (else an `IfcBuildingElementProxy`, listed in `data.s3d.proxies`).
- **Spatial names** (S3D-REF-13): the Plant segment of the first `hierarchy` row (table order, i.e. sorted by `llullNode`) names the IfcSite and its Area segment the
  IfcBuilding; the renames are reported as the info finding. `Pset_llullS3D.S3D_SystemPath` is written on the products of an element whose plant object path (or an
  ancestor path, or its node code) is a `hierarchy` row.
- **Names**: a product whose Name is empty gets its Tag (plant tag, else the llull id); names are trimmed. IFC length unit is always millimetre (`profile.units.length "m"` is refused with `S3D_PARAM_INVALID`).
- **`data.s3d.bboxModelM`**: box of the solids (extruded and revolved profiles through the chain of local placements, IfcSite placement left out), read back from the
  written text; `bboxPlantM` is the axis-aligned box of its corners after the rotation about +Z and the offset.
- **PCF**: S3D-PIP-16 reads `meta.stressModelUsed` of the written file (collision only when `stressModelId` wrote attributes 1-10); `check_s3d_export` (no file) reports
  a slot 1-10 conservatively. ITEM-CODE is all or none: when any mappable component lacks a commodity code the profile writes none and S3D-PIP-06 reports the rows.
  The rule views of the piping route (`views/pcfLines.ts`) are built from the document without field welds, supports and stress attributes; `view.scope` selects lines by id or PIPELINE-REFERENCE.
- **Routed-pipe system path**: `ifcPipingExport` writes `Pset_llullS3D.S3D_SystemPath` on every product of a routed line whose plant object (`pipeLine` provider) maps through the `hierarchy` table (same lookup as elements).
- **Piping route and stored lines**: S3D-PIP-05 and S3D-PIP-07 skip a line with no `PIPING-SPEC` (legacy pipes from `add_pipe_run`, imported PCF without a spec): there is nothing to map, S3D-PIP-17 / S3D-PIP-06 carry the finding. Lines stored by `import_pcf` count as piping objects for `check_s3d_export` (`views/objects.ts` `allLineIds`: routed, imported and legacy lines; test `checkImported.test.ts`).

### 13.4 Package route (S3D-M5, change set from M6)

- **Files**: `plant/interop/s3d/equipment/{frame,codelists,equipmentView,hierarchyRows,sheets,fileNames,geometryFiles}.ts`, `package/{layout,routes,equipmentRoute,changeSet,manifest,report,assemble,orchestrate}.ts`,
  `commands/exportS3dPackage.ts`, `rules/eqp.ts`. Tests: `tests/unit/plant/interop/s3d/{equipment,package,scenarioPlans,desmetPackage}.test.ts`, golden `tests/golden/{s3dPlans.ts,s3dPackage.test.ts}`.
- **Flow** (`orchestrate.ts`): L1-L3 rules of the chosen routes -> `exportGate` -> exporters through `ctx.registry` (`export_ifc` / `export_cis2` / `export_sdnf` / `export_pcf` with the profile, `export_dexpi`,
  optional `export_handover` via `registers`) -> sheets and per-tag STEP -> L0 / L4 over every file written (`selfCheckGate`, `S3D_SELFCHECK_FAILED` not forceable; a writer that reports a failed re-parse is
  refused even when the exporter returned a result) -> `validation-report.json` -> `manifest.json` (S3D-DAT-06 runs on its text). `S3D-EQP-11` and `S3D-DAT-08` need the files, so they run after the write
  (a pseudo file `equipment/geometry` carries the skipped tags, `changes.csv` the deleted keys); the L1 pass of a check without files stays silent for them.
- **Exporters are called with `command.run(doc, params, ctx)`** from `ctx.registry` (default `getCommand`), so a test hands a registry with a faulty writer; params are built typed, not parsed.
- **Layout** (§7.1): `reference/<stem>.ifc`, `steel/<stem>.cis2.stp` / `.sdnf`, `piping/<line>.pcf` + `<line>.s3dmap.csv`, `equipment/{equipment,nozzles,hierarchy}.csv|xlsx`, `equipment/geometry/<TAG>.stp`,
  `pid/<stem>.dexpi.xml`, `registers/*`, `changes.csv`, `validation-report.json`, `manifest.json`; `<stem>` = the `scope` node code, else the project name (`fileSlug`). `data.files[]` holds `name, route, format, content | base64, sha256, bytes`
  (+ `rows`, `schema`, `selfCheck`): the fields `--save <dir>` writes; the route of manifest, report and `changes.csv` is `package`.
- **Nozzle sheet**: nozzles sorted by natural mark, position / direction from `equipmentPorts` moved to the plant frame (rotation about +Z then offset; identity with origin mode `none`); secondary vector = frame +Z
  perpendicular to the direction, else frame +X; `NPD` through `nominalOf` (DN -> NPS); `FlowDirection` from routed runs whose start / end reference the nozzle (`from` = flow leaves = `out`, `to` = `in`, none or both = `both`
  with S3D-EQP-08); EndPractice / ScheduleThickness / EndStandard from the `isDefault` rows, listed in `Defaulted`; `PipingSpec` = the `spec` row of the first connected routed line. Legacy pipes (`from` / `to` text) do not
  name a nozzle and do not count as connections. `S3D-EQP-04` also requires the `NpdUnit` codelist row (the sheet writes it). `S3D-EQP-03` accepts a nozzle size that is a `size` row of the NPD system under any Smart 3D spec (or `*`).
- **Geometry**: the equipment is re-evaluated by `evaluateEquipment` with location 0, angle 0 and level elevation 0 (its local datum, nozzles included) and written by `export_step_ap242` on a scratch document; the L0 / L4 check of a
  STEP file is the Part 21 envelope + `FILE_SCHEMA` + record count of `@lib/step21/summary` (OpenCascade writes complex instances `@lib/stepRead` cannot parse); the writer's own validation-property self-check is `export_step_ap242`'s.
  A kernel without a STEP writer skips every tag with `XCH_WRITER_UNAVAILABLE` (S3D-EQP-11 lists reason per tag).
  With the native `llull-kernel` (OCCT 7.9.2) the Desmet extraction package writes one AP242 file per tank (`T-101` … `T-104`, 202–382 records each); with Manifold only, S3D-EQP-11 lists the four tags.
- **Manifest** adds `objects` (`<route>/<tag or id>` + sha256: equipment rows, steel members, PCF files), `tables` sorted by kind, and with `previousManifest` a `changeSet` and the S3D-STL-11 create-only note. `unconfirmed` = the open
  questions of the routes written. `timestamp` default `1970-01-01T00:00:00`.
- **Measured** (dev machine, shared with other runs, synthetic 20 004 objects = 5 000 steel members + 15 000 legacy pipes of 2 000 lines): `check_s3d_export` all routes 11.5 s cold (piping route 8.8 s cold: the legacy line views of S3D-PIP-\*
  rescan the pipes per line; reference 1.8 s, steel 0.14 s, equipment 0.07 s), 0.23 s repeated; `export_s3d_package` (forced, no geometry): reference only 8.4 s, steel only 0.8 s, piping only 16.9 s (2 000 PCF + sidecars), all routes 29 s;
  SC-S3D-04 without geometry 0.05-0.1 s; the Desmet extraction plant (126 members, 4 equipment, 4 legacy lines) 0.36 s and the pipe rack 0.32 s. The §9 row "check_s3d_export < 2 s" is not met cold on a model with 2 000 legacy lines
  (the cost is in `views/pcfLines.ts` / `fabrication/legacy`, not in the package code).
- **Performance after the two perf rounds** (same synthetic 20 004 objects, dev container, 2026-11-30): legacy line views memoised per building (S3D-PIP-01 7.9 s → 0.4 s), PCF findings
  indexed by path, `check_s3d_export` reads the IFC facts from the writer's own records (`buildIfc` `recordSink` + `stepFileOfRecords`, no text, no re-parse; the exporters keep the
  independent L4 re-parse), faster `naturalCompare`, `ifcGuid`, `round` and Part 21 tokenizer (outputs byte-identical, goldens unchanged). `check_s3d_export` L0–L3: **1.9–2.3 s** on a fresh
  document in a warm process, 2.3–2.8 s as the first call of a fresh process, 0.4 s repeated; `export_s3d_package` piping only 3.7–4.1 s, reference only 4.8–5.0 s (budget 15 s).
  **Third round (2026-12-01, S3D-PERF)**: `stepFileOfRecords` keeps each record and parses its arguments on first read (references and nesting checked up front from the text, without a
  value tree; entities compare as `{ id, type, args }`); `ifcFactsOf` gathers what it reads in one pass and reads the placement of rooted / foreign entities only; `modelExtentM` is memoised
  per document and scope (GEN-03 / 04 / 05); `check_s3d_export` groups findings by severity, route and rule and sorts only the groups its page and first finding need (`sortedPage`;
  exports still sort all); the counts are one pass, S3D-GEN-09's export-control gate and S3D-PIP-11's duplicate keys are memoised per document / line view. Measured on the
  same 20 004 objects (355 030 IFC records, 14.5 MB), document loaded from file, interleaved with the previous code in the same container: **first call 1.3–1.9 s (median 1.73 s against
  2.36 s), repeated 155–325 ms (median 181 ms against 457 ms)**. Bound by the PERF1 gate `server/tests/perf/plant.gate.ts` (`plant.s3d.check_cold` 2 000 ms, `plant.s3d.check` 400 ms at the reference machine speed; the 2 s cold budget is recorded in PERF1 as an exception to its 1 s `responsive` ceiling); on a shared container the
  calibration factor moves 0.66–0.99 between runs and the cold scenario passed 5 of 6 runs. What is left: building the IFC records (~20 %), the legacy line networks and their joint graphs
  (~16 %), the IFC facts (~12 %) and the GC (~18 %). No module-level cache in `packages/core` (a global last-result memo in `readStep` was rejected: shared mutable result).
