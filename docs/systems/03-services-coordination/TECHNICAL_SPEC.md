# Systems 03 SVC — Services coordination and model management: technical specification

Companions: [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) (`FR-SVC-nn`) · [validation/README.md](validation/README.md) (`VC-SVC-nn`) ·
Decision [SYS1](../../decisions/SYS1-generic-building-services.md).

## 1. Baseline

Reusable: building rooms (`add_room`), levels and grids (`add_grid_system`), `add_pipe_support` (4 symbolic types, steel attach /
re-attach, span placement), `check_clashes` (domain-aec) and `create_clash_issues` / review issues (core `commands/review`),
`allow_interference` (core assembly), section boxes / viewpoints, PLM lifecycle and release-lock guard (`packages/plm`),
`set_deliverable_status` (08 DAT), tag formats (08 DAT), civil CRS (`set_coordinate_system`), plant hierarchy (08 DAT),
`export_piping_ga` / sheets / drawing views.

## 2. Architecture

| Area                          | Home                                                                      | Why                                                       |
| ----------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------- |
| Design basis, rule sets       | `packages/domain-aec/src/systems/shared/` (plugin `systems-basis`)        | consumed by every systems / plant / building check        |
| Spaces                        | `systems/spaces/` (plugin `spaces`, slice `doc.systems.spaces`)           | rooms, plant areas, compartments, volumes in one object (SYS-6) |
| Supports (all services)       | `systems/supports/` (plugin `services`, slice `doc.systems.services`)     | pipes, ducts, containment share assemblies                |
| Penetrations, firestops       | `systems/penetrations/` (plugin `services`)                               | any service × any host                                   |
| Coordinate frames, grids      | `systems/coordinates/` (plugin `coordinates`)                             | conversion at command boundaries for every AEC command    |
| Tagging engine, classification | `systems/naming/` (plugin `systems-basis`); 08 DAT tag formats become grammars | one engine for every discipline                     |
| Interference records          | core `commands/review/` + plugin provider `clashBodies(doc, aspects)` (SYS1 O1) | mechanical documents need them too                 |
| Object status                 | core guard + `packages/plm` generalisation (SYS1 O1)                       | every entity, not only plant                              |
| To Do List, integrity         | core `commands/inspect/` + plugin provider `checkProviders` (SYS1 O1)      | every document                                            |
| Drawings by volume / query    | core `commands/drawings/` (view styles, label rules, out-of-date) + plugin graphic providers | every document; disciplines add styles           |
| Copy / mirror with relationships | core `commands/edit/` + plugin `mirrorBehaviour` per kind               | every document                                            |
| Work packaging                | `systems/construction/` (plugin `construction`)                           | AEC only                                                  |

### 2.1 Technical requirements

