# Desmet extraction building: S3P upgrade and Smart 3D hand-over package

The soybean solvent-extraction building of the production scenario (`tests/production/scenarios/extractionIntent.ts`, 4 × 2 bays,
three floors, extractor E-301, desolventizer-toaster E-401, miscella tank E-501, conditioner E-201, four process lines) rebuilt with
the gap 12 Smart 3D parity features (S3P, `docs/plant/12-smart3d-parity`) and the plant gaps they build on. The result is exported as
a Smart 3D hand-over package (`export_s3d_package`, gap 11).

Everything is produced by the `llull` CLI from the plans in [`plans/`](plans). There are no hand edits: every change is a registered
command.

![Isometric from the south-east, gratings hidden](renders/iso.png)
![From the north-west, gratings hidden](renders/nw.png)

## Contents

| Path                                                       | What                                                                                                        |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`plans/01..11-*.json`](plans)                             | The 11 `llull run` plans, in build order. `11-review.json` is generated from the document after plan 10.   |
| [`build_plans.py`](build_plans.py)                         | Generator of the plans (keeps the geometry in one place).                                                   |
| [`build.sh`](build.sh)                                     | Rebuilds the document from the plans.                                                                       |
| [`data/`](data)                                            | Project piping catalogue `desmet-cs150` and pipe spec `DS150`.                                              |
| [`desmet-extraction.llull.json`](desmet-extraction.llull.json) | The built document (llull-document v3; derived geometry is re-derived on load).                        |
| [`s3d-package/`](s3d-package)                              | The Smart 3D package: IFC4 reference, CIS/2 + SDNF steel, PCF per line, equipment sheets and STEP, registers. |
| [`renders/`](renders)                                      | `render_view` images of the result.                                                                         |

## What each plan adds

| Plan | Features used (llull commands)                                                                                                                                                                                                                                                                                                  | Result                                                                                                                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01   | Production script (grid, columns, IPE / HEB framing, X-bracing, gratings, stairs, extractor). Equipment boxes, polyline pipes and point supports are dropped because plans 02+ rebuild them.                                                                                                                                   | Structure and access. The stairs now have an intermediate landing: 36 risers of 166.7 mm, two flights of 3.0 m each (ISO 14122-3 limit). The original single 6 m flight failed `STA_STAIR_FLIGHT_RISE`.                                     |
| 02   | `add_vessel` (design data, internals, insulation, operating liquid), `add_nozzle`, `add_equipment_port` (cableway), `add_equipment_foundation`                                                                                                                                                                                   | DT E-401: vertical, ID 3800, skirt, manway. Miscella tank E-501: on legs. Conditioner E-201: horizontal on saddles. Extractor nozzles. Motor cable entries. Octagon and block foundations.                                                    |
| 03   | `import_piping_catalog`, `import_pipe_spec`, `add_tie_in_point`, `create_pipeline` (insulation from the spec, exclusion rules), `route_pipe` (inline gate valves, a 3-cut mitred bend)                                                                                                                                         | 4 spec-driven lines routed nozzle to nozzle and to the battery-limit tie-ins: `100-MI-101`, `150-LS-102-H60`, `80-HX-103`, `300-VD-104-H80` (spec DS150). 50.0 m of pipe, 46 joints.                                                         |
| 04   | `add_pipe_tap`, `import_support_catalog`, `define_support_assembly` (with selection rules), `place_supports` (by rule and at points), `support_loads`                                                                                                                                                                          | Vents, drain and instrument taps. 13 supports (rod hangers, rest shoes, guides) on the support steel. `check_supports` at 120 kg/m³ insulation: no findings, highest utilisation 0.41.                                                       |
| 05   | `add_fireproofing` (by member type and profile family, fire zone up to 9 m), `add_assembly_connections`, `request_provision`, `set_provision_status`, `create_openings_from_provisions`                                                                                                                                       | 42 fireproofed hosts (26.2 m³): HEB columns boxed 50 mm R120, IPE beams 25 mm R60, DT skirt. 210 bolted connections (1 710 bolts). Approved grating openings for L-101 and L-104.                                                             |
| 06   | `import_containment_spec`, `route_containment` (port to port, with bend radius), `import_cable_list`, `route_cables`, provisions                                                                                                                                                                                              | MCC-1 / E-house outside the hazardous area. Two 300 mm HDG ladders to the drive cable entries. 4 cables, 140.7 m, within fill. LV-1 riser opening through Floor +6.00 approved and cut.                                                    |
| 07   | `add_elevation_plane`, `define_space` (area, drawing volume, hazardous, maintenance, escape), `attach_space`, `set_ex_rating`                                                                                                                                                                                                  | Unit areas and drawing volumes for each floor. Hexane zones: Zone 2 over the building, Zone 1 around E-301 / E-401 / E-501, IIA T3. Ex category 2 / 3 on the equipment. 13 spaces; `check_hazardous_areas` clean.                           |
| 08   | `define_label_rule`, `define_view_style`, `create_volume_drawings`, `add_key_plan`                                                                                                                                                                                                                                             | One A1 plan + section sheet per floor volume, with equipment, line, nozzle, support and cable tables, and a key plan. The sheets are brought up to date by plan 11 (`update_drawings`).                                                     |
| 09   | `define_plant_hierarchy`, `load_plant_class_library`, `define_plant_class`, `assign_plant_objects`, `set_s3d_profile`, `import_s3d_mapping` (9 tables)                                                                                                                                                                       | Hierarchy by Desmet section (U20..U90). Project classes keep the Desmet tags (`{nominalSize}-{fluidCode}-{seq:3}-{spec}`). Smart 3D site offset and steel routes (CIS/2 + SDNF). `check_plant_data` passes.                                 |
| 10   | `define_tag_grammar`, `generate_work_packages`, `set_interference_aspects`, `run_interference_check`                                                                                                                                                                                                                          | 6 work packages, 146 installable objects, each in exactly one IWP. Interference run with the physical, insulation, maintenance and operational aspects.                                                                                     |
| 11   | `set_interference_status`, `set_discipline_owner`, `set_object_status`, `update_drawings`                                                                                                                                                                                                                                     | All 832 interference records accepted, each with a reason (below). Piping, equipment and electrical owners set. Lines and equipment set to `in_review`. Drawings current.                                                                    |

