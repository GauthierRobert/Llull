# Gap 12 S3P — Validation pack

This pack proves two things:

1. **The gap evaluation is true and stays true** (built, runs in `npm run check`):
   - `tests/unit/plant/parity/smart3dParity.test.ts` (VC-S3P-40) checks [`data/parity_matrix.json`](data/parity_matrix.json) against
     the live command registry and the test tree, the FR / TR / VC / source ids of the pack, the plan links, and re-renders
     [`../PARITY_MATRIX.md`](../PARITY_MATRIX.md). It also recomputes every closed form of
     [`data/derive_expected.py`](data/derive_expected.py) with a second, independent TypeScript implementation.
   - `tests/unit/plant/parity/parityClaims.test.ts` (VC-S3P-44) runs plan
     [`plans/sc-s3p-11-parity-claims-built.json`](plans/sc-s3p-11-parity-claims-built.json) through `build_project` and checks
     14 claims of rows graded `full`, plus the two findings F-01 / F-02 on rows graded `partial`.
2. **What the gap closes behaves as specified** (to build, milestone by milestone): 42 cases on closed forms and scenario
   plans for HVAC, raceway, supports, equipment foundations, fireproofing, penetrations, spaces, coordinates, status, To Do
   List, integrity, interference records, drawings, copy / mirror and the COULD items.

**No expected value was produced by running Smart 3D.** Closed forms come from `derive_expected.py` (Python, run once,
output committed as `data/expected_closed_forms.json`) and are recomputed by the contract test; plan values are derived in
each plan's `source` / `relation` fields. Smart 3D facts (grades in [sources.md](sources.md)) choose what is compared; they
never gate.

## How the cases run

- Built today: `npx vitest run tests/unit/plant/parity` (two files; part of `npm run check`).
- Scenario plans (`plans/*.json`) follow the plant convention: `harness.inline` fixtures (the pack 02 CS150 catalogue stub and
  spec), `unbuilt` commands and `unbuiltParams` listed, `expected` rows with `value` (+ `abs`), `contains`, `relation` (a stated
  closed form) or `finding`. The rot gate `tests/unit/contract/validationPlanCommands.test.ts` tracks the unbuilt commands
  of every plan in `tests/unit/contract/blockedPlanCommands.json`; building a command removes it there and forces the
  matrix row to be re-graded (VC-S3P-40).
- When a milestone lands, its plans join `tests/unit/plant/parity/scenarioPlans.test.ts` (to build, same runner as
  `parityClaims.test.ts`).

## Gate policy

- Gated: closed forms (`closed form`), grade A references, spec budgets (`target`), and the two built contract suites.
- Not gated: anything about Smart 3D itself (grades A–C from search extracts), project data used as inputs (loss coefficients,
  rated loads, the tray fill limit, the foundation mass ratio default).
- Findings F-01 / F-02 are pinned: the rows fail when the behaviour changes, so the fix lands with the matrix re-grade.

## Files

| File                                    | What                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `data/parity_matrix.json`               | the evaluation: 149 rows (module, Smart 3D behaviour, sources, grade, llull status, evidence, gap, closing FRs / commands, priority) |
| `data/derive_expected.py`               | closed forms (HVAC, raceway, supports, fireproofing, geometry, foundation)                 |
| `data/expected_closed_forms.json`       | its output, read by the cases and recomputed by the contract test                          |
| `expected_results.json`                 | index of the 44 cases                                                                       |
| `sources.md`                            | 220 Smart 3D extract ids (A-, B-, C-) + engineering references (H, E, S, F, G)            |
| `plans/sc-s3p-01..12-*.json`            | scenario plans (11 specification plans + 1 built claims plan)                              |

## Real use cases behind the plans

| Plan      | Use case                                                                               |
| --------- | -------------------------------------------------------------------------------------- |
| SC-S3P-01 | HVAC supply main from an AHU to three diffusers, sized and checked                      |
| SC-S3P-02 | Power cable from an MCC to a pump motor through a ladder tray; overfilled tray          |
| SC-S3P-03 | Rod hangers on the pump-to-drum line hung from a beam; loads, capacity, drawings, BOM   |
| SC-S3P-04 | Pump block foundation; air cooler and compressor with multi-discipline ports            |
| SC-S3P-05 | Fireproofed beam and column; sleeve where the line crosses a slab                       |
| SC-S3P-06 | Area membership, keep-out and escape volumes, maintenance volume following a pump       |
| SC-S3P-07 | Reviewer approval locks a vessel; To Do List                                            |
| SC-S3P-08 | Interference records kept, accepted and resolved over three runs                        |
| SC-S3P-09 | Two drawing volumes; out-of-date tracking after a move                                  |
| SC-S3P-10 | Mirrored and copied pump with nozzles                                                   |
| SC-S3P-11 | **Built**: parity claims on the pump-to-drum unit                                       |
| SC-S3P-12 | One unit, all disciplines: clash, IFC, reports, To Do List                              |

