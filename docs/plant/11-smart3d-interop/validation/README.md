# Gap 11 S3D — Validation pack

This pack proves that llull's Smart 3D interop (profile, mapping tables, layered pre-export checks, reference IFC4,
S3D PCF profile, CIS/2, SDNF, equipment handover package) does what the specs say. Expected values come from:

- closed forms of this pack (rule conditions, counts of a plan, nominal-size pairing, the offset transform), with the
  derivation in the plan's `source` field or in TECHNICAL_SPEC;
- llull laws that are already gated elsewhere (determinism AF-13, purity L3);
- format facts graded in [sources.md](sources.md): only grade A facts and closed forms gate.

**No expected value was produced by running llull, Smart 3D or SIP.** The values were written with the specification, before the
build (2026-11-30); since the build every plan runs whole (one expected value corrected: SC-S3D-03 step 12 is `warn`, the imported example tables are unverified). The routing, equipment and plant-data steps of the plans are
built (02 RTE, 03 EQP, 04 PID, 08 DAT) and reuse the fixtures of 02 RTE SC-RTE-01.

What this pack cannot prove offline: how Smart 3D, SIP or a partner loader actually reacts to the files. Those facts are
grade B / C (Hexagon documentation reached only through search extracts) and are collected in two manual,
licence-only cases, **VC-S3D-05** and **VC-S3D-22**, which are reported, never gated.

## How the cases run

- Unit tests read the JSON files below (`tests/unit/plant/interop/s3d/*.test.ts`).
- `tests/unit/plant/interop/s3d/scenarioPlans.test.ts` runs every plan in `plans/` with the steps of `build_project` (the path of
  `llull run plan.json`, step by step through `execute` so a refusal keeps both `error` and `data`), and
  compares the `expected` rows (AF-23). Rows use `value` (exact or with `abs`), `contains` / `containsCount` (text),
  `relation` (a stated closed form) or `equalsStep` (byte equality with an earlier step).
- The harness inlines fixtures before the run (`harness.inline`), as in 02 RTE: the CS150 catalogue stub and spec from
  `../../02-spec-driven-routing/validation/data/`, and rows from `data/mapping_example.json`.
- `validation/data/s3d_rules.json` is the rule catalogue of TECHNICAL_SPEC §6 as data; a contract test keeps the code
  equal to it.

## Gate policy

- Gated: closed forms, grade A, and the L0 / L4 self-checks (a file llull cannot re-read is a llull bug).
- Not gated: anything that depends on the target's behaviour (grade B / C): SIP coverage of IFC4, the CIS/2 entity
  chain, SDNF record layouts, Smart 3D codelist values, bulkload sheet layout. VC-S3D-09 gates only the SDNF
  self-consistency (counts, own reader), not its record layout.
- The mapping tables in `data/` are **authored examples** with illustrative Smart 3D names. Tests use them as inputs;
  they never prove that a name exists in a real Smart 3D catalogue.

## Files

| File                                 | Content                                                                                                                                                                                            | Grade                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `data/mapping_example.json`          | the nine mapping tables (spec, size, component, section, material, member type, codelist, equipment class, hierarchy) in the layout of TECHNICAL_SPEC §3.2; illustrative names; `unverified: true` | authored                         |
| `data/mapping_section_sc_s3d_02.csv` | a client section map that lists IPE300, IPE400, HEB200 but not HEA200 (drives VC-S3D-07)                                                                                                           | authored                         |
| `data/cis2_design_skeleton.stp`      | the intended shape of one CIS/2 design-model member; Part 21 and Part 42 syntax real, CIS/2 entity names and attributes grade C, unknowns `$`                                                      | authored, C                      |
| `data/s3d_rules.json`                | 90 rules: id, TR, routes, check, layer, default severity, forceable, grade, code                                                                                                                   | extracted from TECHNICAL_SPEC §6 |
| `expected_results.json`              | index of the 23 VCs                                                                                                                                                                                | —                                |
| `plans/sc-s3d-0*.json`               | five `build_project` scenarios with `expected` rows                                                                                                                                                | —                                |

## Real use cases