Routing fixes made during the build, all through the plans:

- The cable ladders cleared the axis-5 bracing, the DT and the fireproofed beams.
- L-103 was raised to EL 2150 so its shoes sit on the HEA100 posts.
- The miscella tank nozzle E-501:N1 is a free-positioned nozzle, so the L-101 closing leg is exact (a head nozzle rounded its angle).
- There are 0 hard clashes outside the steel nodes.

## Checks on the final document

| Check                                    | Result                                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `run_interference_check`                 | 832 records, all with action `none` and a reason. 828 are steel connection parts at their own node, 4 are planned maintenance-zone entries. |
| `check_penetrations`                     | Clean, 3 provisions (two pipes and one ladder).                                                                                                |
| `check_electrical`                       | No findings (2 runs, 4 cables).                                                                                                                |
| `check_hazardous_areas`                  | No findings (13 spaces).                                                                                                                       |
| `check_plant_data`                       | Pass (9 objects).                                                                                                                              |
| `check_supports insulationDensityKgM3=120` | No findings, highest utilisation 0.41.                                                                                                       |
| `check_foundations`                      | OK, highest utilisation 0.12 (E-401 soil bearing, SLS).                                                                                         |
| `check_access rulesets=["iso_14122"]`    | 0 fail. 1 warning: no project edge-drop rule is given.                                                                                          |
| `refresh_drawings`                       | 4 / 4 drawings current.                                                                                                                         |
| `check_s3d_export`                       | `warn`: 0 errors, 17 warnings, 13 info (below).                                                                                                 |

## Smart 3D package

The package was written by this command:

```bash
node server/bin/llull.cjs export_s3d_package timestamp=2026-12-03T00:00:00 registers=generic --doc docs/plant/desmet-extraction/desmet-extraction.llull.json --save docs/plant/desmet-extraction/s3d-package/
```