| Id        | Requirement                                                                                                                                                                                                                                         | FRs          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| TR-SVC-01 | `doc.systems.basis = { context, region, units, ruleSets: [{ id, version, approved }], projectValues }`; `ruleValue(doc, setId, key)` returns `{ value, unit, source, grade }` or a `SVC_RULE_VALUE_MISSING` finding; never a literal default.          | 01, 02       |
| TR-SVC-02 | Rule-set schema (`validation/data/rulesets/*.json` of the three packs): `{ id, title, version, region, contexts, licence, values: { key: { value, unit, source, grade, region?, contexts?, required? } } }`; a contract test validates every rule-set file of `docs/systems`. | 02           |
| TR-SVC-03 | Space = `{ id, name, number?, parentId?, shape: box | prism | fromRoom(roomId) | fromElements(ids), purposes: Purpose[], attachedTo? }`; `add_room` registers rooms as space providers (no data copy); membership from the BVH (centroid / overlap / inside).      | 03, 04       |
| TR-SVC-04 | Working-space generator reads equipment electrical ports (voltage to ground, live-front face) and the rule set; creates attached `working_space` spaces; checked as keep-out.                                                                          | 05           |
| TR-SVC-05 | Support catalogue rows `{ type, sizes, properties (S, I, Wy, Mperm, rated load at T), source, grade }`; assemblies `{ slots, tiers, rules }`; trapeze solved as a simply supported beam with point loads (reactions, M(x), δ by superposition), rods in tension, utilisation per component. | 08–11        |
| TR-SVC-06 | Seismic: `Fp(edition, inputs)` (ASCE 7-16 eq. 13.3-1 with bounds; 7-22 later), `Fa(EC8)`, NFPA 13 spacing → brace positions; results stored on the support as load cases.                                                                          | 12           |
| TR-SVC-07 | Penetration finder: BVH of hosts (walls, slabs, decks, bulkheads, members) × service bodies; a crossing record `{ service, host, point, axis, hostRating, provision?, opening?, sleeve?, firestop? }`, re-derived (L8); provisions are user data.         | 14, 15       |
| TR-SVC-08 | Aspects: plugins expose clash bodies per aspect (`physical`, `insulation`, `maintenance`, `operational`); interference test = pairs of aspects with Required / Optional / Off and clearance distance per class pair; records keyed by sorted ids + aspects + test id. | 21, 22       |
| TR-SVC-09 | Status machine (FR-SVC-22) as a pure reducer `(previousRecords, foundPairs, userActions) → records`; unit-tested with the Navisworks transition table (VC-SVC-13).                                                                                     | 22           |
| TR-SVC-10 | Object status guard: `execute` refuses a mutating command touching an object whose state is Published / approved (`SVC_OBJECT_LOCKED`) — registered by the status plugin through the guard extension point (SYS1 O1); revision command re-opens with a reason. | 23           |
| TR-SVC-11 | To Do providers `(doc) => Finding[]` registered by plugins; aggregator sorts (state, severity, code, object id); a contract test asserts every `check_*` command is wrapped by a provider.                                                          | 24, 25       |
| TR-SVC-12 | Drawing records `{ id, source: volume | query, viewStyle, views, contentHash, svgSha256, revision }`; content hash = canonical JSON of what the style reads; update regenerates only out-of-date ones (byte-identical otherwise) and clouds changed objects. | 26           |
| TR-SVC-13 | Frames: `toWorld(frame, p)` / `fromWorld(frame, p)` for `local` (origin + rotation), `map` (IfcMapConversion: E, N, H, abscissa / ordinate normalised, scale), `ship` (frame table, axis signs), `alignment` (station / offset on polyline + arcs); round trip ≤ 1e-9 m. | 17, 18       |
| TR-SVC-14 | Tagging grammars: ordered segments with literal / enum / number / reference kinds and separators; built-in grammars `iso81346`, `kks`, `lineNumber` (08 DAT template), `room`, `cable`, `support`; parse is total (error positions), format is the inverse. | 19           |
| TR-SVC-15 | Copy / mirror: reflection p' = p − 2((p − q)·n)n, d' = d − 2(d·n)n; per-kind behaviour table supplied by plugins; nested `execute` of create commands (L10).                                                                                         | 27           |

## 3. Commands (all unbuilt)

| Group        | Commands                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basis        | `set_design_basis`, `import_rule_set`, `list_rule_sets` (ro), `approve_rule_set`, `set_project_rule_value`                                                                  |
| Spaces       | `define_space`, `update_space`, `delete_space`, `attach_space`, `space_contents` (ro), `generate_working_spaces`, `check_spaces` (ro), `check_hazardous_areas` (ro), `egress_check` (ro) |
| Supports     | `import_support_catalog`, `define_support_assembly`, `place_supports` (by span / point / structure / rule, any service), `place_trapeze` (multi-service, tiers), `support_loads` (ro), `check_supports` (ro), `seismic_bracing`, `support_bom` (ro), `export_support_drawing` (ro), `convert_pipe_support` |
| Penetrations | `find_penetrations` (ro), `request_provision`, `set_provision_status`, `create_openings_from_provisions`, `assign_firestop`, `check_penetrations` (ro)                      |
| Frames       | `define_coordinate_system`, `define_map_conversion`, `define_ship_frames`, `define_alignment_frame`, `coordinates_in_frame` (ro), `add_elevation_plane`, `add_radial_grid`, `import_grid`, `export_grid` (ro) |
| Naming       | `define_tag_grammar`, `parse_tag` (ro), `retag_objects`, `set_classification`, `apply_identification_colours`                                                              |
| Coordination | `set_interference_aspects`, `run_interference_check`, `set_interference_status`, `group_interferences`, `set_object_status`, `revise_object`, `plant_todo_list` → generalised as `todo_list` (ro), `check_integrity` (ro), `repair_integrity`, `object_relationships` (ro), `define_view_style`, `define_label_rule`, `create_volume_drawings`, `create_drawings_by_query`, `refresh_drawings` (ro), `update_drawings`, `add_key_plan`, `copy_objects_with_relationships`, `mirror_objects` |
| Packaging    | `define_work_package`, `assign_work_package`, `delete_work_package`, `set_work_package_schedule`, `generate_work_packages`, `work_package_report` (ro) (built, S3P-M11, §7 Work packaging)                                         |