| #   | Use case                                                                                     | What llull must do                                                                    | VC / plan                        |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------- |
| U1  | An EPC hands unit 10 to an owner-operator on Smart 3D (Octave Forte 3D)                      | profile, mapping, check, package with manifest and report                             | VC-S3D-13, 17, 18, SC-S3D-04     |
| U2  | The owner's S3D administrator translates the reference model with SIP and attaches it as R3D | IFC4, explicit unit, offset in the site placement, stable GlobalIds, no IFC4X3 entity | VC-S3D-02, 03, 04, 05, SC-S3D-01 |
| U3  | A pipe rack goes to Smart 3D as CIS/2 and to an AVEVA contractor as SDNF                     | section / grade maps, member orientation, two writers, self-check                     | VC-S3D-06 … 09, SC-S3D-02        |
| U4  | A stress engineer receives PCFs that name the S3D spec and nominal sizes                     | S3D PCF profile, hand-off statement, re-parse                                         | VC-S3D-10, 11, 12, SC-S3D-03     |
| U5  | The agent is about to send a package with gaps                                               | stable codes, export refused, force only with a reason, never an unparsable file      | VC-S3D-07, 14, 20, 21, SC-S3D-05 |
| U6  | The P&ID and the model disagree on a tag                                                     | P&ID ↔ 3D warnings so _Correlate with Design Basis_ can match by name                 | VC-S3D-16, SC-S3D-05             |
| U7  | The owner asks for a catalog pack                                                            | Append mode only                                                                      | VC-S3D-19                        |

## Validation cases