It contains:

- The IFC4 reference model.
- CIS/2 and SDNF steel.
- One PCF per line, each with its `.s3dmap.csv` sidecar.
- The equipment, nozzle and hierarchy sheets.
- Per-tag equipment STEP files (AP242, exact B-rep from the native `llull-kernel`, OCCT 7.9.2): E-201, E-301, E-401, E-501 and MCC-1.
- The registers and the manifest.

The fixed timestamp makes the package reproducible. The package has 26 files. Every file passed the writer's self-check (re-read
with no mismatches, stable on rewrite). The package report is `warn`: 0 errors, 18 warnings, 14 info.

The `check_s3d_export` warnings are deliberate open items for the Smart 3D administrator:

- `S3D_MAP_UNVERIFIED` (9): the nine mapping tables are project assumptions with `unverified: true`. Replace them with the client
  catalogue export (`import_s3d_mapping` with `unverified: false`).
- `S3D_EQP_FIELD_DEFAULTED` (7): EndPractice, ScheduleThickness and EndStandard of the nozzles come from the codelist default rows.
- `S3D_EQP_FLOW_UNKNOWN` (1): manway E-401:M1 has no line, so it is written as flow "both".
- `S3D_REF_NO_BODY` (1, package only): stairs ST1 and ST2 are reported as having no body. This is a false positive. Each landed stair
  is an `IfcStair` container that aggregates two `IfcStairFlight` and an `IfcSlab` landing, and each of those has its geometry.

## Open review items (`todo_list`)

- **Unverified data.** Spec DS150 is a draft. Catalogue rows are grade B/C project inputs (`RTE_SPEC_UNVERIFIED`, `EQP_TABLE_UNVERIFIED`):
  the dimensions come from the repository's ASME B16.5 / B16.9 data packs, and the remaining values are project inputs to verify
  against the editions.
- **Manway flange.** The E-401 manway M1 DN500 flange is a placeholder (`EQP_FLANGE_PLACEHOLDER`). The project catalogue has no sourced
  NPS 20 Class 150 row, and none was invented.
- **Mitred bend.** L-104 uses a 3-cut mitred bend, R 600 (`RTE_NONSTANDARD_FITTING`). A qualified reviewer accepts the mitre pressure design.
- **Supports.** `check_supports` needs `insulationDensityKgM3` for the insulated lines (`HSP_LOAD_UNKNOWN`). The figures above use 120 kg/m³.
- **Disconnected ports.** Vent, drain and instrument taps and the manway have no line (`RTE_DISCONNECTED_PORT`). This is expected: they are
  spares and blinds.
- **Access.** The ISO 14122 rule is grade B (`STA_RULE_UNVERIFIED`), and no project edge-drop threshold is given (`STA_EDGE_RULE_UNSET`).

## Deviations and llull limitations found

- **Steel-node self-clashes.** `add_assembly_connections` parts clash with the members and with the other connection parts of the same
  node. That gives 828 severe hits on a model that is correct. They are accepted with reasons in plan 11, and `build_plans.py --review`
  recognises them geometrically. The interference engine should treat a connection and the members it joins as one assembly.
- **Vessel envelope.** The interference engine uses the vessel's bounding box, not its body, near the DT and the conditioner. Routes were
  kept outside the box.
- **Aggregate stairs.** Rule S3D-REF-06 should not flag an `IfcStair` whose aggregated flights and landing carry the bodies.
- **Render layers.** `render_view` does not honour a hidden layer for slabs. The renders hide the gratings with a `cut` on `slab-*:body`.

## Rebuild

```bash
python3 docs/plant/desmet-extraction/build_plans.py <production-plan.json>   # regenerate 01..10 from the production script plan
docs/plant/desmet-extraction/build.sh                                           # plans 01..11 into desmet-extraction.llull.json
python3 docs/plant/desmet-extraction/build_plans.py --review <doc after plan 10> # only if record ids changed
```

The plans need no generator to run: `build.sh` applies the committed JSON. Step ids are deterministic, so the review plan stays valid
while plans 01–10 are unchanged.