## 4. Finding codes

`SVC_RULE_VALUE_MISSING`, `SVC_RULESET_UNAPPROVED`, `SVC_KEEP_OUT_VIOLATED`, `SVC_WORKING_SPACE_VIOLATED`, `SVC_ESCAPE_OBSTRUCTED`,
`SVC_EGRESS_WIDTH`, `SVC_HAZARD_RATING`, `SVC_SUPPORT_OVERSTRESS`, `SVC_SUPPORT_DEFLECTION`, `SVC_ROD_UNDERSIZED`,
`SVC_SPAN_EXCEEDED`, `SVC_SEISMIC_UNBRACED`, `SVC_UNOPENED_CROSSING`, `SVC_FIRESTOP_RATING`, `SVC_FIRE_DAMPER_MISSING`,
`SVC_PROVISION_ORPHAN`, `SVC_OBJECT_LOCKED`, `SVC_TAG_INVALID`, `SVC_INTEGRITY_*`, `SVC_DRAWING_OUT_OF_DATE`.

## 5. Milestones

| Milestone | Content                                                                          | FRs            | Effort |
| --------- | -------------------------------------------------------------------------------- | -------------- | ------ |
| SVC-M0    | owner decision SYS1 O1 (extension points), rule-set schema + contract test       | 01, 02         | 0.5 wk |
| SVC-M1    | design basis, spaces (rooms as providers), membership, working spaces             | 01–05          | 2 wk   |
| SVC-M2    | interference aspects + records + status machine; object status guard; To Do List; integrity | 21–25 | 3 wk   |
| SVC-M3    | supports for all services, trapezes, checks, seismic, deliverables                | 08–13          | 4 wk   |
| SVC-M4    | penetrations, provisions, firestops                                               | 14–16          | 2 wk   |
| SVC-M5    | frames, grids, tagging engine, classification                                     | 17–20          | 2.5 wk |
| SVC-M6    | drawings by volume / query, view styles, out-of-date (**built** as S3P-M7, §7)    | 26             | 4 wk   |
| SVC-M7    | copy / mirror, relationships, work packaging, hazardous / cleanroom / egress      | 06, 07, 27–29  | 3 wk   |

## 6. Test map

| Test file (to build)                                     | VCs                     |
| -------------------------------------------------------- | ----------------------- |
| `tests/unit/systems/supports/*.test.ts`                   | VC-SVC-01..07, 12        |
| `tests/unit/systems/spaces/*.test.ts`                     | VC-SVC-08, 09, 11        |
| `tests/unit/systems/coordinates/*.test.ts`                | VC-SVC-10, 14            |
| `tests/unit/contract/interferenceStatusMachine.test.ts`   | VC-SVC-13                |
| `tests/unit/systems/penetrations/*.test.ts`               | VC-SVC-15, 16            |
| `tests/unit/systems/contextPlans.test.ts`                 | VC-SVC-17..20            |
| `tests/unit/systems/genericContexts.test.ts` (**built**)  | VC-SVC-21                |

## 7. As built (gap 12 S3P-M5 / M6 / M7 / M9 / M11, 2026-12-02..03)