| VC        | What                                                                                                                                           | Reference                      | Tolerance      | Grade                  | Test                         |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------- | ---------------------- | ---------------------------- |
| VC-S3D-01 | Profile defaults; IFC4X3 refused `S3D_PROFILE_SCHEMA` with path                                                                                | TECHNICAL_SPEC §3.1, SC-S3D-05 | exact          | closed form            | `profile.test.ts`            |
| VC-S3D-02 | Reference IFC4: `FILE_SCHEMA(('IFC4'))`, one length unit, 0 IFC4X3-only entities, names, 22-character unique GlobalIds                         | SC-S3D-01                      | exact          | closed form            | `ifcProfile.test.ts`         |
| VC-S3D-03 | Offset (512 000, 5 600 000, 100) m → site placement (512 000 000, 5 600 000 000, 100 000) mm; bbox relation; `S3D_COORD_LARGE`                 | SC-S3D-01                      | 1e-6 m         | closed form            | `ifcProfile.test.ts`         |
| VC-S3D-04 | Same document twice → byte-identical IFC, equal GlobalIds                                                                                      | SC-S3D-01                      | byte-identical | A                      | `ifcProfile.test.ts`         |
| VC-S3D-05 | **[licence]** SIP v17 translates the IFC4 file; R3D attach positions it at the offset                                                          | S7–S11                         | manual         | C                      | not gated                    |
| VC-S3D-06 | CIS/2 of SC-S3D-02: schema string, 6 members, HEA200 × 4, IPE300 × 2, cardinal point 5, self-check 0 unresolved                                | SC-S3D-02, skeleton            | exact          | closed form            | `steel.test.ts`              |
| VC-S3D-07 | Missing HEA200 row → 4 × `S3D_STL_SECTION_UNMAPPED`, `S3D_EXPORT_BLOCKED`; forced with reason → written, `forced`, `reviewRequired`            | SC-S3D-02                      | exact          | closed form            | `steel.test.ts`              |
| VC-S3D-08 | Orientation vector = IFC RefDirection of the same member; never parallel; parallel synthetic case refused                                      | §5.5                           | 1e-9           | closed form            | `steel.test.ts`              |
| VC-S3D-09 | SDNF 3.0: packets 00 / 10, 6 members, header count = records, line ≤ 132, `millimeters`                                                        | SC-S3D-02                      | exact          | B (counts gated)       | `steel.test.ts`              |
| VC-S3D-10 | S3D PCF: `PIPING-SPEC 1C0031`, `UNITS-BORE INCH`, bores `4`, ITEM-CODE on all, ELBOW 4, PIPE 5, sidecar                                        | SC-S3D-03                      | exact          | closed form (header A) | `pcfProfile.test.ts`         |
| VC-S3D-11 | Elbow row removed → 4 × `S3D_PIP_COMPONENT_UNMAPPED`; NPS 4 removed → `S3D_PIP_SIZE_NOT_IN_SPEC`                                               | SC-S3D-03 variants             | exact          | closed form            | `pcfProfile.test.ts`         |
| VC-S3D-12 | L4: `import_pcf` parse of the written PCF equals the export counts; faulty writer → `S3D_SELFCHECK_FAILED`                                     | SC-S3D-03                      | exact          | closed form            | `pcfProfile.test.ts`         |
| VC-S3D-13 | Package sheets: 2 equipment, 3 nozzles (NPD 4, flow both / out / in), 2 STEP files; no-kernel path                                             | SC-S3D-04                      | exact, 1e-6    | closed form            | `equipment.test.ts`          |
| VC-S3D-14 | RTJ / CL600 → `S3D_EQP_CODELIST` with paths; NPS 2 → `S3D_EQP_NPD`                                                                             | SC-S3D-05                      | exact          | closed form            | `equipment.test.ts`          |
| VC-S3D-15 | Hierarchy unmapped (error), 31-character name (warning), forbidden character / trailing space (error)                                          | unit cases                     | exact          | closed form            | `rules.test.ts`              |
| VC-S3D-16 | P&ID P-102 vs 3D P-101 → 2 × `S3D_PID_TAG_MISMATCH` (warnings) with `P3D_*` source codes                                                       | SC-S3D-05                      | exact          | closed form            | `pid.test.ts`                |
| VC-S3D-17 | Manifest: format, units, conventions, file hashes, `forced: false`, tables flagged unverified                                                  | SC-S3D-04                      | exact          | closed form            | `package.test.ts`            |
| VC-S3D-18 | Package twice → equal manifest and bytes; golden replay                                                                                        | SC-S3D-04                      | byte-identical | A                      | golden `plant-s3d-sc-s3d-04` |
| VC-S3D-19 | `delete_replace` → `S3D_BULKLOAD_MODE`                                                                                                         | SC-S3D-05                      | exact          | A                      | `profile.test.ts`            |
| VC-S3D-20 | No force → `S3D_EXPORT_BLOCKED`; force without reason → `S3D_FORCE_REASON_MISSING`; faulty writer with force → `S3D_SELFCHECK_FAILED`          | SC-S3D-05, unit                | exact          | closed form            | `package.test.ts`            |
| VC-S3D-21 | Mapping preview rejects `S3D_MAPPING_COLUMN`, `S3D_MAPPING_DUPLICATE`, document unchanged; apply = one feature step, pure, undoable            | SC-S3D-05, unit                | exact          | closed form            | `mapping.test.ts`            |
| VC-S3D-22 | **[licence]** Smart 3D _Import Structure_ of the CIS/2 file with the map, CAESAR II on the PCF, a loader on the sheets; answers OQ-S3D-01 … 09 | packages of SC-S3D-02 / 04     | manual         | C                      | not gated                    |
| VC-S3D-23 | Performance (§9 budgets)                                                                                                                       | synthetic                      | TBD — measure  | —                      | `s3dInterop.bench.ts`        |

## Acceptance scripts (AF-23)

```bash
llull run plans/sc-s3d-04-equipment-package.json --doc /tmp/s3d.llull.json --json > /tmp/sc04.json
llull check_s3d_export '{"routes":["equipment","reference"]}' --doc /tmp/s3d.llull.json --json | jq '.data.counts'
llull export_s3d_package '{"routes":["equipment","reference"],"timestamp":"2026-11-30T00:00:00"}' --doc /tmp/s3d.llull.json --save /tmp/s3d-pkg/
jq '.units, .conventions, .validation' /tmp/s3d-pkg/manifest.json
head -1 /tmp/s3d-pkg/equipment/nozzles.csv
grep -c "FILE_SCHEMA(('IFC4'))" /tmp/s3d-pkg/reference/*.ifc          # 1
llull run plans/sc-s3d-02-steel-cis2-sdnf.json --doc /tmp/steel.llull.json --json | jq '.steps[15].data.selfCheck'
```

For VC-S3D-22, hand `/tmp/s3d-pkg/` and the CIS/2 file of SC-S3D-02 to a licensed Smart 3D / SIP site with the
checklist in [sources.md](sources.md) ("What a licensed Smart 3D / SIP must confirm") and record the answers in
TECHNICAL_SPEC (a future §13 "As confirmed").