## Validation cases

| VC | Title | Proves | Priority | Driver | Expected | Tolerance | Grade | Gating | Plan | Status |
| -- | ----- | ------ | -------- | ------ | -------- | --------- | ----- | ------ | ---- | ------ |
| VC-S3P-01 | Equivalent diameters of rectangular and flat-oval ducts | FR-S3P-01, FR-S3P-04, TR-S3P-03 | MUST | unit | `data/expected_closed_forms.json` hvac/VC-S3P-01 | 1e-3 mm | A | yes | — | unbuilt |
| VC-S3P-02 | Friction gradient of round and rectangular ducts | FR-S3P-04, TR-S3P-03 | MUST | unit | `data/expected_closed_forms.json` hvac/VC-S3P-02 | 1e-4 relative; Colebrook within 1 % (reported) | closed form | yes | — | unbuilt |
| VC-S3P-03 | Equal-friction sizing rounds up to the spec size | FR-S3P-04 | MUST | unit | `data/expected_closed_forms.json` hvac/VC-S3P-03 | exact size; exact diameter 0.01 mm | closed form | yes | plans/sc-s3p-01-hvac-supply.json | unbuilt |
| VC-S3P-04 | Run pressure drop with spec fitting losses and critical path | FR-S3P-04, FR-S3P-01 | MUST | unit | `data/expected_closed_forms.json` hvac/VC-S3P-04 | 1e-3 Pa | closed form | yes | plans/sc-s3p-01-hvac-supply.json | unbuilt |
| VC-S3P-05 | Duct routing, components, takeoff, check and IFC classes | FR-S3P-02, FR-S3P-03, FR-S3P-05 | SHOULD | unit | `data/expected_closed_forms.json` hvac/VC-S3P-05 | area 1e-4 m2; counts exact | closed form | yes | plans/sc-s3p-01-hvac-supply.json | unbuilt |
| VC-S3P-06 | Conduit fill against NEC Chapter 9 Table 1 | FR-S3P-09, FR-S3P-07 | MUST | unit | `data/expected_closed_forms.json` raceway/VC-S3P-06 | 1e-4 | A | yes | — | unbuilt |
| VC-S3P-07 | Tray fill against the project limit | FR-S3P-09, FR-S3P-06 | MUST | unit | `data/expected_closed_forms.json` raceway/VC-S3P-07 | 1e-4 | closed form | yes | plans/sc-s3p-02-raceway-cables.json | unbuilt |
| VC-S3P-08 | Cable bend radius and the 360-degree conduit rule | FR-S3P-09, FR-S3P-07 | MUST | unit | `data/expected_closed_forms.json` raceway/VC-S3P-08 | exact | closed form | yes | plans/sc-s3p-02-raceway-cables.json | unbuilt |
| VC-S3P-09 | Cable routed through trays and drops; schedule length | FR-S3P-08, TR-S3P-04 | MUST | unit | `data/expected_closed_forms.json` raceway/VC-S3P-09 | 0.01 mm | closed form | yes | plans/sc-s3p-02-raceway-cables.json | unbuilt |
| VC-S3P-10 | Support load from the tributary span (pipe + water) | FR-S3P-12 | MUST | unit | `data/expected_closed_forms.json` supports/VC-S3P-10 | 0.01 N | closed form | yes | plans/sc-s3p-03-support-assemblies.json | unbuilt |
| VC-S3P-11 | Hanger rod length from steel to clamp | FR-S3P-11, FR-S3P-10 | MUST | unit | `data/expected_closed_forms.json` supports/VC-S3P-11 | 1e-3 mm | closed form | yes | plans/sc-s3p-03-support-assemblies.json | unbuilt |
| VC-S3P-12 | Trunnion bending moment | FR-S3P-10, FR-S3P-12 | SHOULD | unit | `data/expected_closed_forms.json` supports/VC-S3P-12 | 1e-9 | closed form | yes | — | unbuilt |
| VC-S3P-13 | Component capacity utilisation and refusal over capacity | FR-S3P-12 | MUST | unit | `data/expected_closed_forms.json` supports/VC-S3P-13 | 1e-4 | closed form | yes | plans/sc-s3p-03-support-assemblies.json | unbuilt |
| VC-S3P-14 | One drawing and one BOM per support assembly | FR-S3P-13 | SHOULD | unit | {"drawings": 3, "bomRowsPerSupport": 3, "componentsTotal": 9} | exact | closed form | yes | plans/sc-s3p-03-support-assemblies.json | unbuilt |
| VC-S3P-15 | Equipment block foundation, anchor bolts and mass ratio warning | FR-S3P-15 | MUST | unit | `data/expected_closed_forms.json` foundation/VC-S3P-15 | 1e-4 | closed form | yes | plans/sc-s3p-04-equipment-foundation.json | unbuilt |
| VC-S3P-16 | Air cooler and compressor templates with ports of four disciplines | FR-S3P-14, FR-S3P-16 | SHOULD | unit | {"airCoolerNozzles": 4, "compressorNozzles": 2, "portDisciplines": ["piping", "hvac", "cab | exact | closed form | yes | plans/sc-s3p-04-equipment-foundation.json | unbuilt |
| VC-S3P-17 | Box fireproofing of an IPE300 member | FR-S3P-17 | SHOULD | unit | `data/expected_closed_forms.json` fireproofing/VC-S3P-17 | 1e-3 | closed form | yes | plans/sc-s3p-05-structure-fireproofing-penetrations.json | unbuilt |
| VC-S3P-18 | Contour fireproofing and height zone | FR-S3P-17 | SHOULD | unit | `data/expected_closed_forms.json` fireproofing/VC-S3P-18 | 1e-4 | closed form | yes | plans/sc-s3p-05-structure-fireproofing-penetrations.json | unbuilt |
| VC-S3P-19 | Sleeve sized from the crossing pipe, unopened crossing finding | FR-S3P-18 | MUST | unit | {"sleeveInnerDiameterMm": 164.3, "formula": "OD 114.3 + 2 x insulation 0 + 2 x clearance 2 | 1e-6 mm | closed form | yes | plans/sc-s3p-05-structure-fireproofing-penetrations.json | unbuilt |
| VC-S3P-20 | Space membership rules, keep-out and escape findings | FR-S3P-22, FR-S3P-23, FR-S3P-24 | MUST | unit | {"centroidRule": ["P-201", "V-201"], "overlapRule": ["P-201", "TK-201", "V-201"], "insideR | exact | closed form | yes | plans/sc-s3p-06-spaces.json | unbuilt |
| VC-S3P-21 | Mirror of equipment, nozzles and eccentric reducer flat side | FR-S3P-41, TR-S3P-16 | SHOULD | unit | `data/expected_closed_forms.json` geometry/VC-S3P-21 | 1e-9 | closed form | yes | plans/sc-s3p-10-mirror-copy.json | unbuilt |
| VC-S3P-22 | Local coordinates in a rotated plant system and round trip | FR-S3P-25, FR-S3P-26, TR-S3P-09 | MUST | unit | `data/expected_closed_forms.json` geometry/VC-S3P-22 | 1e-6 mm; round trip 1e-9 | closed form | yes | — | unbuilt |
| VC-S3P-23 | Mitred turn: segment lengths and weld count | FR-S3P-20 | SHOULD | unit | `data/expected_closed_forms.json` geometry/VC-S3P-23 | 1e-3 mm | closed form | yes | — | unbuilt |
| VC-S3P-24 | Object status guard: approved objects refuse edits | FR-S3P-30, FR-S3P-31, TR-S3P-13 | MUST | unit | {"approveWithoutReviewer": "S3P_STATUS_ROLE", "editApproved": "S3P_OBJECT_LOCKED", "docume | exact | closed form | yes | plans/sc-s3p-07-status-todo.json | unbuilt |
| VC-S3P-25 | To Do List rows equal the sum of the check findings | FR-S3P-27, TR-S3P-10 | MUST | unit | {"relation": "rows = check_piping issues + check_equipment findings + check_plant_data fin | exact | closed form | yes | plans/sc-s3p-07-status-todo.json | unbuilt |
| VC-S3P-26 | Integrity check finds and repairs dangling references | FR-S3P-28, TR-S3P-11 | MUST | unit | {"findings": {"INT_DANGLING_PORT": 1, "INT_ORPHAN_TAG": 1}, "afterRepair": 0, "repairActio | exact | closed form | yes | — | unbuilt |
| VC-S3P-27 | Relationship report of a nozzle | FR-S3P-29, TR-S3P-12 | SHOULD | unit | {"children": ["run (route_pipe)", "supports of the run", "steel members they bear on"], "p | exact | closed form | yes | — | unbuilt |
| VC-S3P-28 | Aspect severities: severe, clearance, optional | FR-S3P-32, TR-S3P-14 | MUST | unit | {"severe": 1, "clearance": 1, "optional": 1, "recordsPerPair": 1} | exact | closed form | yes | plans/sc-s3p-08-interference-records.json | unbuilt |
| VC-S3P-29 | Decisions survive a re-run; a moved object resolves its record | FR-S3P-33, TR-S3P-14 | MUST | unit | {"run1": {"new": 3}, "run2": {"kept": 3, "actionKept": "none"}, "run3AfterMove": {"kept":  | exact | closed form | yes | plans/sc-s3p-08-interference-records.json | unbuilt |
| VC-S3P-30 | Local check after an edit reports the new interference | FR-S3P-34 | SHOULD | unit | {"newInCommandResult": 1, "budgetMs": 50} | exact | target | yes | — | unbuilt |
| VC-S3P-31 | Drawings regenerate byte-identically when nothing changed | FR-S3P-37, FR-S3P-36, TR-S3P-15 | MUST | unit | {"svgSha256Equal": true, "outOfDate": []} | exact | closed form | yes | plans/sc-s3p-09-volume-drawings.json | unbuilt |
| VC-S3P-32 | Only the drawings of a changed volume go out of date | FR-S3P-37, FR-S3P-36 | MUST | unit | {"drawings": 2, "outOfDateAfterMoveInA": ["AREA-A plan"], "unchangedB": true, "revisionClo | exact | closed form | yes | plans/sc-s3p-09-volume-drawings.json | unbuilt |
| VC-S3P-33 | View style labels, key plan and delivered styles | FR-S3P-35, FR-S3P-38, FR-S3P-39 | SHOULD | unit | {"labels": ["100-P-1001-CS150", "CL EL +3000", "P-101", "V-101"], "keyPlanVolumes": 2, "de | exact | closed form | yes | plans/sc-s3p-09-volume-drawings.json | unbuilt |
| VC-S3P-34 | Copy a pump set with relationships and renamed tags | FR-S3P-40, FR-S3P-43 | MUST | unit | {"newTags": ["P-102"], "newLines": ["100-P-1101-CS150"], "relationshipsInside": 2, "openCo | exact | closed form | yes | plans/sc-s3p-10-mirror-copy.json | unbuilt |
| VC-S3P-35 | Taps on a fitting and a vessel shell; lateral branch | FR-S3P-21 | SHOULD | unit | {"tapOnElbow": {"dn": 20, "endType": "SW"}, "tapOnShell": {"dn": 50, "endType": "FL"}, "la | exact | closed form | yes | — | unbuilt |
| VC-S3P-36 | Analysis model export: counts and stable ids | FR-S3P-19, TR-S3P-18 | COULD | unit | {"nodesRelation": "distinct member end points", "membersRelation": "steel members of the d | exact | closed form | yes | — | unbuilt |
| VC-S3P-37 | Work package quantities and single IWP assignment | FR-S3P-42 | COULD | unit | {"relation": "sum over IWPs = document takeoff", "codes": ["CWP_UNASSIGNED", "CWP_DOUBLE_A | exact | closed form | yes | — | unbuilt |
| VC-S3P-38 | Naming rules and select lists validate assignments | FR-S3P-43, FR-S3P-44, TR-S3P-17 | SHOULD | unit | {"supportName": "PS-100-0001", "refusedValue": "not in select list"} | exact | closed form | yes | — | unbuilt |
| VC-S3P-39 | Shear connections and member split by rule | FR-S3P-48 | SHOULD | unit | {"connections": "one per beam end framing into a column", "cutbacks": "per connection"} | exact | closed form | yes | — | unbuilt |
| VC-S3P-40 | The parity matrix is true against the live registry | FR-S3P-47, TR-S3P-20 | MUST | unit | {"citedCommandsRegistered": true, "plannedCommandsNotRegistered": true, "everyFrProven": t | exact | closed form | yes | — | built |
| VC-S3P-41 | Trench excavation quantity | FR-S3P-49 | COULD | unit | {"widthMm": 600, "depthMm": 900, "lengthM": 20, "excavationM3": 10.8} | 1e-9 | closed form | yes | — | unbuilt |
| VC-S3P-42 | Every new kind reaches clash, IFC, report, takeoff and colour | FR-S3P-45, TR-S3P-19 | MUST | unit | {"kinds": ["duct", "tray", "conduit", "cable", "support assembly", "foundation", "fireproo | exact | closed form | yes | plans/sc-s3p-12-unit-all-disciplines.json | unbuilt |
| VC-S3P-43 | Plant-scale budgets | FR-S3P-46 | SHOULD | perf | {"todoList1e5": {"op": "<=", "value": 3}, "interference1e5": {"op": "<=", "value": 10}, "r | exact | target | yes | — | unbuilt |
| VC-S3P-44 | Parity claims graded full run end to end on built commands | FR-S3P-47, FR-S3P-45 | MUST | unit | {"rows": "plans/sc-s3p-11-parity-claims-built.json expected (14 claims, 2 findings)"} | exact | closed form | yes | plans/sc-s3p-11-parity-claims-built.json | built |