No core change: plugins in `packages/domain-aec/src/systems/` (SYS1 O1 extension points still the owner's decision).

| Area | Plugin (toolset), folder | Commands | Tests |
| ---- | ------------------------ | -------- | ----- |
| Supports (part of SVC-M3) | `supports` (`supports`), `systems/supports/` | `import_support_catalog` (rows may carry strut section properties: `sectionModulusMm3`, `inertiaMm4`, `elasticModulusMpa`, `allowableStressMpa` / `allowableMomentNm`, `weightKgPerM`, rod / post `maxPipeDn`), `define_support_assembly`, `place_supports` (fixed template or `byRule`, by spacing or points, nearest / named steel, or `reference` = elevation / coordinates plane / building level / slab), `place_trapeze` (one support, several pipes on a catalogue strut: hung on 2 rods from steel or a reference, or standing on 2 posts; services = pipes, HVAC ducts (`kind duct`, sized runs: sheet = perimeter x spec gauge x steel density, insulation annulus x the given density) or electrical trays (`kind tray`: own `kgPerM` + the `kgPerM` of the cables routed over the leg), centred or at `firstOffsetMm`, recorded `pointLoads` for anything else), `support_loads` (tributary weight or recorded stress reactions; a trapeze service counts as a support of its run), `check_supports` (HSP_OVERLOADED, HSP_UNVERIFIED_RATING, HSP_LOAD_UNKNOWN, HSP_TRAPEZE_OVERSTRESS, HSP_TRAPEZE_DEFLECTION, HSP_ROD_UNDERSIZED, HSP_TRAPEZE_SECTION_MISSING, unresolved supports with HSP_REFERENCE_UNKNOWN / HSP_REFERENCE_SIDE / HSP_TRAPEZE_GEOMETRY / HSP_TRAPEZE_SPAN), `support_bom`, `export_support_drawing` (SVG / DXF; trapezes get a front view) | `tests/unit/systems/supports/` (strut: VC-SVC-03, 04, 05, 07; reference; trapezeReaders), SC-S3P-03 |
| Spaces (part of SVC-M1, SVC-M7 hazardous) | `spaces` (`spaces`), `systems/spaces/` | `define_space`, `attach_space`, `delete_space`, `space_contents`, `check_spaces`, `set_ex_rating`, `check_hazardous_areas`; attached maintenance / operation spaces in the interference check | `tests/unit/systems/spaces/`, SC-S3P-06 |
| Frames and grids (part of SVC-M5) | `coordinates` (`coordinates`), `systems/coordinates/` | `define_coordinate_system`, `define_ship_frames` (uniform or variable frame table, axis signs, "Fr50" labels + offset), `define_alignment_frame` (station / offset on lines + arcs, or on a civil alignment), `define_map_conversion` (IfcMapConversion; one conversion with the site CRS of `set_site_crs`, written by `export_ifc`), `set_active_coordinate_system`, `coordinates_in_frame` (ro; `frame` any kind, `system` kept), `list_coordinate_systems`, `add_elevation_plane`, `add_radial_grid`, `grid_point` | `tests/unit/systems/coordinates/` |
| Penetrations (SVC-M4) | `penetrations` (`coordination`), `systems/penetrations/` | `find_penetrations` (ro: crossings of pipe runs, HVAC ducts, electrical trays / conduits with slabs, walls, gratings, steel members, insulation aware), `request_provision` (opening / sleeve = OD + 2 x insulation + 2 x clearance, linked to the crossing, re-derived), `set_provision_status` (requested / approved / rejected / built), `create_openings_from_provisions` (real slab openings through `add_slab_opening`, real wall openings through `add_window` material void, grating panel openings and I-section member web holes in the evaluated meshes and clash boxes; hollow sections get a record), `remove_provision`, `assign_firestop`, `check_penetrations` (ro: `SVC_UNOPENED_CROSSING`, `SVC_FIRESTOP_RATING`, `SVC_PROVISION_ORPHAN`, `SVC_PROVISION_STALE`); To Do List provider, integrity (dangling provision), clash exemption of covered crossings, IFC IfcOpeningElement + IfcRelVoidsElement and sleeve IfcPipeSegment (USERDEFINED SLEEVE) | `tests/unit/systems/penetrations/`, SC-S3P-05 |
| Drawings (SVC-M6) | `drawings` (`drawings`), `systems/drawings/` | `define_view_style`, `define_label_rule`, `list_view_styles` (ro), `create_volume_drawings`, `create_drawings_by_query`, `refresh_drawings` (ro), `update_drawings`, `add_key_plan`, `set_drawing_template`, `export_volume_drawing` (ro), `delete_drawings`; true outlines, per-view content hash, six report tables; see S3P TECHNICAL_SPEC §13 (S3P-M7) | `tests/unit/systems/drawings/`, SC-S3P-09 |

Active frame (S3P-CRD-02): `set_active_coordinate_system` stores the frame in the slice; only `define_space`, `add_elevation_plane`, `add_radial_grid`, `coordinates_in_frame` and the plant equipment placements `add_vessel`, `add_process_column`, `add_heat_exchanger`, `add_storage_tank`, `add_pump` (`location` + plan rotation: the frame X heading is added to the rotation; `frame` param, summary and `data.inputFrame` say so) read their inputs in it (each has a `frame` / `system` param that wins, `"world"` bypasses it, and the summary says when the active frame was used). By frame kind: `coordinates_in_frame` and the equipment placements convert in every kind (alignment: station / offset); `define_space` converts in systems, ship frames and the map and is refused with an alignment frame (`SPC_FRAME_UNSUPPORTED`); `add_elevation_plane` / `add_radial_grid` use an active coordinate system only and are refused (`CRD_ACTIVE_UNSUPPORTED`) under a ship / alignment / map frame unless `system` is given: never a silent world. `export_ifc` warns `IFC_MAP_HEIGHT_SCALE` when a ground-scale site CRS makes IFC heights differ by (1 - scale) z. Frame names are unique among names and ids; "map" and "world" are reserved. Routing (`route_pipe`, `route_duct`, `route_containment`): start / to / via points AND compass or vector directions (legs, open-end directions, stem / flat directions) are read in the frame; compass names map to world names only for axis-aligned frames (rotation a multiple of 90 degrees within 1e-9, ship `aft` / `starboard` / `down` signs allowed, map scale 1, lengths stay mm, slope fall and flat top / bottom stay physical world); alignment, off-axis and scaled-map frames are refused by name (`RTE_` / `HVC_` / `ELC_FRAME_UNSUPPORTED`), never read as world; `route_duct` `from.point` also takes a ship label (`["Fr40", 0, 2600]`); data.inputFrame reports the world start. Piping placement: `add_branch` (`at.point`, `to`, `via`, leg directions; `at { leg, distance }` frame independent), `edit_route` (`delta` rotated, `point` / `points` converted; indices and lengths frame independent), `add_tie_in_point` (`position`, `direction`), `route_problem` / `auto_route_pipe` (open-end `from` / `to` points and directions, `keepOutBoxes`: both corners converted and min / max re-taken so a 90 degree box stays axis-aligned, `preferElevations`: frame z; `{ portId }` ends and entity-id keep-outs are frame independent; a `solution` is always world) and `auto_route_lines` / `route_lines_order` (per line `frame`, else `common.frame`; the `common` `keepOutBoxes` / `preferElevations` are read once in `common.frame`, never in the frame of the line; branches: `at.point`, `at.nearTo`, `to`, `via`, legs, own `frame`) take the same `frame` param, the same axis-aligned rule and the same refusal (`RTE_FRAME_UNSUPPORTED`, mm check first), report the frame in the summary and `data.inputFrame` / `data.inputFrames`, and results (data, stored runs, tie-ins) stay world; every frame-read point is snapped to 1e-6 mm in one place (`pointIn`, only when a frame is set) and a point that is not finite in world is refused (`RTE_FRAME_UNSUPPORTED`); an internal `add_branch` (`route_pipe` from.onRun, `auto_route_lines` branches, `import_pcf as: route`) passes `frame: "world"`. Boundary: `add_nozzle` and `add_equipment_port` (equipment-local), along-run supports / air terminals, and building elements in document units (walls, slabs) take world coordinates. Replay compatibility: the active frame (`set_active_coordinate_system`, slice field `active`) and every frame-aware input were added together on 2026-12-02 (none is on `origin/main` before that), so no stored history can hold an active frame followed by a world-coordinate call of a frame-aware command: no migration is needed; a command that composes another frame-aware command with world data passes `frame: "world"` (`import_pcf as: route` does). `route_pipe` converts every point (`from.onRun.at.point`, `to.point`, `via`, open-end points); `{ leg, distance }` and `from.run` / `atMm` stay frame independent; tiers of `route_containment` stack along world +Z; in the map frame points are metres while leg lengths stay mm; a frame label outside a ship frame is refused by name; a refusal names `paths: ['frame']` only when the caller gave `frame`. Every other command takes world coordinates; a plugin adopts the active frame with `inputFrame` / `toWorldPoint` (`systems/coordinates/inputFrame.ts`) and adds its name to `ACTIVE_FRAME_COMMANDS`.

Penetrations as built (SVC-M4): crossings are re-derived on every read (never stored); provisions keep their source, host and the last derived crossing snapshot and follow the service through `reconcile`; refusals `PEN_*`, finding codes the generic `SVC_*` of §4. Provisions: unfrozen ones follow their crossing, built / cut ones are frozen and go stale (`SVC_PROVISION_STALE`); a requested provision exempts nothing from the clash check, an approved / built one exempts exactly the bodies of the crossing its snapshot contains. Approved / built sleeves are derived bodies and parts of their pipe run (penetration spool). Not built of SVC-M4: cuts of hollow sections (a record only), a fire damper rule (`SVC_FIRE_DAMPER_MISSING`), hostRating from a rule set (the required seal rating is given per provision), BCF export of provisions.

Not built: design basis and rule sets (SVC-M0 / M1), space purposes and rooms as space providers, working-space generator, trapeze tiers, supports of single ducts and containment runs (a duct or tray is carried only on a trapeze), span tables (VC-SVC-06), seismic bracing, grid import / export (CSV / XLSX), tagging grammars,
copy / mirror and work packaging (SVC-M7). The plans SC-SVC-01..08 keep these steps unbuilt; their built commands are no longer listed as unbuilt
(`unbuiltParams` names the `purposes` and `frame` params the built commands do not take).

Trapeze model (as built): the strut axis is horizontal across the first service (`left normal` of its direction); the strut crosses every later service where its axis
meets the pipe (its `alongMm` is a hint), the strut top sits under the lowest pipe surface (insulation included) and the rods / posts bear on the member, reference or
slab at each end (a rod measures from the strut underside to the structure part). Statics: simply supported beam on the two rods, point loads = service loads (tributary
weight, a recorded stress reaction, or the service's own `loadN`) + `pointLoads`; reactions by moments, M at the loads, stress = M / S, deflection by superposition
(span / deflection, limit `deflectionLimit`, default 240), rod tension = reaction + half the strut weight (the strut weight is not in M or the deflection, as VC-SVC-04
has it). The rod is the smallest `connectorType` row (default `rod` / `post`) whose `ratedLoadN` covers the tension within its `maxPipeDn`, or `connectorDiameter` fixes
one. Finding codes keep the plugin's `HSP_` prefix: `HSP_TRAPEZE_OVERSTRESS` = SVC_SUPPORT_OVERSTRESS, `HSP_TRAPEZE_DEFLECTION` = SVC_SUPPORT_DEFLECTION,
`HSP_ROD_UNDERSIZED` = SVC_ROD_UNDERSIZED (the services plugin renames when it replaces this one). Supports by reference: `reference` replaces `memberId`; planes are
read from `systems/coordinates` (world elevation of an elevation plane), `building` levels and slabs (underside for hangers, top for rests; the support point must
be over the slab and outside its openings); the rod / leg length is always re-derived. Plans SC-SVC-01 / 03 now run their built steps (`tests/unit/systems/supports/svcPlans.test.ts`): real pipes (tie-ins, `route_pipe`), an HVAC duct and an electrical tray, a beam, the strut / rod catalogue, `place_trapeze` and `check_supports`; steps of unbuilt commands (`set_design_basis`, `seismic_bracing`, penetrations) stay listed as unbuilt. Their expected rows read `stressMpa` (92.158 MPa = 13 366.3 psi) and `strutUtilisation` (0.959 MQ-41-L, 0.661 P1000).

Work packaging as built (S3P-M11, FR-SVC-28; plugin `construction`, toolset `coordination`, slice `doc.systems.construction`, folder `systems/construction/`):

- Model: `packages { id, kind cwa | cwp | ewp | iwp, name?, parentId?, members { spaceIds?, systems?, objectIds? } }` plus the order. Hierarchy: a `cwa` is a root, a `cwp` hangs under a `cwa`, an `ewp` and an `iwp` under a `cwp`
  (the parent is optional). Members are stored as ids (`define_work_package` / `assign_work_package` resolve a space name, a pipe line number, an HVAC system name or an element mark and refuse an unknown or ambiguous one), so a rename never
  breaks a package; nothing derived is stored.
- Installable objects (`installables.ts`): building elements of the kinds member, beam, column, slab, wall, curvedWall, footing, equipment, pipe, tray, stair, steelStair, radialStair, ladder, railing, grating, plate, pipeSupport; pipe runs,
  duct runs, containment runs and cables. Quantities per object, from the sources of the takeoff commands so the partition adds up to the document takeoff: `pipeLengthM` = cut pipe of the run (`piping_takeoff` totalPipeMm) and legacy pipe
  elements, `welds` = butt + branch + socket + mitre welds, `steelMassKg` = member mass (`quantity_takeoff`), `concreteM3` = net concrete slabs, walls, columns, beams, footings (material containing "concrete"), `cableLengthM` = routed
  length (`electrical_takeoff`), `ductAreaM2` = sheet area (`hvac_takeoff`).
- Membership is re-read at report time: a space package holds the installable objects whose centroid is inside the space now (cables have no body), a system package every run of the pipe line / HVAC system now, an object package the named ids.
  A package rolls up its descendants (each object once). `work_package_report` returns rows, the installable total, `partition { iwpSum, documentTotal, equal }` and findings: `CWP_UNASSIGNED` (in no IWP), `CWP_DOUBLE_ASSIGNED`,
  `CWP_MEMBER_MISSING` (a named space / system / object is gone), `CWP_QUANTITY_STALE` (a run that does not derive, an unsized duct, an unrouted cable: left out of the sums). The same findings are To Do rows (provider
  `work_package_report`, discipline `construction`, fix command `assign_work_package`). `assign_work_package { mode add | remove | replace, exclusive }` (exclusive moves explicit objects out of the other IWPs).
- Generation and schedule: `generate_work_packages { by space | system | discipline, prefix }` makes a cwa, a cwp and one IWP per space (kinds area / zone) / pipe line and HVAC system / discipline (the objects of the moment; `onlyUnassigned`); `set_work_package_schedule` stores `plannedStart` / `plannedEnd` (calendar dates); the report derives each package's `percentComplete` = approved objects / objects (`set_object_status`) and flags `CWP_LATE` against its `asOf` date (no clock is read). Not built: a tabbed Workspace Explorer (the package tree is `data.packages` of the report).


### S3P-FU2 follow-up (designed supports, spaces, coordinates, 2026-12-03)

- **Designed (container) supports** (S3P-HSP-04): `place_designed_support` / `remove_designed_support`; slice `designed` / `designedOrder` (ids `hdsg-`). A support whose structure is steel members of one
  catalogue `section` row inside the support: `goal_post` (two posts `widthMm` apart under a beam), `t_post` (one post, a beam `widthMm`, the pipe `eccentricityMm` off the post), `cantilever` (post beside the pipe
  on `side`, an arm `armMm`). Posts stand on `base` (a reference plane as `place_supports`), the beam / arm top is the pipe underside (insulation included). Members, load (tributary pipe weight; the support is a
  support of its run for `tributarySpans`), statics and body are re-derived (reconcile, restore); only the intent is stored. Statics: goal post simply supported beam, M = P L / 4, delta = P L3 / (48 E I); T post
  M = P e, delta = P e3 / (3 E I) + P e2 h / (E I); cantilever M = P a, delta = P a3 / (3 E I) + P a2 h / (E I) (h = post length + depth / 2, the height to the beam centroid: the post's rotation P a h / (E I) times the reach); stress = M / S, utilisation = max(stress / allowable, M / permissible moment); the members' self weight is not in M or delta. Findings
  HSP_DESIGNED_OVERSTRESS, HSP_DESIGNED_DEFLECTION (span / delta < `deflectionLimit`), HSP_DESIGNED_SECTION_MISSING, HSP_LOAD_UNKNOWN, plus the resolution codes (HSP_LINE_UNKNOWN, HSP_DESIGNED_SECTION,
  HSP_DESIGNED_GEOMETRY, HSP_REFERENCE_*). Surfaces: `support_loads` (`data.designed`), `check_supports`, `support_bom` (one row per member with cut length and mass), `export_support_drawing` (front view),
  clash bodies `<id>/post-n|beam|arm`. Posts are not checked for buckling. Tests `tests/unit/systems/supports/designed.test.ts`.
- **Spaces** (S3P-SPC-01): `define_space_from_selection` (union of the object bounds + margin, box) and `define_space_along_path` (shape `path { polyline, width, zMin, zMax }`: a rectangle per segment, extended by half the width
  at both ends). Membership is exact: point containment, penetration depth (separating axes) and "inside" by subtracting the convex pieces; prisms and rotated attached boxes use the same pieces (`spaces/pieces.ts`).
- **Grids and relative entry** (S3P-CRD-05 / 06): `export_grid` / `import_grid` (one table `table, name, label, x1, y1, x2, y2, value, system` as CSV or XLSX: axes, elevation planes, radial grids; atomic, formula guard);
  points of `define_space`, `define_space_along_path`, `add_radial_grid` and the equipment `location` accept `{ relativeTo: { object | port | gridPoint | previous }, offset }` (`coordinates/relativeEntry.ts`,
  resolved once to the frame the command reads; the routing commands keep typed points).
