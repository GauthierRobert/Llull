# Gap 12 S3P — Smart 3D capability parity: technical specification

Gap id: **S3P** · Status: S3P-M1..M3 built 2026-12-01, S3P-M4..M9 built 2026-12-02, S3P-M10..M12 built 2026-12-03 (§13): every milestone of §10.2 built; parity 100 % (140 / 140 in-scope rows full; S3P-CIV-03 conveyors were WONT by priority and were built at the owner's request, 2026-12-03) · Written 2026-11-30 · Companions:
[FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) (`FR-S3P-nn`) · [GAP_ANALYSIS.md](GAP_ANALYSIS.md) · [PARITY_MATRIX.md](PARITY_MATRIX.md) ·
[validation/README.md](validation/README.md) (`VC-S3P-nn`).

## 1. Current state in llull (baseline 2026-11-30)

The plant layer is ten plugins under `packages/domain-aec/src/plant/` plus the building / industrial model in
`packages/domain-aec/src/{building,industrial,steel}` (≈ 360 plant-related commands; toolsets `piping` 73, `plant_structures` 24,
`plant_equipment` 20, `plant_data` 20, `pipestress` 31, `pid` 26, `building` 62, `scan` 26, `review` 64). The slice is
`doc.plant` with one optional sub-record per area (rule D2): `piping`, `fabrication`, `pid`, `data`, `stress`, `display`,
`structures`, … ([../README.md](../README.md)).

What exists and is reused by this gap:

| Reused piece                                           | Where                                                            | Used by                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------ |
| Port model `<tag>:<mark>`, `ConnectionPort`, `PortRef` | `plant/piping/ports.ts`, `plant/equipment/model.ts` (D3)         | HVAC, raceway, equipment ports                         |
| Compass-leg routing, run legs, stretch on port move    | `plant/piping/routeLegs.ts`, `routeTurns.ts`, `stretch*.ts`      | `route_duct`, `route_containment`, `route_containment` |
| Spec store, revision, approval, diff                   | `plant/spec/*`                                                   | HVAC / cableway / conduit specs                        |
| Derived parts re-derived on load (L8), derivation memo | `plant/piping/derive*.ts`, `derivationMemo.ts`                   | ducts, trays, supports                                 |
| Clash bodies of plant parts, BVH broad phase           | `plant/piping/clashBodies.ts`, `industrial/clash`, `instanceBvh` | interference records                                   |
| Support attach / re-attach to steel                    | `industrial/piping/*`, `plant/piping/runSupports.ts`             | support assemblies                                     |
| Plant data classes, hierarchy, tag formats, reports    | `plant/data/*`                                                   | To Do List, naming, select lists                       |
| Sheets, drawing views, SVG / DXF writers               | `commands/drawings`, `plant/fabrication/ga`                      | volume drawings                                        |
| Section boxes, viewpoints, colour profiles, BCF issues | review plugin                                                    | spaces, interference records                           |
| PLM release lock guard                                 | `packages/plm` (`plmReleaseLock` contract)                       | object status guard                                    |

## 2. Target architecture

**Revised 2026-11-30 (decision [SYS1](../../decisions/SYS1-generic-building-services.md)):** everything generic is delegated to the domain-neutral packs in [`docs/systems/`](../../systems/README.md) (one design for buildings, factories, data centres, tunnels, ships and plants); only plant-specific items stay here. The command names in §4 are the generic ones. Remaining plant plugins live in `packages/domain-aec/src/plant/<area>/`, each adding one optional sub-record to `doc.plant`
(rule D2), registered in `src/app/plugins.ts`. Commands are pure (L3), registry-only (L5); derived geometry is read-only and
re-derived on load (L8). No new core code except where stated (§2.2).

| Plugin (toolset)                                                                                                   | Folder                                          | Slice                      | FRs                                                              |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------- | ---------------------------------------------------------------- |
| **delegated** → `hvac` ([systems 01 HVC](../../systems/01-hvac/TECHNICAL_SPEC.md))                                 | `systems/hvac/`                                 | `doc.systems.hvac`         | 01–05                                                            |
| **delegated** → `electrical` ([systems 02 ELC](../../systems/02-electrical/TECHNICAL_SPEC.md))                     | `systems/electrical/`                           | `doc.systems.electrical`   | 06–09                                                            |
| **delegated** → `services` ([systems 03 SVC](../../systems/03-services-coordination/TECHNICAL_SPEC.md))            | `systems/supports/`                             | `doc.systems.services`     | 10–13 (plant H&S components and drawing styles stay in `plant/`) |
| equipment (existing)                                                                                               | `plant/equipment/`                              | `EquipmentElement.plant`   | 14–16                                                            |
| structures (existing)                                                                                              | `plant/structures/`                             | `doc.plant.structures`     | 17–19, 48                                                        |
| piping (existing)                                                                                                  | `plant/piping/`, `plant/spec/`                  | `doc.plant.piping`         | 20, 21                                                           |
| **delegated** → `spaces` (systems 03 SVC)                                                                          | `systems/spaces/`                               | `doc.systems.spaces`       | 22–24                                                            |
| **delegated** → `coordinates`, naming, status, To Do List, copy / mirror (systems 03 SVC; core extensions SYS1 O1) | `systems/coordinates/`, `systems/naming/`, core | `doc.systems.*`, core      | 25–31, 40, 41, 43 (44 select lists stay in 08 DAT)               |
| **delegated** → core review interference records (systems 03 SVC)                                                  | core `commands/review/`                         | core                       | 32–34                                                            |
| **delegated** → core drawings by volume / query (systems 03 SVC); plant view styles in `plant/`                    | core `commands/drawings/`                       | core                       | 35–39                                                            |
| **delegated** → `construction` (systems 03 SVC)                                                                    | `systems/construction/`                         | `doc.systems.construction` | 42                                                               |
| civil (existing)                                                                                                   | `civil/`                                        | `doc.civil`                | 49                                                               |

### 2.1 Technical requirements

| Id        | Requirement                                                                                                                                                                                                                                                                                                                                                       | FRs                                                                                                                                                                                                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------- | -------------- | ----- |
| TR-S3P-01 | A shared **linear-route kernel** (`plant/common/linearRoute.ts`) factored out of piping: compass legs, sloped legs, via points, port start / end, turn detection, stretch on port move. Pipe, duct, tray and conduit routes call it; piping behaviour is unchanged (golden corpus and 02 RTE plans byte-equal).                                                   | 02, 06, 07                                                                                                                                                                                                                                                                                                      |
| TR-S3P-02 | A shared **spec engine** for non-piping specs: `{ id, revision, status draft / approved, shapes, sizes, fittings[{ type, sizeKey, lossCoefficient?, radius?, … , source }] }`, reusing `plant/spec/store.ts` approval and `diff`; an unapproved spec flags results `unverified`.                                                                                  | 01, 06, 07                                                                                                                                                                                                                                                                                                      |
| TR-S3P-03 | HVAC network model: runs with ports, a system id, flows at terminals summed upstream over the run graph (a tree; a loop is refused `HVA_LOOP`), sizes and losses computed by pure functions in `plant/hvac/sizing.ts` (Altshul–Tsal, Darcy–Weisbach, Huebscher / Heyt–Diaz).                                                                                      | 04                                                                                                                                                                                                                                                                                                              |
| TR-S3P-04 | Raceway graph: tray, conduit and drop segments as edges with capacity (area, class); cables routed by Dijkstra on length with class filter; deterministic tie-break by segment id. Fill and checks are pure functions of the graph and the cable set.                                                                                                             | 06–09                                                                                                                                                                                                                                                                                                           |
| TR-S3P-05 | Support assemblies as data: component rows (`{ type, sizeRange, ratedLoadN, dims, ports }`) and assembly templates (ordered component slots, connection rules, selection rule predicates). Placement derives part geometry; a rule-placed assembly is re-selected when its inputs change (re-derivation, not a stored choice).                                    | 10–12                                                                                                                                                                                                                                                                                                           |
| TR-S3P-06 | Equipment templates follow 03 EQP (`plant/equipment/geometry` + `PlantEquipmentData`); foundations are derived bodies of a `FoundationRecord` keyed on the equipment id; ports gain `discipline: 'piping'                                                                                                                                                         | 'hvac'                                                                                                                                                                                                                                                                                                          | 'cableway' | 'conduit' | 'foundation'`. | 14–16 |
| TR-S3P-07 | Fireproofing and penetrations are derived records attached to a host (member, skirt; slab / wall / grating × run / duct / tray) and re-derived when the host or the crossing moves; their quantities join `quantity_takeoff` and their mass the member self-weight.                                                                                               | 17, 18                                                                                                                                                                                                                                                                                                          |
| TR-S3P-08 | Spaces: `{ id, name, kind, shape: box                                                                                                                                                                                                                                                                                                                             | prism(polygon, zMin, zMax), parent?, attachedTo?, offset? }`; membership by rule (centroid / any overlap / fully inside) from the plant BVH; attached spaces follow the object frame.                                                                                                                           | 22–24      |
| TR-S3P-09 | Coordinate systems: `{ id, name, origin, rotationDegCcw, axisNames }`; a `system` param accepted by `coordinates_in_frame` and by placement commands that take positions (`at`, `location`, `points`), converted once at the command boundary (pure helper `plant/model/coordinates.ts`).                                                                         | 25, 26                                                                                                                                                                                                                                                                                                          |
| TR-S3P-10 | To Do List aggregator: a registry of check providers `(doc) => Finding[]` (piping, equipment, data, P&ID, access, supports, raceway, HVAC, spaces, interference, integrity), each finding `{ code, severity, state, objectIds, fixCommand? }`; deterministic order (state, severity, code, first object id).                                                      | 27                                                                                                                                                                                                                                                                                                              |
| TR-S3P-11 | Integrity check walks every cross-reference of `doc.plant` (ports, run ends, support hosts, tags, links, spaces, drawings, packages) and the derived-id set; repair only removes dangling records or re-links by tag, and lists each action.                                                                                                                      | 28                                                                                                                                                                                                                                                                                                              |
| TR-S3P-12 | Relationship graph built on demand from the same references (no stored graph); `object_relationships` returns parents and children to a depth.                                                                                                                                                                                                                    | 29                                                                                                                                                                                                                                                                                                              |
| TR-S3P-13 | Object status as a **guard** (`CadPlugin.guards`, like the PLM release lock): a mutating command whose `affected` or resolved targets include an object with status ≠ `working` is refused `S3P_OBJECT_LOCKED` before it runs; `set_object_status` itself is exempt; approval requires `role: "reviewer"` and a reason.                                           | 30, 31                                                                                                                                                                                                                                                                                                          |
| TR-S3P-14 | Interference records: key = sorted object pair + aspect pair; a run reconciles with the stored set (kept / new / resolved); severities from the aspect settings; the local check uses the BVH of the affected objects after a command (opt-in setting, result in `data.interference`).                                                                            | 32–34                                                                                                                                                                                                                                                                                                           |
| TR-S3P-15 | Drawings: a drawing record `{ id, source: volume                                                                                                                                                                                                                                                                                                                  | query, viewStyle, views[], contentHash, svgHash, revision }`; generation is a pure function of the document; `refresh_drawings`recomputes content hashes only (fast);`update_drawings` regenerates the out-of-date ones and adds revision clouds around changed objects. SVG byte-determinism as the GA writer. | 35–39      |
| TR-S3P-16 | Copy / mirror of a plant set: a closed set of objects is cloned through the existing create commands (nested `execute`, L10) with transformed params, tags from naming rules; relationships inside the set are re-targeted, those leaving it reported; mirror reflects positions and directions and swaps handed attributes by a per-kind mirror behaviour table. | 40, 41                                                                                                                                                                                                                                                                                                          |
| TR-S3P-17 | Naming rules and select lists as plant data (`doc.plant.data` extension): rule `{ class, template }`, list `{ id, values[] }`; assignment validated.                                                                                                                                                                                                              | 43, 44                                                                                                                                                                                                                                                                                                          |
| TR-S3P-18 | Structural analysis export writes a documented text model (nodes, members, sections, releases, supports, loads) from the steel model; ids stable across exports.                                                                                                                                                                                                  | 19                                                                                                                                                                                                                                                                                                              |
| TR-S3P-19 | Every new kind registers its bodies with `check_clashes`, its IFC mapping with `export_ifc`, its rows with `plant_report` and `quantity_takeoff`, and its colour with the display plugin; a contract test lists the kinds and fails when one surface is missing.                                                                                                  | 45                                                                                                                                                                                                                                                                                                              |
| TR-S3P-20 | `tests/unit/plant/parity/smart3dParity.test.ts` and `parityClaims.test.ts` stay green; a planned command registered without re-grading its matrix row fails the build.                                                                                                                                                                                            | 47                                                                                                                                                                                                                                                                                                              |

### 2.2 Core touch points

None required. The object-status guard uses the existing `CadPlugin.guards` path of `execute`; coordinate conversion lives in
the plant plugin. If FR-S3P-34 (local check after each command) needs a post-command hook, it is a plugin `afterExecute`
observer — flagged for the owner as the only potential core addition (§11 Q2).

## 3. Data model (sub-records of `doc.plant`)

```ts
// plant/hvac/model.ts
interface HvacSlice {
  specs: Record<string, HvacSpec>; // TR-S3P-02
  systems: Record<string, { id: string; name: string; kind: 'supply' | 'return' | 'exhaust' | 'outdoor' }>;
  runs: Record<string, DuctRun>; // legs + ports + shape + size (or 'auto' until size_ducts)
  components: Record<string, DuctComponent>; // dampers, silencers, terminals (with designFlowM3s)
}
interface DuctRun {
  id: string;
  systemId: string;
  specId: string;
  shape: 'rect' | 'round' | 'flat_oval';
  size: { widthMm: number; depthMm: number } | { diameterMm: number } | 'auto';
  from: PortRef;
  to?: PortRef;
  legs: RouteLeg[];
}

// plant/raceway/model.ts
interface RacewaySlice {
  specs: Record<string, RacewaySpec>;
  trays: Record<string, TrayRun>;
  conduits: Record<string, ConduitRun>;
  cables: Record<string, Cable>;
  settings: { trayFillLimit: number; terminationAllowanceMm: number; conduitBendLimitDeg: number };
}
interface Cable {
  id: string;
  tag: string;
  odMm: number;
  bendFactor: number;
  segregation: SegregationClass;
  from: PortRef;
  to: PortRef;
  route?: string[]; /* derived segment ids */
}

// plant/supports/model.ts
interface SupportsSlice {
  catalogs: Record<string, SupportCatalog>;
  assemblies: Record<string, AssemblyTemplate>;
  placed: Record<string, PlacedSupport>;
  rules: SelectionRule[];
}

// plant/spaces/model.ts
interface SpacesSlice {
  spaces: Record<string, Space>;
}
interface Space {
  id: string;
  name: string;
  kind: 'area' | 'zone' | 'drawing_volume' | 'keep_out' | 'maintenance' | 'escape' | 'operation' | 'lifting' | 'hazardous';
  shape: { box: [Vec3, Vec3] } | { prism: { polygon: Vec2[]; zMin: number; zMax: number } };
  parentId?: string;
  attachedTo?: { objectId: string; offset: Vec3 };
  hazard?: { zone: 0 | 1 | 2; gasGroup: string; tClass: string };
}

// plant/model/model.ts
interface PlantModelSlice {
  coordinateSystems: Record<string, CoordinateSystem>;
  elevationPlanes: Record<string, number>;
  radialGrids: Record<string, RadialGrid>;
  status: Record<string, ObjectStatus>;
  ownership: Record<string, Discipline>;
  namingRules: NamingRule[];
  selectLists: Record<string, string[]>;
}
interface ObjectStatus {
  state: 'working' | 'in_review' | 'rejected' | 'approved';
  reason: string;
  byRole: 'designer' | 'reviewer';
  step: number;
}

// plant/interference/model.ts
interface InterferenceSlice {
  aspects: Record<Aspect, 'required' | 'optional' | 'off'>;
  clearanceMm: Record<string, number>;
  records: Record<string, InterferenceRecord>;
  lastRunStep: number | null;
}
interface InterferenceRecord {
  id: string;
  pair: [string, string];
  aspects: [Aspect, Aspect];
  severity: 'severe' | 'clearance' | 'optional';
  state: 'new' | 'kept' | 'resolved';
  action: 'undefined' | 'edit' | 'none';
  reason?: string;
  firstStep: number;
  lastStep: number;
}

// plant/drawings/model.ts
interface DrawingsSlice {
  viewStyles: Record<string, ViewStyle>;
  labelRules: Record<string, LabelRule>;
  drawings: Record<string, DrawingRecord>;
}
```

Persistence: each slice has a `DocumentExtension` validator (rejects unknown kinds, dangling ids are kept and reported by
`check_integrity`, never dropped on load). Derived bodies (duct parts, tray fittings, support parts, foundations, fireproofing,
penetrations) are omitted from saved files and re-derived (L8).

## 4. Commands

Every command below is **unbuilt**; the matrix row that it closes lists it in `closes.commands`. Read-only commands are marked (ro).
Params are given as the zod shape (all lengths in document units, plant documents in mm).

### 4.1 HVAC (`hvac`)

| Command                                 | Params (main)                                                                                                                | Result / refusals                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `import_hvac_spec` / `create_hvac_spec` | `spec` (object or JSON) / `{ id, shapes, sizes, gauges, fittings, materials }`                                               | spec id; `HVA_SPEC_INVALID` with paths                                                   |
| `route_duct`                            | `systemId`, `specId`, `shape`, `size` or `"auto"`, `from { portId }                                                          | { point, direction }`, `legs[]`, `to?`, `flowM3s?`                                       | run id; fittings from spec; `HVA_NO_FITTING`, `HVA_PORT_MISMATCH`, `HVA_SIZE_NOT_IN_SPEC` |
| `insert_duct_component`                 | `runId`, `at { leg, distance }`, `type` (damper, fire_damper, smoke_damper, silencer, vav, filter, coil), `lossCoefficient?` | component id; splits the leg by the component length                                     |
| `add_air_terminal`                      | `runId` or `port`, `type` (grille, diffuser, louvre), `designFlowM3s`                                                        | terminal id                                                                              |
| `size_ducts`                            | `systemId`, `method` (`equal_friction`                                                                                       | `velocity`), `targetPaPerM?`, `maxVelocityMs?`                                           | per run: flow, exact size, spec size, gradient (`data.runs[]`); `HVA_LOOP`, `HVA_NO_FLOW` |
| `hvac_pressure_drop` (ro)               | `systemId`                                                                                                                   | `data.paths[{ terminal, straightPa, fittingPa, totalPa }]`, `data.criticalPath`          |
| `check_hvac` (ro)                       | `systemId?`                                                                                                                  | findings: `HVA_OPEN_END`, `HVA_VELOCITY_HIGH`, `HVA_SIZE_UNSIZED`, `HVA_SPEC_UNVERIFIED` |
| `hvac_takeoff` (ro)                     | `systemId?`                                                                                                                  | sheet area by gauge, length by size, fitting / component counts                          |

### 4.2 Raceway (`raceway`)

| Command                   | Params (main)                                                                                                      | Result / refusals                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `import_containment_spec` | `spec` (tray types, widths, side heights, bend radii, fittings; conduit trade sizes, inner diameters, bend radius) | spec id                                                                                                        |
| `route_containment`       | `specId`, `type`, `widthMm`, `segregation`, `from`, `legs[]` / `points[]`, `tier?`, `barriers?`                    | tray run id with bends / tees / crosses / reducers; `RWY_NO_FITTING`                                           |
| `route_containment`       | `specId`, `tradeSize`, `from`, `legs[]`, `pullPoints?`                                                             | conduit id; bends from spec                                                                                    |
| `import_cable_list`       | CSV (`tag, od, bendFactor, segregation, from, to`) or typed rows (one row = one cable)                             | cable ids; `RWY_CABLE_END_UNKNOWN`                                                                             |
| `route_cables`            | `cableIds?` or `all`                                                                                               | per cable: segments, length; `RWY_UNROUTABLE` (no path accepting its class)                                    |
| `cable_schedule` (ro)     | `allowanceMm?`                                                                                                     | rows: tag, from, to, routed length, schedule length (routed + 2 × allowance)                                   |
| `check_electrical` (ro)   | —                                                                                                                  | `RWY_TRAY_FILL`, `RWY_CONDUIT_FILL`, `RWY_BEND_RADIUS`, `RWY_CONDUIT_BENDS`, `RWY_SEGREGATION`, `RWY_UNROUTED` |
| `electrical_takeoff` (ro) | —                                                                                                                  | lengths by type and width, fittings, conduit by trade size, cable lengths                                      |

### 4.3 Supports (`supports`)

| Command                       | Params (main)                                                         | Result / refusals                                                                |
| ----------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------- |
| `import_support_catalog`      | `catalog` (component rows with `ratedLoadN`, dims by size, source)    | catalogue id; rows without a source are `unverified`                             |
| `define_support_assembly`     | `{ id, slots[{ role: pipe                                             | connector                                                                        | structure, componentType }], restraint, rule? }`                                     | template id |
| `place_supports`              | `runId`, `at`, `assemblyId` or `"byRule"`, `memberId?`                | support id, parts, rod / leg length; `HSP_NO_STEEL`, `HSP_NO_COMPONENT_FOR_SIZE` |
| `place_supports`              | `line`, `ruleSet`, `spacing?` (else `add_pipe_support` spacing logic) | ids; chosen assembly per point                                                   |
| `support_loads` (ro)          | `line?`, `source: "weight"                                            | "stress"`                                                                        | per support: load N (tributary weight or recorded stress result)                     |
| `check_supports` (ro)         | —                                                                     | `HSP_OVERLOADED` (utilisation > 1), `HSP_UNVERIFIED_RATING`                      |
| `support_bom` (ro)            | `line?`                                                               | components per support and totals                                                |
| `export_support_drawing` (ro) | `supportId` or `line`, `format svg                                    | dxf`                                                                             | one sheet per support: side + end views, component table, dimensions to CL and steel |

### 4.4 Equipment, structure, piping additions

| Command                                     | Params (main)                                                                                         | Notes                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------- |
| `add_air_cooler`                            | `tag`, `bays`, `tubeLengthMm`, `bundleWidthMm`, `fansPerBay`, `fanDiameterMm`, `elevationMm`, headers | nozzles on headers; plenum, fan rings, structure envelope        |
| `add_fired_heater`                          | `tag`, `type box                                                                                      | cylindrical`, firebox dims, `stackDiameterMm`, `stackHeightMm`   | burner and process coil nozzles                          |
| `add_compressor`                            | `tag`, `type centrifugal                                                                              | reciprocating`, casing dims, `driver { type, lengthMm }`, `skid` | suction / discharge nozzles, maintenance envelope        |
| `add_filter_vessel`, `add_skid`             | as `add_vessel` / box skid with child equipment                                                       |                                                                  |
| `add_equipment_from_shape`                  | `tag`, `shape` (STEP or mesh entity id), `ports[{ mark, discipline, position, direction, size }]`     | body read-only; ports join routing                               |
| `add_equipment_port`                        | `equipment`, `mark`, `discipline`, `location`, size                                                   | HVAC / cableway / conduit / foundation port                      |
| `add_equipment_foundation`                  | `equipment`, `type block                                                                              | pedestal                                                         | octagon`, `edgeMm`, `heightMm`, `boltInsetMm`, `groutMm` | anchor bolts from base; `EQF_MASS_RATIO` warning (rotating) |
| `add_fireproofing` / `fireproofing_takeoff` | `memberIds` or rule `{ profileFamily?, memberType? }`, `type box                                      | contour`, `thicknessMm`, `zoneTopMm`, `condition add             | retain`                                                  | area, volume, mass; joins self-weight                       |
| `request_provision` / `find_penetrations`   | `crossing { runId                                                                                     | ductId                                                           | trayId }`, `host`, `type opening                         | sleeve`, `clearanceMm`, `fireSeal?`                         | size = OD + 2 × insulation + 2 × clearance; `SVC_UNOPENED_CROSSING` finding |
| `add_assembly_connections`                  | `memberIds`, `rule`                                                                                   | shear clip / fin plate / gusset / splice, cutbacks               |
| `export_analysis_model` (ro)                | `format "llull-sam-1"`                                                                                | §7.2                                                             |
| `add_pipe_tap`                              | `on { runPart                                                                                         | nozzle                                                           | equipment shell }`, `dn`, `purpose drain                 | vent                                                        | instrument`, `endType`                                                      | a tie-in that `route_pipe` can start from |
| `route_pipe` param `turn: "mitre"`          | `mitreJoints` (1..20 cuts), `radiusMm` (else the spec `bendRadiusD`), built S3P-M11                   | segments, welds; `RTE_NONSTANDARD_FITTING` reviewer flag         |

### 4.5 Spaces, coordinates, model management

| Command                                            | Params (main)                                                         | Result / refusals                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------- |
| `define_space`                                     | `name`, `kind`, `box { min, max }` or `prism`, `parentId?`, `hazard?` | space id; `SPC_EMPTY_VOLUME`                                                                       |
| `attach_space`                                     | `spaceId` or new space, `objectId`, `offset`                          | follows the object                                                                                 |
| `space_contents` (ro)                              | `spaceId`, `rule centroid                                             | overlap                                                                                            | inside`, `kinds?`                                              | object ids per kind                                             |
| `check_spaces` (ro) / `check_hazardous_areas` (ro) | —                                                                     | `SPC_KEEP_OUT_VIOLATED`, `SPC_ESCAPE_OBSTRUCTED`, `SPC_HAZARD_RATING`                              |
| `define_coordinate_system`                         | `name`, `origin`, `rotationDegCcw`, `axisNames`                       | id                                                                                                 |
| `coordinates_in_frame` (ro)                        | `system`, `points` or `objectIds`                                     | local coordinates                                                                                  |
| `add_elevation_plane` / `add_radial_grid`          | `name`, `elevationMm` / `centre`, `anglesDeg[]`, `radiiMm[]`          |                                                                                                    |
| `todo_list` (ro)                                   | `disciplines?`, `states?`                                             | rows `{ state, severity, code, objectIds, message, fixCommand }`, counts by provider               |
| `check_integrity` (ro) / `repair_integrity`        | — / `actions?` (dry run default)                                      | `INT_DANGLING_PORT`, `INT_DANGLING_HOST`, `INT_ORPHAN_TAG`, `INT_DUPLICATE_TAG`, `INT_REPLAY_DIFF` |
| `object_relationships` (ro)                        | `objectId`, `depth`                                                   | `parents[]`, `children[]` with relation names                                                      |
| `set_object_status`                                | `objectIds`, `state`, `reason`, `role`                                | `S3P_STATUS_ROLE` (approve without reviewer), `S3P_STATUS_TRANSITION`                              |
| `set_discipline_owner`                             | `objectIds`, `discipline`                                             | used by the guard of TR-S3P-13 when an active discipline is set                                    |
| `copy_objects_with_relationships`                  | `objectIds`, `offset`, `rotationDeg?`, `tagMap?` or naming rule       | new ids; `data.openConnections[]`                                                                  |
| `mirror_objects`                                   | `objectIds`, `plane { point, normal }`, `specMap?`, `tagMap?`         | new ids; `data.notMirrored[]`                                                                      |
| `define_tag_grammar` / `import_select_list`        | `{ class, template }` / `{ id, values }`                              |                                                                                                    |
| `define_work_package` / `work_package_report` (ro) | `{ id, kind cwa                                                       | cwp                                                                                                | iwp, parentId?, members { spaceIds?, systems?, objectIds? } }` | quantities per package; `CWP_UNASSIGNED`, `CWP_DOUBLE_ASSIGNED` |

### 4.6 Interference and drawings

| Command                    | Params (main)                                                                                                       | Result / refusals                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------- | --------------------- |
| `set_interference_aspects` | `aspects { physical, insulation, maintenance, operational }`, `clearanceMm { "<kindA>/<kindB>": n }`, `localCheck?` |                                                                |
| `run_interference_check`   | `scope?` (object ids, space id)                                                                                     | `data.counts { new, kept, resolved }`, records                 |
| `set_interference_status`  | `recordId`, `action undefined                                                                                       | edit                                                           | none`, `reason` | `ICK_REASON_REQUIRED` |
| `define_view_style`        | `{ id, rules[{ filter { kinds, properties? }, graphic, label?, dimension? }] }`                                     |                                                                |
| `define_label_rule`        | `{ id, template }` (placeholders over plant properties)                                                             | `DRW_LABEL_UNKNOWN_FIELD`                                      |
| `create_volume_drawings`   | `volume` (space id or ids), `viewStyle`, `views[]`, `border?`                                                       | drawing ids                                                    |
| `create_drawings_by_query` | `query { class, filter }`, `viewStyle`                                                                              | one drawing per returned object                                |
| `refresh_drawings` (ro)    | —                                                                                                                   | `data.outOfDate[]`                                             |
| `update_drawings`          | `drawingIds?`                                                                                                       | regenerated ids, revision clouds; unchanged drawings untouched |
| `add_key_plan`             | `drawingId`, `volumes[]`                                                                                            |                                                                |

## 5. Algorithms

### 5.1 Duct sizing and pressure drop (TR-S3P-03, VC-S3P-01..05)

- Equivalent diameter of a rectangle (Huebscher): De = 1.30 (a b)^0.625 / (a + b)^0.25; flat oval (Heyt–Diaz):
  A = π b² / 4 + b (a − b), P = π b + 2 (a − b), De = 1.55 A^0.625 / P^0.25 [H1–H3]. Friction uses the hydraulic diameter
  Dh = 4 A / P with the real velocity Q / A.
- Velocity pressure pv = ρ V² / 2; friction factor Altshul–Tsal f' = 0.11 (ε / Dh + 68 / Re)^0.25, f = f' if f' ≥ 0.018 else
  0.85 f' + 0.0028 [H1]; gradient Δp / L = f / Dh × pv; fitting loss C × pv with C from the spec row (never defaulted).
- Equal friction: per run, the round diameter whose gradient equals the target (bisection, monotone in D), rounded **up** to the
  spec size list; rectangular: the smallest spec rectangle of the run's aspect ratio whose De ≥ the round size.
- Powers through `pow` (`@lib/pow`, C1). Values in `data` rounded to 4 decimals only in the summary.

### 5.2 Raceway (TR-S3P-04, VC-S3P-06..09)

- Tray fill = Σ π d² / 4 / (width × loading depth) against `settings.trayFillLimit` (project value; no code default claimed).
- Conduit fill = Σ d² / D² against 0.53 / 0.31 / 0.40 for 1 / 2 / > 2 cables [E1]; bends between pull points ≤ 360° [E3].
- Bend radius: cable minimum = bendFactor × OD; a tray or conduit bend smaller than the largest cable minimum is `RWY_BEND_RADIUS`.
- Segregation: a matrix `allowed[classA][classB]` (default: only equal classes share a tray or a barrier partition).
- Routing: Dijkstra over segments accepting the cable class, edge cost = length; drops from equipment ports to the nearest segment
  endpoint are explicit `drop` legs in the cable list or generated vertically when `autoDrop` is set.

### 5.3 Support assemblies (TR-S3P-05, VC-S3P-10..14)

- Tributary load = (pipe steel + contents + insulation) per m × tributary length × g; steel mass per m = π (OD − t) t ρ.
- Rod length = steel bottom − attachment height − (CL + OD / 2 + clamp height) (hanger); leg length for a dummy leg = CL − OD / 2 −
  top of steel; trunnion moment = F × lever.
- Rule selection: ordered predicates on DN, insulation thickness, design temperature, restraint and distance to steel; the first
  template whose components exist at the size wins; no match is `HSP_NO_RULE_MATCH`.

### 5.4 Interference reconciliation (TR-S3P-14, VC-S3P-28..30)

`key = min(idA, idB) + "|" + max(idA, idB) + "|" + aspectA + "/" + aspectB`. For each run: hits present before and now → `kept`
(action and reason preserved); present now only → `new`; present before only → `resolved` (kept in the slice with its last
step, shown filtered out). Severity: required × required → severe; required × clearance distance violated → clearance;
any optional → optional; one record per pair at the highest severity.

### 5.5 Drawing determinism (TR-S3P-15, VC-S3P-31..33)

`contentHash` = sha256 of the canonical JSON of the objects inside the volume as the view style reads them (ids, kinds, geometry
keys, labelled properties). `refresh` compares hashes only. `update` regenerates through the same SVG writer as
`export_piping_ga` (byte-deterministic) and adds a revision cloud (offset polygon of the changed objects' projected bounds).

### 5.6 Mirror (TR-S3P-16, VC-S3P-21)

p' = p − 2 ((p − q) · n) n, d' = d − 2 (d · n) n for plane (q, n). Mirror behaviour per kind: equipment body mirror (symmetric
templates) or rotate (pumps: `notMirrored` when the driver side would swap and the template is handed), eccentric reducer flat
direction reflected, valve operator direction reflected, nozzles reflected, tag map applied, spec map applied before re-derivation.

## 6. Rule and finding codes

| Code                                                                                                   | Severity     | Raised by                                             | Meaning                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------ | ------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HVA_OPEN_END`                                                                                         | error        | `check_hvac`                                          | duct port connected to nothing                                                                                                                                    |
| `HVA_VELOCITY_HIGH`                                                                                    | warning      | `check_hvac`                                          | velocity above the spec or run maximum                                                                                                                            |
| `HVA_SPEC_UNVERIFIED`                                                                                  | warning      | all HVAC                                              | spec draft or loss coefficient without source                                                                                                                     |
| `RWY_TRAY_FILL`                                                                                        | error        | `check_electrical`                                    | tray fill above the project limit                                                                                                                                 |
| `RWY_CONDUIT_FILL`                                                                                     | error        | `check_electrical`                                    | conduit fill above NEC Table 1 limit                                                                                                                              |
| `RWY_BEND_RADIUS`                                                                                      | error        | `check_electrical`                                    | raceway bend tighter than a cable minimum                                                                                                                         |
| `RWY_CONDUIT_BENDS`                                                                                    | error        | `check_electrical`                                    | > 360° of bends between pull points                                                                                                                               |
| `RWY_SEGREGATION`                                                                                      | error        | `check_electrical`                                    | two classes share a tray / partition the matrix forbids                                                                                                           |
| `RWY_UNROUTED`                                                                                         | warning      | `check_electrical`                                    | cable without a route                                                                                                                                             |
| `HSP_OVERLOADED`                                                                                       | error        | `check_supports`                                      | utilisation > 1                                                                                                                                                   |
| `HSP_UNVERIFIED_RATING`                                                                                | warning      | `check_supports`                                      | rated load without source                                                                                                                                         |
| `EQF_MASS_RATIO`                                                                                       | warning      | `add_equipment_foundation`, `check_equipment`         | block mass < ratio × machine mass (rotating)                                                                                                                      |
| `SVC_UNOPENED_CROSSING`                                                                                | error        | `find_penetrations`, `check_penetrations`, To Do List | a run / duct / tray crosses a slab, wall, grating or member without an opening, sleeve or provision (the generic systems-pack code; supersedes the `STR_` sketch) |
| `SPC_KEEP_OUT_VIOLATED`                                                                                | error        | `check_spaces`                                        | object inside a keep-out space                                                                                                                                    |
| `SPC_ESCAPE_OBSTRUCTED`                                                                                | error        | `check_spaces`                                        | escape space intersected                                                                                                                                          |
| `SPC_HAZARD_RATING`                                                                                    | warning      | `check_hazardous_areas`                               | equipment in a zone without a suitable rating                                                                                                                     |
| `INT_DANGLING_PORT` / `INT_DANGLING_HOST` / `INT_ORPHAN_TAG` / `INT_DUPLICATE_TAG` / `INT_REPLAY_DIFF` | error        | `check_integrity`                                     | §4.5                                                                                                                                                              |
| `ICK_SEVERE` / `ICK_CLEARANCE` / `ICK_OPTIONAL`                                                        | per severity | `run_interference_check`                              | record severities                                                                                                                                                 |
| `CWP_UNASSIGNED` / `CWP_DOUBLE_ASSIGNED`                                                               | warning      | `work_package_report`                                 | object in no / two IWPs                                                                                                                                           |

## 7. Interop and persistence

### 7.1 IFC

HVAC: `IfcDuctSegment` (RIGIDSEGMENT), `IfcDuctFitting` (BEND, TRANSITION, JUNCTION, ENTRY, EXIT), `IfcDamper`,
`IfcAirTerminal`, ports `IfcDistributionPort` (FlowDirection SOURCE / SINK). Raceway: `IfcCableCarrierSegment`
(CABLETRAYSEGMENT, CONDUITSEGMENT), `IfcCableCarrierFitting` (BEND, TEE, CROSS, REDUCER), `IfcCableSegment`. Supports:
`IfcElementAssembly` (PredefinedType USERDEFINED "PIPE_SUPPORT") of `IfcDiscreteAccessory` parts. Fireproofing:
`IfcCovering` (WRAPPING). Penetrations: `IfcOpeningElement` + `IfcRelVoidsElement`; sleeves `IfcPipeSegment`
(USERDEFINED "SLEEVE"). Spaces: `IfcSpatialZone` (IFC4) with `IfcRelReferencedInSpatialStructure`.

### 7.2 Analysis model (`llull-sam-1`)

A line-oriented text (`export_analysis_model`, ro; S3P-M11, FR-S3P-19, TR-S3P-18): one record per line, single spaces, `#` starts a comment, first line `# llull-sam-1`. Ids are the llull ids
(stable across exports); any translator to STAAD / SAP2000 is outside llull (CIS/2 analytical is gap 11).

| Record                                         | Fields                                                                                      | Meaning                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNITS mm N`                                   |                                                                                             | lengths in mm, forces in N, always                                                                                                                                                                                                                                                                                                                                  |
| `NODE id x y z`                                | id, world mm                                                                                | one per DISTINCT member end point (0.01 mm); id = `N<x>_<y>_<z>` (the coordinates in mm at 0.01 mm: stable under every edit that does not move the point)                                                                                                                                                                                                           |
| `MEMBER id n1 n2 section material releases`    | element id, the two node ids, catalogue section name, material, releases                    | every steel member (`add_steel_member`, pipe racks, platforms), split where another member ends on it (`splitAtJoints`, default): the pieces are `<id>/1`, `<id>/2` ... along the axis, cut at the node of the member that ends there; blanks and `#` in section / material become `_`; unknown material `unspecified`                                              |
| `releases`                                     | two letters, start then end                                                                 | `F` moment-continuous, `P` released about both bending axes: columns `FF`, a beam end `P` unless `startJoint` / `endJoint` is `rigid`, braces `PP`; the cut of a split member is `F`                                                                                                                                                                                |
| `SUPPORT node dofs`                            | node id, comma list                                                                         | the base of each column that no other column stands on: `UX,UY,UZ` (pinned) or `UX,UY,UZ,RX,RY,RZ` (base fixity fixed: the member's own, else its base plate's)                                                                                                                                                                                                     |
| `LOADCASE id name`                             | `G` permanent, `Q` imposed, `W` wind (only with the `wind` input)                           | omitted with `includeLoads: false`                                                                                                                                                                                                                                                                                                                                  |
| `LOAD case member id UDL dir w [from to]`      | case, member id, `GX` / `GY` / `GZ`, N/mm, optional span in mm from the member's first node | negative `GZ` = downward. The loads `check_steel_members` derives for every floor beam (self weight with the fireproofing mass (M9), floor slabs, equipment, pipes, cable trays, steel-stair landings: equal neighbouring pieces joined), the self weight of every other member, and for `W` pressure x width on every column (a project input, no code derivation) |
| `LOAD case member id POINT dir P at`           | N, mm from the first node                                                                   | the equipment / stair point loads on a beam                                                                                                                                                                                                                                                                                                                         |
| `COMBINATION id f case ...`                    | factors                                                                                     | EN 1990 6.10: `ULS1` 1.35 G + 1.5 Q, `ULS2` 1.35 G + 1.5 W + 1.05 Q (with wind), `SLS1` G + Q                                                                                                                                                                                                                                                                       |
| `# UNCONNECTED id start\|end lies on host ...` |                                                                                             | only with `splitAtJoints: false`: a member end on another member between its nodes (`data.unconnected`)                                                                                                                                                                                                                                                             |

Loads inputs are those (and the named defaults) of `check_steel_members`: `floorDeadLoad` 0.5 kN/m2, `imposedLoad` 5 kN/m2, `pipeContentDensity` 1000 kg/m3, `cableTrayWeight` 75 kg/m. CIS/2 analytical belongs to the Smart 3D interop pack (gap 11, `export_cis2`) and is not written here; row S3P-STR-14 is closed by the documented text model (FR-S3P-19). Not exported: member releases other than moment, second-order or seismic cases. The command is behind the export gate (MAT_EXPORT_CONTROLLED).

## 8. Error codes (command refusals)

`HVA_SPEC_INVALID`, `HVA_NO_FITTING`, `HVA_PORT_MISMATCH`, `HVA_SIZE_NOT_IN_SPEC`, `HVA_LOOP`, `HVA_NO_FLOW`, `RWY_NO_FITTING`,
`RWY_CABLE_END_UNKNOWN`, `RWY_UNROUTABLE`, `HSP_NO_STEEL`, `HSP_NO_COMPONENT_FOR_SIZE`, `HSP_NO_RULE_MATCH`, `SPC_EMPTY_VOLUME`,
`S3P_OBJECT_LOCKED` (guard: object not Working), `S3P_STATUS_ROLE`, `S3P_STATUS_TRANSITION`, `ICK_REASON_REQUIRED`,
`DRW_LABEL_UNKNOWN_FIELD`. Every refusal returns the unchanged document and `affected: []` (L3).

## 9. Performance and robustness budgets (PERF1)

| Path                                         | Budget (ref machine)                  |
| -------------------------------------------- | ------------------------------------- |
| `todo_list` on 10⁵ plant objects             | ≤ 3 s                                 |
| `run_interference_check` on 10⁵ objects      | ≤ 10 s (BVH broad phase, `llull-bvh`) |
| local check after one command                | ≤ 50 ms for ≤ 100 affected objects    |
| `refresh_drawings` on 200 drawings           | ≤ 2 s (hash only)                     |
| `route_cables` 2 000 cables × 5 000 segments | ≤ 5 s                                 |

## 10. Test strategy, milestones and effort

### 10.1 Tests (mapped to VCs)

| Test file (to build unless marked built)                                                                                          | VCs                               |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `tests/unit/plant/parity/smart3dParity.test.ts` (**built**)                                                                       | VC-S3P-40, closed forms of 01..23 |
| `tests/unit/plant/parity/parityClaims.test.ts` (**built**)                                                                        | VC-S3P-44                         |
| `tests/unit/plant/hvac/*.test.ts`                                                                                                 | VC-S3P-01..05                     |
| `tests/unit/plant/raceway/*.test.ts`                                                                                              | VC-S3P-06..09                     |
| `tests/unit/plant/supports/*.test.ts`                                                                                             | VC-S3P-10..14                     |
| `tests/unit/plant/equipment/foundation.test.ts`, `templatesS3p.test.ts`                                                           | VC-S3P-15, 16                     |
| `tests/unit/plant/structures/fireproofing.test.ts`, `penetrations.test.ts`, `connections.test.ts`                                 | VC-S3P-17..19, 39                 |
| `tests/unit/plant/spaces/*.test.ts`                                                                                               | VC-S3P-20                         |
| `tests/unit/plant/model/*.test.ts`                                                                                                | VC-S3P-21, 22, 24..27, 34, 38     |
| `tests/unit/plant/piping/mitre.test.ts`, `taps.test.ts`                                                                           | VC-S3P-23, 35                     |
| `tests/unit/plant/interference/*.test.ts`                                                                                         | VC-S3P-28..30                     |
| `tests/unit/plant/drawings/*.test.ts`                                                                                             | VC-S3P-31..33                     |
| `tests/unit/plant/structures/analysisModel.test.ts`, `tests/unit/plant/construction/*.test.ts`, `tests/unit/civil/trench.test.ts` | VC-S3P-36, 37, 41                 |
| `tests/unit/contract/plantKindSurfaces.test.ts`, perf corpus                                                                      | VC-S3P-42, 43                     |
| `tests/unit/plant/parity/scenarioPlans.test.ts` (runs plans as they get built)                                                    | all plan VCs                      |

### 10.2 Delivery plan

Ordered by parity gain per effort (MUST first); each milestone re-grades its matrix rows (the contract test forces it).

| Milestone | Content                                                                      | FRs                | Effort |
| --------- | ---------------------------------------------------------------------------- | ------------------ | ------ |
| S3P-M1    | Findings F-01 / F-02 fixed; To Do List; integrity check; object status guard | 27, 28, 30, 45     | 2 wk   |
| S3P-M2    | Interference records, aspects, local check                                   | 32–34              | 2 wk   |
| S3P-M3    | Linear-route kernel + raceway (trays, conduit, cables, checks)               | 06–09, TR-01/02/04 | 4 wk   |
| S3P-M4    | HVAC (spec, route, components, sizing, pressure drop, IFC)                   | 01–05, TR-03       | 4 wk   |
| S3P-M5    | Support assemblies, rules, loads, capacity, BOM, drawings                    | 10–13              | 4 wk   |
| S3P-M6    | Spaces + coordinate systems + elevation planes / radial grids                | 22–26              | 2.5 wk |
| S3P-M7    | Volume drawings, view styles, label rules, refresh / update                  | 35–39              | 5 wk   |
| S3P-M8    | Equipment foundations, ports, templates, imported shapes                     | 14–16              | 4 wk   |
| S3P-M9    | Fireproofing, penetrations, steel connections                                | 17, 18, 48         | 3.5 wk |
| S3P-M10   | Copy / mirror, naming rules, select lists, relationships                     | 29, 40, 41, 43, 44 | 3 wk   |
| S3P-M11   | Mitre, taps / laterals, analysis export, work packages, trenches, ownership  | 19–21, 31, 42, 49  | 4 wk   |

Total ≈ 38 weeks of one lane; M1–M3 can run as three parallel lanes (W5: disjoint folders).

### 10.3 Stack (C7)

TypeScript for commands, schemas and the pure engineering functions (small, exact closed forms, must run in the registry).
Rust (`solver/llull-bvh`, existing) for the interference broad phase at 10⁵–10⁶ objects (budget §9) and, if the budget is
missed, cable routing over large raceway graphs (`llull-compute route` already hosts graph search; RS1 pattern: native result
checked and committed by a TS command).

## 11. Open questions

| Id  | Question                                                                                                 | Default                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Q1  | Object status: plant-data plugin (as here) or a generalisation of the PLM release lock for every entity? | plant plugin, same guard mechanism                                                               |
| Q2  | Local interference check after each command needs an `afterExecute` observer in the plugin host (core).  | ask the owner before S3P-M2; fallback: explicit `run_interference_check scope=affected` in plans |
| Q3  | Default segregation matrix (IEC 61537 / company standards differ).                                       | only equal classes share; project data                                                           |
| Q4  | Should `add_cable_tray` (building) be converted into raceway trays (`convert_cable_tray`) or kept?       | convert, as `convert_pipe_run` did                                                               |

## 12. References

[FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) · [GAP_ANALYSIS.md](GAP_ANALYSIS.md) · [validation/sources.md](validation/sources.md) ·
[../02-spec-driven-routing/TECHNICAL_SPEC.md](../02-spec-driven-routing/TECHNICAL_SPEC.md) (routing kernel) ·
[../09-plant-visualization-review/TECHNICAL_SPEC.md](../09-plant-visualization-review/TECHNICAL_SPEC.md) (BVH, review) ·
[../11-smart3d-interop/TECHNICAL_SPEC.md](../11-smart3d-interop/TECHNICAL_SPEC.md) (file routes).

## 13. As built (S3P-M1..M3, 2026-12-01; S3P-M4..M9, 2026-12-02; M11 and M12, 2026-12-03)

Parity score 54 % → 63 % after M1..M3 → 75 % after M4..M6 (PARITY_MATRIX.md; the FUNCTIONAL_SPEC KPI asked ≥ 74 % after the MUST items). Every command lives in a plugin of `packages/domain-aec/src/systems/` (slice `doc.systems`, one optional sub-record per
area, SYS-2); **no core change**: SYS1 O1 was not needed for these milestones (the lock guard uses `CadPlugin.guards`, the To Do providers are a registry inside
domain-aec, the local check is the interference plugin's `DocumentExtension.reconcile`). Moving them to core extension points stays the SVC-M0 decision.

| Milestone | Plugin (toolset), folder | Commands | Validation |
| --------- | ------------------------ | -------- | ---------- |
| S3P-M1 | `coordination` (`coordination`), `systems/coordination/` | `set_object_status`, `todo_list`, `check_integrity`, `repair_integrity`; lock guard `S3P_OBJECT_LOCKED` | SC-S3P-07 (`scS3p07StatusTodo.test.ts`), VC-S3P-24..26 (`tests/unit/systems/coordination/`) |
| S3P-M1 | plant data reports | F-01 (line list lists every pipeline), F-02 (nozzle schedule names the line routed from a nozzle) | SC-S3P-11 rows are claims now; S3P-DRW-10 full |
| S3P-M2 | `interference` (`review`), `systems/interference/` | `set_interference_aspects`, `run_interference_check`, `set_interference_status`; local check (opt-in `localCheck`) | SC-S3P-08 (`scS3p08Interference.test.ts`), VC-S3P-28..30 (`tests/unit/systems/interference/`) |
| S3P-M3 | `electrical` (`electrical`), `systems/electrical/` + kernel `systems/shared/linearRoute.ts` | see [systems 02 ELC §10](../../systems/02-electrical/TECHNICAL_SPEC.md) | SC-S3P-02 (`scS3p02Raceway.test.ts`), VC-S3P-06..09 (`tests/unit/systems/electrical/`) |
| S3P-M4 | `hvac` (`hvac`), `systems/hvac/` + `servicePorts` (`plant_equipment`), `systems/ports/` + `systems/shared/friction.ts` | see [systems 01 HVC §11](../../systems/01-hvac/TECHNICAL_SPEC.md); `add_equipment_port` | SC-S3P-01 (`scS3p01Hvac.test.ts`), VC-S3P-01..05 (`tests/unit/systems/hvac/`) |
| S3P-M5 | `supports` (`supports`), `systems/supports/` | `import_support_catalog`, `define_support_assembly`, `place_supports`, `support_loads`, `check_supports`, `support_bom`, `export_support_drawing` | SC-S3P-03 (`scS3p03Supports.test.ts`), VC-S3P-10..14 (`tests/unit/systems/supports/`) |
| S3P-M6 | `spaces` (`spaces`), `systems/spaces/`; `coordinates` (`coordinates`), `systems/coordinates/` | `define_space`, `attach_space`, `delete_space`, `space_contents`, `check_spaces`, `set_ex_rating`, `check_hazardous_areas`; `define_coordinate_system`, `define_ship_frames`, `define_alignment_frame`, `define_map_conversion`, `set_active_coordinate_system`, `coordinates_in_frame`, `list_coordinate_systems`, `add_elevation_plane`, `add_radial_grid`, `grid_point` | SC-S3P-06 (`scS3p06Spaces.test.ts`), VC-S3P-20, 22 (`tests/unit/systems/spaces/`, `tests/unit/systems/coordinates/`) |
| S3P-M7 | `drawings` (`drawings`), `systems/drawings/` | `define_view_style`, `define_label_rule`, `list_view_styles`, `create_volume_drawings`, `create_drawings_by_query`, `refresh_drawings`, `update_drawings`, `add_key_plan`, `set_drawing_template`, `export_volume_drawing`, `delete_drawings` | SC-S3P-09 (`scS3p09Drawings.test.ts`), VC-S3P-31..33 (`tests/unit/systems/drawings/`) |
| S3P-M8 | `equipmentFoundations` + `equipmentPlacement` (`plant_equipment`), `systems/foundations/`, `systems/placement/`; templates in `plant/equipment/templates/` (plugin `plant-equipment`); service ports `systems/ports/` | `add_air_cooler`, `add_fired_heater`, `add_compressor`, `add_filter_vessel`, `add_skid`, `add_equipment_from_shape`, `add_designed_equipment`, `add_equipment_foundation`, `check_anchor_bolts`, `place_equipment_relative`, `release_placement_constraint`; `equipment_ports` lists service ports; `route_containment` `from.port` / `to.port` on cableway / conduit ports; `check_foundations` and `check_equipment` read the foundations | SC-S3P-04 (`scS3p04Equipment.test.ts`), VC-S3P-15, 16 (`tests/unit/plant/equipment/foundation.test.ts`, `templatesS3p.test.ts`), `tests/unit/systems/electrical/containmentPorts.test.ts` |
| S3P-M9 | `fireproofing` (`plant_structures`), `plant/structures/fireproofing/`; `penetrations` (`coordination`), `systems/penetrations/`; `steelConnections` (`building`), `industrial/connections/assembly/` | `add_fireproofing`, `fireproofing_takeoff`, `remove_fireproofing`; `find_penetrations`, `request_provision`, `set_provision_status`, `create_openings_from_provisions`, `assign_firestop`, `check_penetrations`; `connect_members`, `add_assembly_connections`, `split_member`, `steel_connection_takeoff` | SC-S3P-05 (`scS3p05Structures.test.ts`), VC-S3P-17..19, 39 (`tests/unit/plant/structures/fireproofing.test.ts`, `connections.test.ts`, `tests/unit/systems/penetrations/`) |
| S3P-M10 | `naming` (`coordination`), `systems/naming/`; `relationships` (`coordination`), `systems/relationships/`; `copy` (`coordination`), `systems/copy/`; select lists in `plant/data/` | `define_tag_grammar`, `parse_tag`, `retag_objects`; `object_relationships`; `copy_objects_with_relationships`, `mirror_objects`, `release_copy_links`, `export_plant_set`, `import_plant_set`; `import_select_list`, `import_piping_catalog` mode bulkload | SC-S3P-10 (`scS3p10MirrorCopy.test.ts`), VC-S3P-21, 34 (`tests/unit/systems/copy/`, `naming/`, `relationships/`, `tests/unit/plant/data/selectLists.test.ts`) |
| S3P-M11 | `coordination` (`coordination`) ownership guard, `systems/coordination/`; `construction` (`coordination`), `systems/construction/`; `civil` trenches, `civil/trench/`; `plantStructures` analysis export, `plant/structures/analysis/`; `piping` (`piping`) mitre / taps / branch table | `set_discipline_owner`, `set_active_discipline` (guard `S3P_DISCIPLINE_OWNED`); `define_work_package`, `assign_work_package`, `delete_work_package`, `set_work_package_schedule`, `generate_work_packages`, `work_package_report`; `size_reinforcing_pad`; `add_trench`, `update_trench`, `trench_quantities`; `export_analysis_model`; `add_pipe_tap`, `update_pipe_tap`, `delete_pipe_tap`; `route_pipe` `turn: "mitre"`; branch-table cells `LAT`, `HC`, `SIP` | VC-S3P-23 (`tests/unit/plant/piping/mitre.test.ts`), VC-S3P-35 (`taps.test.ts`, `branchTable.test.ts`), VC-S3P-36 (`tests/unit/plant/structures/analysisModel.test.ts`), VC-S3P-37 (`tests/unit/systems/construction/`), VC-S3P-41 (`tests/unit/civil/trench.test.ts`), FR-S3P-31 (`tests/unit/systems/coordination/ownership.test.ts`) |
| S3P-M12 | no new plugin: the plugins of the kinds (`hvac`, `electrical`, `supports`, `penetrations`, `civil`, `piping`, `fireproofing`, `construction`, `spaces`, `interference`) register their surfaces; `drawings` `construction` | `workspace_hierarchy`; `set_drawing_template` param `workPackageId` | VC-S3P-42 (`tests/unit/contract/plantKindSurfaces.test.ts`, `tests/unit/plant/parity/scS3p12Unit.test.ts`), S3P-REF-06 (`tests/unit/systems/interference/aspectEnvelopes.test.ts`), S3P-DRW-11 (`tests/unit/systems/drawings/workPackageTemplate.test.ts`), S3P-CPY-07 (`tests/unit/systems/construction/workspaceHierarchy.test.ts`, `tests/component/WorkspacePanel.test.tsx`) |

Decisions and deviations:

- **Codes.** M1 / M2 keep the S3P codes of their plans (`S3P_STATUS_ROLE`, `S3P_STATUS_TRANSITION`, `S3P_STATUS_REASON`, `S3P_OBJECT_UNKNOWN`, `S3P_OBJECT_AMBIGUOUS`,
  `S3P_OBJECT_LOCKED`, `INT_*`, `ICK_*`); M3 uses the generic `ELC_*` codes of pack 02, which supersede the `RWY_*` sketch of §6 (plan SC-S3P-02 updated). The ISO 19650
  states / suitability codes of FR-SVC-23 are a later generalisation (SVC-M2).
- **Object status** (§3 `ObjectStatus`): transitions working → in_review | approved; in_review → working | rejected | approved; rejected → working | in_review;
  approved → working; setting or leaving `approved` is reviewer-only. Objects: plant tag / plant object id, entity id, building element, routed line, tie-in, inline
  component, P&ID item; a batch is all-or-nothing. The record's `step` is the history step key (stable under replay). The guard refuses a command that changes or removes
  the records of a non-working object (reference check, value check only when a reference changed); exempt: `set_object_status`, whole-document replacements, replay.
- **To Do List** (TR-S3P-10): providers wrap `check_piping`, `check_equipment`, `check_plant_data`, `check_pid` / `check_pid_3d` (only with a P&ID), `check_access`
  (only with access elements), `check_electrical` (only with electrical data), the integrity check and the interference records (open, not accepted: `ICK_SEVERE` /
  `ICK_CLEARANCE` / `ICK_OPTIONAL`). Not wrapped: library-data checks (`check_pipe_spec`, `check_piping_catalog`), table-only checks (supports, markers, drainage,
  steel design), checks that need inputs the list cannot choose (grating, reachability, stress, nozzle loads, IFC requirements, S3D export), `check_isometric`.
- **Integrity** (TR-S3P-11): `INT_DANGLING_PORT`, `INT_DANGLING_HOST`, `INT_ORPHAN_TAG` (plant object whose model object is gone), `INT_DUPLICATE_TAG`, `INT_REPLAY_DIFF`
  (`replay: true`); repair actions `clear_run_end_ref`, `relink_plant_object`, `remove_plant_object`, `clear_line_link`, `clear_support_member`,
  `remove_building_element`, `remove_status` (dry run by default). Spaces, drawings and work packages join when they exist.
- **Interference** (TR-S3P-14, §5.4): record id = key `<lowId>|<highId>|<aspectA>/<aspectB>`; aspects map the clash bodies (hard = physical, insulation envelope =
  insulation, equipment / bundle-pull / operator zones = maintenance; no operational bodies yet); clearance = separating-axis lower bound of the gap between two
  oriented boxes of the class pair; found again after resolved → new. Plan SC-S3P-08 geometry corrected so the scene realises its description (pump clearance 500,
  near member at y = 450, tray inside the zone). Local check: changed building elements and plant pipe runs (reference diff) against their neighbours; it
  writes `new` records and appends a summary note (`local interference check: N new (…)`) — a reconcile hook cannot set `data`, so TR-S3P-14's
  `data.interference` is read as `todo_list { disciplines: ['interference'] }`; electrical bodies, access parts outside building elements, penetrations and
  instance arrays are left to the full run, and the local check never resolves a record.
- **Piping construction (M11)**: _mitre_ (FR-S3P-20): `route_pipe` `turn "mitre"`, `mitreJoints` (1..20), `radiusMm` (else the spec `bendRadiusD` x OD; none is refused `RTE_MITRE_INVALID`) makes EVERY turn of the run
  a mitred bend, stored as `run.mitre = { joints, radiusMm? }` (load-validated with the command bounds, `piping/mitreBounds.ts`). Closed form: half cut h = turn / (2 cuts), tangent R tan(turn / 2), end segments R tan h,
  interior 2 R tan h, developed 2 R tan h x cuts (VC-S3P-23: 3 cuts, 90 degrees, R 300 -> 80.385 / 160.770 / 160.770 / 80.385, 482.309); a cut over 45 degrees, a radius below one OD or non butt-weld pipe is refused.
  The part is one `elbow` part `pipeMitre` (row = the spec pipe row, dims `mitreJoints`, `mitreWelds`, `segmentEnd`, `segmentInterior`, `developedLength`), counted in `piping_takeoff` (`counts.pipeMitre`, `counts.mitreWelds`, part rows
  with `segmentLengthsMm`), flagged `RTE_NONSTANDARD_FITTING` (the pressure design of mitres is code-specific), written to the PCF as a BEND with item code `<pipe row>-MITRE<n>` and a description naming the cuts, and so drawn
  by the isometric. The PCF / network carry the mitre as its N + 1 straight pipe pieces (item code `<pipe row>-MITRE<n>`), so the cuts are shop-weld joints of the network: `weld_list` numbers them, spools and isometrics list them; the 3D body is the real closed mesh of the segments (cut rings on the bisector planes). Pipe stress analyses a mitred turn with the B31.3 App. D Table D300 mitre factors (`plant/stress/code/mitreSif.ts`, rule rows `SIF-MITRE-CLOSE` / `SIF-MITRE-WIDE`, grade B, formulas as quoted by the secondary sources, reviewer to confirm against the edition): theta = half the deflection of one cut; closely spaced (two or more cuts, s = 2 R tan theta < r2 (1 + tan theta)) h = (cot theta / 2) s T / r2^2, R1 = s cot theta / 2; single or widely spaced h = ((1 + cot theta) / 2) T / r2, R1 = r2 (1 + cot theta) / 2; k = 1.52 / h^(5/6), i = 0.9 / h^(2/3), each >= 1. A closely spaced mitre stays one arc at the routed radius R (R1 = R). A single or widely spaced mitre flexes over R1 = r2 (1 + cot theta) / 2 < R, so the stress layout expands it into its polygon (`stress/model/mitreExpand.ts`): straight segments (end segments R tan theta, interior 2 R tan theta) with one bend of 2 theta at R1 per cut carrying the mitre k and i, so the bends add up to R1 x turn; `analyze_pipe_stress` reports the rows and R1 in `provenance.mitreSifRows`, and a B31J edition keeps its `PST_SIF_EDITION` warning (B31.1 App. D Table D-1 gives the same expressions). `PST_COMPONENT_UNSUPPORTED` stays for closely spaced cuts with theta above 22.5 degrees (not reachable within the 45 degree per-cut bound of route_pipe). Row PIP-13 is full. *Insulation exclusion rules* (FR-S3P-44, PIP-15): `create_pipeline` / `update_pipeline` take `insulation.exclusions` `[{ class, thicknessMm }]` (classes pipe, elbow, branch, reducer, flange, valve, instrument, cap; 0 = bare; one rule per class; bounds in `piping/insulationBounds.ts`, shared with the load validation, refusal `RTE_INSULATION_INVALID`). Without a rule a class keeps the earlier default (pipe pieces and elbows at the line thickness, every other class bare). The rules drive the clash and auto-route envelope (`clashBodies.ts`, one envelope per part at its class thickness), `piping_takeoff` (`insulation[].classes`: count, thickness and outer area per class, only for a line with rules) and the isometric title block (`INSULATION: H 50 mm; valve bare`). A re-read of the spec table keeps the line rules. _Taps_ (FR-S3P-21): `add_pipe_tap` makes a tie-in with a `tap` record
  `{ purpose, host, surface, stubMm }`; the host is a derived part (a pipe piece, the outer crown of an elbow / bend / mitre, a tee, reducer or valve body; flanges, gaskets, bolt sets, olets, stub-ins, sleeves refused), a nozzle
  neck (radius from `neckOutsideDiameter`) or an equipment shell (`placeNozzle` of the template with an elevation or station and an orientation); the port stands `stubMm` off the surface with its own DN and end type, so
  `route_pipe { portId }` starts from it. The host of a part tap is stored as { run, leg, distance along the leg, leg axis } (never the derived ordinal), so it is found again after the run is edited; it is re-resolved by `check_piping` (`RTE_TAP_STALE` when the surface moved more than 0.5 mm, `RTE_TAP_HOST_MISSING`). _Branch table_: new cells
  `LAT` (lateral: component type `lateral`, branches leave at 45 or 135 degrees to the header axis, run half = `centreToEndRun` on both sides, branch `centreToEndBranch`), `HC` (half coupling: component `halfCoupling`, an olet-kind
  part with `centreToOutlet` or `height`) and `SIP` (stub-in with a reinforcing pad: component `reinforcingPad`, part `stubInPad`, still reviewer-flagged); `resolve_branch` returns `branchAnglesDeg`; the existing
  cells and the golden corpus are byte-equal. A lateral has a long and a short run side (`centreToEndRun`, `centreToEndRunShort`, required) and is also taken by `auto_route_lines` branches (the angle follows the table cell); a pad row's `padOutsideDiameter` is judged by `size_reinforcing_pad`, the closed form of the ASME B31.3 304.3.3 area replacement (equations in `data.method`, transcribed: verify against the edition; a preliminary design for a reviewer). Row PIP-04 is full.
- **Analysis export (M11)**: §7.2. **Ownership** (FR-S3P-31): `set_discipline_owner` (objects resolved to canonical ids; `none` releases), `set_active_discipline { discipline, forceReason? }`; `ownership` lives in the coordination slice
  (`{ active?, forceReason?, owners }`; forceReason at most 512 characters); the guard `disciplineGuard` (same file shape as the lock guard, reuses its record comparison) refuses with `S3P_DISCIPLINE_OWNED` a command whose result changes or removes an object owned by
  another discipline than the active one, derived consequences included; a recorded `forceReason` lifts it until the next `set_active_discipline`; exempt: the two ownership commands, whole-document replacements, replay.
  `set_discipline_owner` judges itself against the active discipline. The owner of a deleted object is an integrity finding (`remove_owner`). FR-S3P-31 closes no matrix row (PRJ-02 stays out of scope: single writer).
- **Work packages (M11)**: systems 03 §7. **Trenches (M11)**: civil category `trench` (path with circular curves as an alignment, rectangular / trapezoidal section, start / end invert of the trench BOTTOM under a level
  `groundElevation`, optional carrier, bedding, concrete bed / surround, `minCover`, `contains` ids); quantities are closed forms (V = L (b (d0 + d1) / 2 + s (d0^2 + d0 d1 + d1^2) / 3), VC-S3P-41: 600 x 900 x 20 m = 10.8 m3),
  the body is a lofted closed mesh, clash bodies are keep-clear zones (`clearance`, `contains` exempt), IFC is an `IfcBuildingElementProxy` ObjectType TRENCH with `Pset_llullTrench` (IFC4 has no earthworks entity), findings
  `TRN_COVER_LOW` / `TRN_CONTAINED_MISSING` / `TRN_GROUND_UNKNOWN` / `TRN_ABOVE_GROUND` (also To Do rows). The ground is a constant `groundElevation` or a civil surface (`surfaceId`: the TIN elevation at about 200 stations along the path; depth linear on each interval, so the volume is the exact sum of the closed form per interval); a sharp corner is mitred (rings on the bisector scaled 1 / cos(turn / 2): mesh volume = excavation); a curve tighter than the top half-width is refused; cover = depth - bedding - carrier height - 2 x surround. IFC: `IfcEarthworksCut` (PredefinedType TRENCH) with `schema IFC4X3_ADD2`, else the `IfcBuildingElementProxy` TRENCH. Row CIV-01 is full.
- **Cross-cutting reach, aspects, template switch, Workspace Explorer (M12)**: _FR-S3P-45_: `tests/unit/contract/plantKindSurfaces.test.ts` lists every kind the S3P milestones added (duct run, raceway carrier, cable, support assembly, equipment template, foundation,
  fireproofing, provision / sleeve, steel connection, trench, pipe tap, mitred bend, space, work package) against four surfaces of one document (`tests/helpers/s3pUnitFixture.ts`): a `check_clashes` body, `export_ifc`, a report (a `quantity_takeoff` line, or the kind's own report command for the data kinds
  space and work package) and a colour-rule property; a surface a kind has no meaning on is stated with its reason (cable: no body, no entity; fireproofing and provision: a covering / an exemption of the host body; space and work package: data) and a missing one fails. Review fixes: the takeoff lines of the plugins have their own categories (`duct`, `raceway`, `cable`, `excavation`, `provision`, `cableMarker`, `instrument`; a building rate such as `tray.*.m` never prices them), a converted legacy tray is measured once (as its run), the sources run once per `quantity_takeoff`, the contract checks each kind's line against its own report; envelope candidates come from a BVH and are not computed for an aspect set to off; a body connected to the owner (tap, support) never hits its envelopes; the Workspace tree reserves parents first (roots survive a cut, `counts.nodes` = nodes returned); `set_drawing_template` names the drawings it skipped. Surfaces added: the seam
  `building/quantities/takeoffSources.ts` (`registerTakeoffSource`, registered from each plugin's `onInstall`, like the clash sources) with lines `duct.<shape>.m|m2`, `racewayCarrier.<type>.m`, `cable.<class>.m`, `supportAssembly.<assembly | byRule>.ea`, `supportDesigned.<frame>.ea`, `supportTrapeze.count.ea`, `provision.<type>.ea` (+ `firestop`),
  `trench.<section>.m|m3` (+ `concrete`, `backfill`), `pipeTap.<purpose>.ea`, `pipeMitre.cuts|welds.ea`; IFC for placed supports (IfcBuildingElementProxy PIPESUPPORT, tessellated, `Pset_llullSupportAssembly`), spaces (IfcSpace, extruded volume, `Pset_llullSpace`) and taps (IfcPipeSegment TAP,
  `Pset_llullPipeTap`); a clash body for a tap stub (`<tie-in id>/stub`, connected to its host); colour properties from the plugin that owns the kind (`entityProperties`): sleeve bodies and `provisionStatus` on provision hosts, `fireproofing` on protected hosts, `workPackage` / `installed` on installable objects, `bend: mitre` on mitred
  elbows (duct, tray, support, foundation, trench and connection bodies already carry their tags). SC-S3P-12 corrections: the duct and the tray started 3 m above the pipe (EL 5500 / 5000 against a pipe at most at EL 4000), so nothing clashed; both now run at EL 2500 across the +Y leg (duct y = 1000, tray y = 2000), the To Do List reads
  interference records so the plan runs `run_interference_check` before `todo_list`, and the inline specs are those of SC-S3P-01 / 02. _S3P-REF-06_ (FR-S3P-32 / FR-SVC-21): the seam `systems/interference/aspectSources.ts` (`registerAspectSource`) feeds `run_interference_check` with maintenance / operational envelopes that `check_clashes`
  never sees (`aspectHits.ts`: another object's solid body or building element in an envelope = a hit of the envelope's aspect against physical; the owner, its group and its `connectedTo` never count). The piping plugin registers `plant/piping/maintenanceEnvelopes.ts`: valve `operatorAccess` (operational, the operator grown by `operatingClearanceMm`,
  default 300), valve `stemWithdrawal` (maintenance, `stemWithdrawalMm` or, for gate and globe, the stem height), flange `boltRemoval` (maintenance, a disc of bolt circle / 2 + bolt diameter, `boltRemovalClearanceMm` or the stud length 2 x thickness + 2 x bolt diameter each side of the face), `bodyClearance` (valve or inline part with
  `maintenanceClearanceMm`) and `spoolRemoval` (a pipe piece between two flanged joints, lifted out through the flange outside diameter); a catalogue row dimension always wins, nothing is guessed without stem direction / stem height / flange dimensions, and the class rules are named defaults for a reviewer. Operational stays off by default
  (`set_interference_aspects`), maintenance optional; the local check also sees the envelopes of the objects a command changed. _S3P-DRW-11_: `set_drawing_template` takes `workPackageId`: the volume drawings of the spaces the package (descendants included) holds and the query drawings of its objects (`work_package_report` objects); with `drawingIds` too, the named drawings
  that belong to it; `DRW_WORK_PACKAGE_UNKNOWN`, `DRW_NO_DRAWINGS` for a package without drawings. _S3P-CPY-07_: `workspace_hierarchy { tab, includeObjects?, maxNodes? }` (ro, plugin `construction`) answers `{ id, kind, name, children }` trees: system (pipe lines > runs, HVAC systems > duct runs, containment runs > cables), assembly (equipment with skid
  children and foundation, support assemblies > supports, trapezes), space (by parent; objects inside with `includeObjects`), wbs (work packages; named members with `includeObjects`), analysis (stress models > load cases and scope); derived at call time, capped at `maxNodes` (default 5000, `truncated`). The desktop tab `workspace` (`src/ui/panels/workspace/`,
  presentation only) shows them through the read-only query path. FU2 kinds joined the table: designed supports (IFC proxy `designed <frame>`, `supportDesigned.<frame>.ea`), cable markers (IfcAnnotation CABLEMARKER, `cableMarker.<kind>.ea`, `marker_schedule`), instruments (`instrument.<type>.ea`; no geometry, no IFC), spaces from selection / path. Fireproofing is registered as the `insulation` aspect of its steel member host (`plant/structures/fireproofing/aspectBodies.ts`: the member box grown by the thickness, seen by `run_interference_check`, not `check_clashes`; other structure and the host's connections never hit it; `zoneTopMm` is not clipped; vessel skirt hosts have no box). Not covered: relationships, select lists, copy / naming results.
- **Raceway / kernel**: see systems 02 ELC §10. Not built in M3: pulling, span load, sizing, Ex, distance separation rules, cable markers, `via` constraints,
  `plant_report` / colour-rule reach of the new kinds (VC-S3P-42 with SC-S3P-12).
- **HVAC (M4)**: see systems 01 HVC §11. Codes are the generic `HVC_*` of pack 01 (supersede the `HVA_*` sketch of §6 / §8; plan SC-S3P-01 updated). Plan corrections:
  SC-S3P-01's spec declared `rect` without rect sizes (added with gauges); the diffusers carry a 25 Pa drop so every path is complete; its relation now reads
  what the closed forms give: the index path is the leg-1 side take-off (spec tee C 0.5 x pv of the 450 main, 11.9 Pa) — the end diffuser's longer path runs at
  falling flows without a branch loss. Equipment service ports (`add_equipment_port`, TR-S3P-06) are built for the four non-piping disciplines; only
  `route_duct` reads them so far (S3P-EQP-05 partial).
  HVAC follow-ups (2026-12-02, systems 01 HVC §11): duct insulation / lining on runs (spec `coverings`, `set_duct_covering`; free section in flow, sizing and drop;
  `insulation` envelope clash bodies, takeoff areas, IfcCovering), `hvac_airflow_from_spaces` (five bases, assigned to terminals, re-derived), `hvac_fan_point`
  (fan component, IfcFan), `jet_fan_count`.
- **Supports (M5)**: TR-S3P-05 as data — a placed support stores its run, distance along the run, template (or `byRule`) and an optional forced member;
  the template (by rule), the steel (`findBearingMember` of 02 RTE, hanger reach above, rest reach below), the catalogue row of every slot at the pipe DN and the
  rod / leg length are re-derived whenever pipes, steel or supports change (`reconcile` rebuilds the bodies). Rod = steel underside - structure part - (CL +
  OD/2 + insulation + pipe part); leg = (CL - OD/2 - insulation - pipe part) - (steel top + structure part). Tributary length = half the distance to each
  neighbouring support that still resolves; a run end on a port counts as a support, a free end is carried in full by the last support. Catalogue rows in
  pipe and structure slots must give their build height (`heightMm`); `support_loads source=weight` must name its contents. `support_loads source=stress` reads the reactions recorded by
  `record_pipe_stress_results` through an explicit support map (stress models support their own `pipeSupport` elements). `check_supports` loads at the
  hydrotest weight (water) unless `contents` is given. Follow-ups built (SVC-M3 part): supports by reference (`reference` = elevation, coordinates plane, building level or slab
  instead of a member; `HSP_REFERENCE_UNKNOWN` / `HSP_REFERENCE_SIDE`) and `place_trapeze` (several pipes on one strut, rods or posts, simply supported beam
  statics; pipes, HVAC ducts and electrical trays on one strut, systems 03 §7). Not built: seismic bracing (SVC-M3). Plan SC-S3P-03 corrected to realise its description: CL 4200 on a 12 m +Y leg, three IPE300 beams with underside EL 5000 (axis 5150), so the
  4 m spacing gives three hangers (the +X leg points have no steel and are reported as skipped); `ruleSet` dropped (the plan names its template).
- **Equipment templates and foundations (M8)**: one new template kind `assembly` (`AssemblyTemplate`, `plantData.ts`) carries the five envelope types — `air_cooler`, `fired_heater`,
  `compressor`, `skid`, `imported` — as boxes and vertical cylinders in the equipment frame (origin = middle of the plan bounding box, floor z = 0) with free-location nozzles;
  `size` / `shape` / `weight` are re-derived like any 03 EQP template (`assemblyLegacy`), so clash, floor loads, schedules, IFC (`Template = assembly`), `equipment_weights` /
  `equipment_cog` (the given `weightKg` as one lump; without one `EQP_DESIGN_DATA_MISSING`), `check_equipment` (`checkAssembly`: missing weight warning, review always required),
  `equipment_datasheet` and the load-time validator (`validateAssembly.ts`) work unchanged; `update_equipment_parameters` refuses an assembly (`EQP_NOT_PARAMETRIC`: recreate it or
  `move_building_element`). `add_filter_vessel` is `add_vessel` with a `filterType` in the default name. `add_skid` references its children by tag (derived skid = smallest rectangle
  covering the children + margin, in the world frame); it does not move or re-elevate them. `add_equipment_from_shape` takes the bounding box of an existing 3D entity as the read-only
  envelope body (the source entity is not changed or hidden), piping ports as nozzles and the other disciplines as service ports; refusal `EQP_SHAPE_UNKNOWN`. Plan SC-S3P-04 corrected:
  `add_air_cooler` / `add_compressor` need a `location` (E-201 at [0, 12000], K-301 at [12000, 0]); the plan's fan rings (3600) are wider than its 3000 bays and are reported in
  `data.warnings` (`EQP_FAN_WIDER_THAN_BUNDLE`), not refused.
  A foundation is a record keyed on the equipment element id (`doc.systems.foundations`, one per equipment; a second call replaces it) holding only inputs; plan, anchor bolts,
  volumes, mass ratio and loads are re-derived from the current equipment and its foundation port (`size.ts`), the body (`efnd-<equipment id>/body`, `/grout`) is re-derived in
  `reconcile` when foundations, building or ports change (deleting the equipment removes its foundation), is read-only (derivation guard), omitted from saved files, a clash body (connected to its equipment), an `IfcFooting`
  (`Pset_llullFoundation`) and `quantity_takeoff` lines `equipmentFoundation.<type>.m3|kg|m2|ea`, `.grout.m3`, `.anchor-bolt.ea`. Closed forms: block = (footprint or bolt extent) + 2 edge,
  pedestal = bolt pattern extent + 2 edge, octagon across flats = D + 2 edge (round) or the block diagonal; concrete 2400 kg/m3; mass ratio = concrete / machine weight (grout excluded) against
  `minMassRatio` (project default 3) for rotating equipment (default true for pumps and compressors) -> warning `EQF_MASS_RATIO` in `data.findings`, `EQF_WEIGHT_UNKNOWN` without a
  machine weight, `EQF_BEARING` against `soilBearingKpa`. `data.loads` reports the vertical loads for a foundation check; `check_foundations` itself still reads portal-frame columns only.
  `equipment_ports` lists the service ports after the nozzles of each equipment (every row has `discipline`, `piping` for nozzles). `route_containment` starts (`from.port`) and ends
  (`to.port`, `ELC_PORT_MISMATCH`) on the cableway ports (tray, ladder, basket, trunking) and conduit ports (conduit) of equipment; the run keeps `fromPortId` / `toPortId` (an end on a
  port is not `ELC_OPEN_END`; extending the run drops the port it left).
  Review round (2026-12-02): an octagon under round equipment covers the port bolt circle; degenerate foundations (bolt inset beyond the footprint centre, a zero plan) are refused `EQF_PARAM_INVALID` and a re-derivation
  that leaves no concrete has no body and the finding `EQF_DEGENERATE`; bolts are de-duplicated; the grout outline is the footprint clipped to the concrete and its volume is that outline's area; the foundation of a raised imported shape
  sits under its base. Containment runs store the service port RECORD id (rename-stable) and count as connected only while their end still lies on the port (geometric, as `route_duct`); skid children are element ids
  (rename-stable; deleting a child drops it from the skid, one child on one skid is a load-time check); the five placement commands honour the active frame (`ACTIVE_FRAME_COMMANDS`); `add_equipment_from_shape` refuses any derived id (asked of the registry: a delete probe refused as derived / generated geometry; no id or tag convention is read).
  Gaps closed: foundation findings (`EQF_MASS_RATIO`, `EQF_WEIGHT_UNKNOWN`, `EQF_BEARING`, `EQF_DEGENERATE`) are warnings of `check_equipment` (so of `todo_list`), `check_foundations` adds the rows "equipment soil bearing" and
  "equipment mass ratio"; `check_anchor_bolts` (ACI 318M-14 chapter 17 cast-in headed bolts, ISO 898-1 stress area; demand per bolt from weight, uplift, moments and horizontal force; steel, group breakout, pull-out, shear breakout, interaction 1.2;
  base plate bearing area and cantilever thickness and the leg width for a vessel / exchanger on legs; clauses and equations are sources G3..G5 of `validation/sources.md`, grade B (recalled, licensed text not held), `unverified`, review required); `add_equipment_from_shape` stores the welded
  source surface (up to 20000 triangles, else the box) as the read-only body (`<element>:mesh`, `IfcTriangulatedFaceSet`; cylinder parts are IFC extruded circles); template fidelity (plug-sheet headers, convection section, barrel casing along the shaft, crankcase with two
  cylinders); `place_equipment_relative` stores a constraint per equipment (grid intersection, steel member point, equipment centre, port face + distance along it, offsets), re-evaluated by `reconcile` whenever the reference moves (chains in dependency order,
  cycles refused `EPC_CYCLE`, a deleted reference releases the constraint, moving the equipment by hand keeps the constraint until the reference next moves).
  Round 3: `add_designed_equipment` composes equipment from parts (box, cylinder, cone / frustum and dished head as revolutions, mesh from a source entity) with per-part position and rotation in one design frame
  (the frame origin moves to the parts' plan middle at their lowest point, `data.frameOffsetMm`), piping nozzles and service ports as for the other templates; the `assembly` template gained the part shapes `cone`, `dish`, `mesh`, the part fields
  `rotationDeg`, `topRadius`, `mesh`, `bounds` (rotated bounds drive size, clash box and centre of gravity), load validation and IFC (revolved solids, tessellated meshes). Sources G3..G5 of `validation/sources.md` carry the anchor bolt clauses.
  Round 4: the derived-source probe runs as a replay and tests the guard CODE (`CMD_DERIVED_GEOMETRY` or `*_DERIVED_READ_ONLY`), so a lock cannot mask it and replay decides as the original run did; designed service ports are mm converted
  to document units and boltHoles follow the frame offset; the placement plugin is installed before piping (attached runs stretch) and constraints settle in dependency order to a fixed point; `check_anchor_bolts` takes moments about the bolt
  centroid, clips breakout areas and edge distances against the real concrete outline (octagon included), caps futa (860 MPa, 1.9 fya with `bolt.yieldStrengthMpa`) and Vb (3.7 sqrt(fc) c1^1.5), x 0.80 steel shear on grout, adds pry-out (17.5.3) and side-face blowout (17.4.4),
  credits the machine weight at 0.9 D (factored loads) and refuses an embedment deeper than the concrete; round 5: side-face blowout with the corner and group factors, the eccentricity of the net vertical force about the bolt centroid, the four senses of the moments as separate load states, psi_ed,N / AVc / psi_ed,V, base plate at 1.4 D (`plate.loadFactor`); placement validation refuses reference cycles on load and `reconcile` releases a cyclic constraint; `check_foundations` lists refused rows for degenerate foundations and weightless rotating equipment.
- **Spaces and coordinates (M6)**: spaces are boxes or extruded polygons with kinds, a hierarchy and an optional hazard (zone, gas group, T-class); attached
  spaces store host + offset only and are recomputed from the host (they follow moves); membership by centroid / overlap / inside over building-element
  boxes and every registered clash source (prisms test their bounding box, conservative). Attached maintenance / operation spaces join the interference
  check as the `maintenance` / `operational` aspect (`systems/interference/spaceHits.ts`). Coordinates: named local systems (origin, rotation about Z,
  axis names), ship / alignment / map frames (systems 03 §7), `set_active_coordinate_system` (read by `define_space`, `add_elevation_plane`, `add_radial_grid`, `coordinates_in_frame`, the plant equipment placements and `route_pipe` / `route_duct` / `route_containment` for axis-aligned frames: S3P-CRD-02 full), elevation planes and radial grids with `grid_point`. Membership tests each solid box of an
  object (an L-shaped run does not claim the inside corner of its extent); a hazardous zone attached to its source checks that source; attaching an existing
  box space keeps it where it stands (prisms refused). Plan SC-S3P-06's
  last row corrected to the true box centre (z 600). Not built (SVC-M1 / M5): space purposes of the generic space model, rooms as space providers.
- **Fireproofing, penetrations, steel connections (M9)**: three plugins, no core change. _Fireproofing_ (`doc.plant.fireproofing`): one record per host (steel member, or the
  skirt / legs of a parametric vessel; a duplicate host is refused on load); quantities are never stored, they are derived from the host on every read, so a moved / resized
  host re-derives them (TR-S3P-07) and `reconcile` drops a record whose host was deleted. Box cross-section = (h + 2t)(b + 2t) minus the section (steel area; gross outline for
  hollow sections); contour = rounded offset of the outline: area = P t + (nc pi / 4 - nr) t2 with nc convex and nr re-entrant right-angle corners (I / H: (2 pi - 4) t2), outer
  = P + (nc pi / 2 - 2 nr) t; a contour that would bridge the flange notch (2 t >= h - 2 tf), exceed the box or fill a leg is measured as the box and says `fallback "box"`; density 2400 kg/m3
  (VC-S3P-17: IPE300 6 m, 50 mm box: 94624.2 mm2, 0.5677 m3, 1362.6 kg); `zoneTopMm` = highest protected world z (a rule skips members entirely above it and lists them;
  explicit ids above it are refused); `insideSkirt` adds the inside face of a skirt (API 2218). The mass joins `quantity_takeoff` (`fireproofing.<type>-<condition>.m3 | m2 | kg`) and
  the member self-weight of the steel design checks (`SteelBar.fireproofingKgPerM`), IFC gets an IfcCovering (WRAPPING). `split_member` repeats the record on the new pieces.
  _Penetrations_ (`doc.systems.penetrations`): crossings are re-derived on every read, never stored: service centreline segments (the clash bodies of pipe runs, duct runs and
  containment runs, insulation envelopes included, plus legacy pipe / tray elements) against slabs, walls, gratings (plates) and steel members (boxes), broad phase = the clash
  BVH (`solidIndex`); a crossing is `opened` (the host already has a slab opening or a wall door / window around it), `provided` (a non-rejected provision is linked) or `unopened`.
  **Codes are the generic systems-pack ones** (`SVC_UNOPENED_CROSSING`, `SVC_FIRESTOP_RATING`, `SVC_PROVISION_ORPHAN`, plus `SVC_PROVISION_STALE`); the plan's `STR_UNOPENED_CROSSING` was renamed;
  refusals are `PEN_*`. A provision stores its source, host and the snapshot of its crossing. An UNFROZEN provision (requested / approved, not cut) follows its crossing through `reconcile`
  (nearest crossing of the same service and host); a FROZEN one (built, or cut into a host) keeps its snapshot, holds only while that snapshot still contains the crossing
  (across the void and along its length) and is otherwise stale (`SVC_PROVISION_STALE`), never dragged along. Provisions of a deleted service or host are dropped, a cut slab opening is
  found again by its outline polygon (not an index) and `realized` is released when it is gone; `remove_provision` clears orphan and stale findings. Size = OD + 2 x insulation + 2 x clearance (per side, default 25:
  DN100 gives 164.3 mm). `create_openings_from_provisions` cuts approved provisions: slabs through `add_slab_opening`, walls through `add_window` (material void: the wall mesh is cut and the opening
  moves with its wall), gratings through a plan opening of the panel mesh, I-section members through a web hole in the member frame (round or rectangular, the service within about 30 degrees of the web normal, the void inside the web; the hole moves with the member; the member mesh is the two flanges plus the web as a plate with the hole in its outline, the clash body the flanges plus web pieces around the hole), other sections (hollow) through a record. Clash exemption (`registerClashExemptions`, honoured by `check_clashes` and the interference run; the local check does not apply
  it): exact `<clash body>|<host>` pairs of crossings that are `opened`, or covered by an APPROVED / BUILT provision whose snapshot still contains them; a requested provision exempts nothing.
  To Do List provider `check_penetrations`; integrity; IFC: an approved / built provision is an IfcOpeningElement + IfcRelVoidsElement (extruded along the service axis; the void of a sleeve is
  its outer size), a sleeve adds an IfcPipeSegment (USERDEFINED, SLEEVE, hollow, 3 mm wall) filling it, a requested provision is an IfcBuildingElementProxy PROVISIONFORVOID; approved / built sleeves
  also derive a hollow body (`<provision id>/sleeve`: read-only, omitted from saved files, re-derived on load) and, on a spec-driven pipe run, a non-pressure PART of that run (`<run>/sleeve-<k>`, typeKey `penetrationSleeve`, no ports: it encloses the pipe; in the run derivation, piping_takeoff and the MTO, listed as skipped in the PCF, no isometric symbol). Plan SC-S3P-05 corrected: steps 15 / 16 use `request_provision` (find_penetrations is
  read-only) and the code is `SVC_UNOPENED_CROSSING`; its `unbuilt` list is gone. _Steel connections_ (`doc.plant.steelConnections`): a record stores INPUTS (kind, member end, support, frame type,
  gap, bolt size, cope on / off) in one slot per member end and kind family (a frame and an assembly connection of the same end coexist); nodes, copes, plate / angle / bolt / weld quantities and bodies
  are derived on read from the members now (an upsized beam re-derives its clip). `connect_members` (frame connections): autoconnect by tolerance, types `axis_along` / `flush` / `gap` / `seated` / `align`,
  moves through `update_steel_member`, and the end is RE-EVALUATED whenever its support moves or is resized (a member moved by itself is not pulled back; `remove_steel_connection` detaches).
  `add_assembly_connections` picks by rule (brace -> gusset, collinear end to end -> splice made once by the lower-id partner, else shear clip; fin plate on request) from an indicative rule table
  (not a design check) and copes a flush supported I beam; quantities join `quantity_takeoff` (`steelConnection.<kind>.ea | kg`, bolts); the plates / angles are derived bodies (`<connection id>/body`: display mesh,
  clash source with the two members exempt, IfcPlate). `split_member` splits at distances or nodes and carries fireproofing and connection records; `split_members_at_nodes` splits a selection or all by rule.
  Built-up sections: `WI<h>x<b>x<tw>x<tf>` (welded I / H), `CAN<D>x<t>` (fabricated can) and the tapered `WIT<h1>-<h2>x<b>x<tw>x<tf>` (web depth linear from start to end) and `CONE<D1>-<D2>x<t>` are catalogue-free designations of `findProfile`;
  a tapered profile carries its end sections and the MEAN section (area, perimeter and the enclosing box are linear in a linear taper, so mass, takeoff and fireproofing are exact), the member mesh is lofted between the end sections, IFC writes an
  IfcExtrudedAreaSolidTapered, clash boxes use the larger end, and the steel design refuses a tapered member (`STL_TAPERED_UNSUPPORTED`: it uses one constant section). Not built: connection plates in volume drawings (lane of the drawings plugin).

- **Copy / mirror, naming, relationships, select lists (M10)**: four plugins, no core change. *Registries, not switches*: `object_relationships` reads `systems/relationships/registry.ts` (each area contributes nodes and edges "child depends on parent"; the graph is built per document value and never stored; a space's contents are an on-request edge set), copy and mirror read `systems/copy/registry.ts` (each area contributes a behaviour: `claim`, `expand` = what must come along, `nodeIds`, `copy`), `retag_objects` and the naming rules read `systems/naming/targets.ts` (each tagged kind registers how it lists, finds and renames). Later kinds plug in with one `register*` call.
  *Copy*: the set is closed to a fixed point (runs whose refs are all in the set, a line with its runs, supports of copied runs, trapezes whose services are all copied, spaces attached to copied objects or children of copied spaces, fireproofing on copied hosts, provisions with service and host in the set, steel connections between copied members, doors / windows / base plates / legacy pipe supports of copied hosts, a skid with its children); copies are written in area order into a copy of the document through each area's stored form and re-derivation (a line through `create_pipeline`, runs as transformed records then `rederive`, supports / spaces / records as slice entries, elements through `commitBuilding`); a run that does not derive refuses the whole copy. Connections that leave the set are the relationship-graph edges with one end in the set (`data.openConnections`, `insideDependsOnOutside` = the copy lost a connection, `outsideDependsOnInside` = an original still uses the source). A placement constraint is copied only with its reference; a support keeps its forced member only when that was copied. Tags: `tagMap`, else the naming rule of the class, else the next free tag (`P-101` -> `P-102`; elements the building numbering).
  *Mirror* (S3P-CPY-02, algorithm 5.6): p' = p - 2((p - q).n)n, d' = d - 2(d.n)n; an equipment frame stays right-handed by negating one local axis (x for vertical vessels, tanks, vertical exchangers; y for horizontal vessels, exchangers, pumps; the one that keeps the plan angle smallest for blocks and assemblies) and its free nozzles, service ports, assembly parts and shell / head orientations are flipped along it; a mirrored equipment is accepted only when its mirrored nozzle ports equal the reflected ports (proof per template), else it is listed in `data.notMirrored` (vessels with platform clips, imported / designed assemblies, rotated or mesh parts, a non-vertical plane) and handled by `fallback` skip / rotate / copy (or `behaviours` per object). Valve stems and eccentric flat sides are reflected, run points mirrored, doors swap their swing, slab rings keep their winding; a footing / column mirrored off-axis is skipped with the reason.
  *Linked copies* (S3P-CPY-03): `systems.copy.links` keyed on the replica, with the kind, the transform that made it (copy offset / rotation / origin, or mirror plane) and a hash of the source; equipment (body, nozzles, template), routed runs (route, inline components, slopes) and supports (position, template, reference) follow their source: `reconcile` re-applies the stored transform when the hash changes. The copy plugin is installed BEFORE piping / ports / placement so a replica equipment is synchronised first and the piping reconcile then stretches or breaks the runs on its nozzles exactly as it does the source's (a load agrees); a derivation guard refuses deleting a source nozzle while a run is connected to the replica's (EQP_PORT_CONNECTED). A deleted source or replica releases its link; load refuses a cycle, a self reference and a link keyed other than by its replica; `release_copy_links` frees them. Lines, trapezes, spaces and members are copied once.
  *Naming* (TR-SVC-14): grammars of literal / enum / number / reference segments with a separator, `parse_tag` is total (furthest failing position), built-ins `iso81346`, `kks`, `lineNumber`, `room`, `cable`, `support`, `duct`, `tray`, `drawing`; `define_tag_grammar { class }` binds a naming rule per object class, applied by `place_supports`, `place_trapeze`, `attach_space` (default name) and by copy; `retag_objects` renames through the owning commands, judges collisions on the final tags (a swap is valid) and reports them. The 08 DAT `set_tag_format` stays: plant classes keep their tag formats, the grammars cover the systems classes.
  *Select lists* (S3P-REF-04, REF-02): `plant.data.selectLists`, a class text property with `selectList` is validated against the codes on every assignment, import and at load; `import_select_list` replaces the list (rows or CSV / xlsx) or bulkloads with A / M / D flags row by row; a code in use is never removed (`DAT_SELECT_IN_USE`).
  Plan SC-S3P-10 corrected: the nozzles carry `projection` 100 (add_nozzle needs > 0) and the expected rows read `data.ports.P-102:N1` (equipment_ports keys its ports by id).
  *Services in a copy*: HVAC duct runs (components, air terminals; a terminal keeps its space only when that was copied) and electrical containment runs (tiers, cables whose whole path lies on copied runs, with the path edges re-keyed) are behaviours registered by `systems/copy/behaviours/services.ts`; legs are transformed as directions (a compass leg stays a compass leg when the image is axis aligned), ends on equipment service ports are re-targeted to the copied equipment's ports, an end whose equipment was not copied is left open and reported.
  *Package between documents* (S3P-PRJ-06): `export_plant_set` runs the same closed-set copy into an empty document that holds the source's levels, pipe specs and catalogues and writes it as a llull document file (derived geometry omitted; tags kept) in `data.files`, with `data.requires`; `import_plant_set` loads that text like a document file (every plugin validates it), matches levels by elevation and specs by id (else CPY_PACKAGE_MISSING), requires the same units and copies every root object into the target with the copy behaviours, offset / rotation, tags counted on when taken. Both are behind the export gate.
  *Review round (2026-12-03)*: oversized codes / labels and bad flags in a select list file are refused with their cell; reference patterns refuse nested quantifiers, quantified alternations, back references and lookarounds (`patternProblem`, define and load) and matching is one sticky pass; line number swaps go through temporary numbers; a placement constraint on a copied member is retargeted in a `finish` pass after every behaviour; open connections are computed from what was actually copied (a skipped object leaves its connections open; specs are `data.libraryReferences`); an equipment copied by fallback rotate / copy under a mirror leaves its run ends open; select list use is one code -> uses map. Naming rules also apply on creation in `add_cable_tray` and the drawing creation commands (drawings are a tag target of `retag_objects`). Catalogue bulkload: `import_piping_catalog { mode: "bulkload" }` merges sizes by their A / M / D flags (`PSC_CATALOG_ROW_REJECTED`). `object_relationships` also lists drawing volume -> drawings, drawing -> view style, view style -> label rules.
  Not built: S3P-PIP-15 (a configurable insulation exclusion per component class: pipe pieces and elbows are insulated and valves, flanges, gaskets and bolts bare by construction in takeoff and clash bodies; a rule edits `plant/piping`, owned by another lane), S3P-CPY-07 (space / WBS hierarchy view), naming rules on creation for lines (the line number template of `set_piping_settings` stays; a `line` rule applies on copy and in `retag_objects`) and members.
- **Material handling: belt conveyors and transfer chutes (S3P-CIV-03, 2026-12-03)**: one plugin, `materialHandling` (toolset `plant_equipment`, slice `doc.systems.materialHandling`), no core change. _Home_: a plugin of its own under `packages/domain-aec/src/plant/materialHandling/`, not part of `civil` (a conveyor is plant equipment, not terrain / alignment data), `industrial` (steel / clash) or `systems/ports` (equipment ports are keyed on building equipment elements; a conveyor has none): it follows the equipment foundation plugin (one record per object, bodies re-derived from the record, clash source, IFC writer, takeoff source). _Record_: a conveyor keeps its inputs (tail point, plan heading, start slope, `sections` of straights and vertical curves, belt width from the ISO 251 / CEMA tables, 3-roll troughing angle, carry and return idler pitch, pulleys, speed, material row with overridable density and surcharge angle, drive kW, optional `requiredTph` and `tensionN`); a chute keeps its conveyor, a receiver (a conveyor and the distance along it, or a point), section and the drop / impact limits. Everything else is derived on read. _Bounds_ (commands and load share `LIMITS`): carry pitch 300..6000 mm, return pitch 1000..10000 mm, speed 0.1..12 m/s, pulleys 100..5000 mm, path at most 5000 m, curve angle at most 180 degrees; the load validator also checks belt width, troughing angle and material against the tables, non-empty unique marks (a mark is never another record's id) and the order lists; the plugin slice fuzz runs the boundary edits (every number to 1e-9 and 1e12, every string to an unknown value; `boundaryMutations`). _Path_ (`path.ts`): tangent-continuous straights and circular vertical curves (concave raises the slope, convex lowers it), curves sampled every 5 degrees, ports inlet at the tail and discharge at the head in `data.ports`. _Belt profile_ (`beltMath.ts`, sources.md M1): the ISO 5048 / DIN 22101 form, loaded width b = 0.9 B - 50 mm (B - 250 above 2000 mm) over the middle roll l3 of the ISO idler table and two wings: trough part A2 = [l3 + (b - l3) / 2 cos(lambda)] (b - l3) / 2 sin(lambda) plus the surcharge parabola A1 = top^2 tan(theta) / 6, top = l3 + (b - l3) cos(lambda); the published CEMA value (36 in, 35 degrees, 20 degrees: about 0.99 ft2) and the ISO range for B 1000 (0.1125 .. 0.118 m2) are asserted in `beltMath.test.ts`, the numeric profile area to 1e-6. Capacity Q = 3.6 A v rho k t/h with the ISO inclination factor k = 1 - (A1 / A)(1 - k1) (the surcharge is lost from slope >= theta: `CNV_SLOPE_SURCHARGE`). _Trajectory_ (M2): the load centroid, r = R + belt thickness + half the mean load depth, leaves at cos(theta) = v^2 / (g r) from the vertical above the head pulley centre (the belt tangent point when v^2 / (g r) >= cos(slope)), then a projectile; `conveyor_trajectory` returns world points, landing speed (energy-checked) and angle. _Chute_: the stream from the release point down to the receiver level, then a spoon to the target, as a rectangular hood; `data` has the drop (head belt surface to receiver level), the impact angle on the receiver surface, the offset of the free landing from the target, the stream points; a receiver that is the source conveyor is refused. _Findings_ (stable codes, M4 named defaults): `CNV_INCLINE`, `CNV_CONVEX_RADIUS`, `CNV_CONCAVE_RADIUS` (belt lift-off radius T / (m_belt g cos slope): belt mass only, steepest slope of the curve; needs `tensionN`), `CNV_CAPACITY` (needs `requiredTph`), `CNV_SLOPE_SURCHARGE`; `CHT_DROP_HEIGHT`, `CHT_IMPACT_ANGLE`, `CHT_TARGET_OFFSET`, `CHT_CONVEYOR_UNKNOWN`, `CHT_RECEIVER_UNKNOWN`, `CHT_TARGET_ABOVE`; refusals `CNV_UNITS_UNSUPPORTED`, `CNV_WIDTH_INVALID`, `CNV_PARAM_INVALID`, `CNV_PATH_INVALID`, `CNV_UNKNOWN`, `CNV_MARK_DUPLICATE`, `CNV_HAS_CHUTES`, `CHT_PARAM_INVALID`, `CHT_UNKNOWN`. The drive estimate follows DIN 22101 main resistances with the idler rotating mass and the secondary resistance factor C(L) (special resistances are not included). _Commands_: `add_belt_conveyor`, `check_conveyor`, `conveyor_trajectory`, `add_transfer_chute`, `delete_conveyor` (refused with its chutes named, or `cascade`), `delete_transfer_chute`; default marks are the first free `CV-<n>` / `TC-<n>`. _Surfaces_ (FR-S3P-45): derived bodies per conveyor (`<id>/stringer`, `belt`, `idlers`, `head`, `tail`, `drive`) and chute (`<id>/hood`), clash bodies (`<id>/seg-<k>`, chords of at most 2 m; a chute is exempt only from the discharging conveyor's head chords and the receiver chords within one chute width of the landing, so a stream through another part of a frame is a clash), IfcBuildingElementProxy `BELT_CONVEYOR` / `TRANSFER_CHUTE` with `Pset_llullBeltConveyor` / `Pset_llullTransferChute` (IFC4 has no conveyor class and IfcTransportElement has no conveyor type), takeoff groups `beltConveyor.*` and `transferChute.*`, colour tags `belt-conveyor` / `transfer-chute`; rows in `tests/unit/contract/plantKindSurfaces.test.ts`. _Limits_ (stated, not hidden): the path is planar in a vertical plane (no plan curves), the closed-form constants of sources.md M1..M3 are grade B as recalled (the standards are paywalled), the convex radius, belt mass, idler masses and C table are named defaults (M4) that project data replaces, idler stations are one bar per station (no roll geometry). _Tests_: `tests/unit/plant/materialHandling/{beltMath,commands,chuteScenario,edges,review,slice}.test.ts`, the plugin slice fuzz seed (also the lifecycle design of the plugin: its mutate step is `delete_conveyor` with cascade) and the surface rows.
- **Drawings (M7)**: the plugin `drawings` (slice `doc.systems.drawings`: view styles, label rules, drawing records) reads the objects of `spaceObjects` (building elements and every clash-source run) classified
  into kinds `pipe_run`, `duct_run`, `tray_run`, `support`, `equipment` and the building categories. A view style is a list of rules (filter kinds + equal properties, graphic outline / single / `doubleLineFromDn` / hidden /
  centre line / colour, labels = label-rule ids or inline `{field}` templates, dimension `to` grid | equipment_centres and `elevations`): the first matching rule gives the graphic, every matching rule adds its
  labels; objects no rule matches are not drawn. Label fields are a closed list (`list_view_styles`): `DRW_LABEL_UNKNOWN_FIELD` / `DRW_LABEL_SYNTAX` refuse a template; a style with a delivered id (piping_plan, equipment_plan,
  structural_framing_plan, hvac_plan, cable_tray_plan, support_side, support_end) replaces it in the document. A drawing is one sheet per volume (or per query object, window = object extent + margin) with plan / section
  (cutAt) / elevation / detail views at one standard scale, bodies drawn as the clipped boxes of the clash bodies (single line = centreline), labels, `CL EL` / `TOP EL` texts, grid lines and x / y dimensions, key plan, BOM and nozzle schedule
  tables, border + title block. The record stores `contentHash` = sha256 of the canonical JSON of what the style reads (parts clipped to the window, only the properties the templates read, the resolved style / templates, grids, key
  plan, tables), `svgHash`, `revision`, revision `clouds` and per-object stamps (hash + clipped bounds). `refresh_drawings` recomputes the content hash only (200 drawings under 2 s); `update_drawings` regenerates the
  out-of-date ones with revision + 1 and clouds = old and new bounds of each added / removed / changed object grown by 200 mm, overlapping ones merged (so P-101 and its pipe leg give one cloud); unchanged records stay the same
  object. `add_key_plan` / `set_drawing_template` (border / paper over a set, S3P-DRW-11) edit only drawings that are up to date. The sheet is SVG (and DXF R12 with layers per kind and line style, `DRW-REV` for clouds)
  from one primitive list, byte-deterministic; nothing is stored but hashes (`export_volume_drawing` redraws from the document and says whether it still matches the record). Cross-cutting: To Do provider `refresh_drawings`
  (`SVC_DRAWING_OUT_OF_DATE` with fix `update_drawings`, `DRW_SOURCE_MISSING`), integrity (`INT_DANGLING_HOST` for a drawing whose volume / object is gone, via the new `registerIntegrityProvider`), slice fuzz seed. Not built:
  `object_relationships` (M10: the drawing -> volume reference is `source.spaceId`; a package filter of `update_drawings` arrives with M10).
  Follow-up round (cad-reviewer): bodies are drawn as true outlines (`outlines.ts`: the tessellated entities of an object, silhouette + boundary + feature edges over 35 degrees, self-hidden edges removed; inter-object hidden-line removal in `occlusion.ts` (each edge is cut where it passes behind a triangle of another drawn object, 0.5 mm depth tolerance, uniform grid; hidden pieces are removed or, with the rule's `showHidden`, drawn dashed on layer `DRW-<KIND>-HIDDEN`; objects without entities fall back to their boxes). Decision C7 (rounds 3 and 4, measured on 25 vertical vessels = about 2.5M display triangles beside a piped, supported rack, plan + elevation on A0): the first TypeScript trace took 152 s to create, 147 s to export and 4.3 MB of SVG (100 vessels ran out of memory); the optimised TypeScript trace (typed arrays, integer-hash weld and edge table, front-facing occluders only, a grid sized to the triangle count, clipping at the window / section planes with cut lines on the viewer side, entity-level occluders) takes 12.7 s / 12.0 s (budgets `plant.drawings.create_heavy_ts` / `export_heavy_ts`, 30 s each); the native tracer takes 2.8 s / 2.2 s (budgets `plant.drawings.create_heavy` / `export_heavy`, 6 s each). The owner rule (Rust when applicable) decided it: crate `solver/crates/llull-hlr` (`llull-compute hlr <job-folder>`: indexed weld, silhouette / crease / boundary / cut edges, a grid over the front-facing triangles of every body, bodies and edges in rayon with in-order collection, output snapped to 1/1000 mm; cargo tests in `native:check`) behind ONE narrow port, `ctx.hiddenLines` (`HiddenLinePort`, `packages/core/src/geometry/drawingTracePort.ts`: the contract and the getter / setter, no geometry; the only core change of S3P, authorised as an exception to the lane rule, the same pattern as `meshTiles` / `pathTrace`), implemented by `server/src/native/hiddenLinePort.ts` and installed by the backend and the CLI, so the desktop app has it. The plugin uses the port when present and its own TypeScript trace (`outlines.ts` `traceLocal`) when there is none, when the binary fails or when it answers for another number of bodies. Both paths snap to 1/1000 mm and the cross-check `server/tests/hiddenLinesNative.test.ts` (six scenes: cut drum, nozzle behind its shell, section + detail, elevations, vessels and rack) shows byte-identical SVG and DXF, so the `svgHash` is the same whichever path drew the sheet; the content hash reads the document and never depended on it. The content hash is per view and covers every input the renderer reads
  (project name, source name, DN of a double-line rule, projected parts after the section cut / detail window / prism polygon, equipment centres, grids, key plan, report tables); the shape of a body is hashed by a digest of the stored entity records that reach into the view (cached per entity record), so a shape change that keeps the boxes marks the drawing and a moved occluder marks the sheets it hides lines on; a move along the viewing direction conservatively marks a sheet whose picture is unchanged. Classification: routed groups owned by a building element take its category and mark (grating, railing, ladder, stairs, assemblies); elements without clash boxes (slab, plate, footing,
  panel, door, window, connection, foundations) are drawn from the extent of their evaluated entities. Reports: bom, nozzle_schedule, line_list, equipment_list, support_bom, cable_schedule; a detail view has its own (enlarged) scale;
  `update_drawings` is the batch update (all drawings, filters `volumes`, `viewStyles`); `delete_drawings` removes records; load validation repeats the command checks (label references, templates, views, duplicate names, view styles). Plan SC-S3P-09 corrected: P-101 is a legacy
  block (moved with `move_building_element`), the key plan names its drawing, the pipe rule adds `elevations`, the no-op update is asserted by its summary, the run has two levels (+2500, +4000), not +3000.

### S3P-AUD1 (audit follow-up, structure rows STR-01 / 05 / 06 / 07 / 17, 2026-12-03)

An independent audit found rows graded `full` that claimed more than the code did. No core change; every new command is registered in the `building` plugin, the tool-schema snapshot, `bindings` and `FEATURES.md` were regenerated.

| Row | Result | Where |
| --- | ------ | ----- |
| S3P-STR-01 cardinal points and mirror | full: `add_steel_member` / `update_steel_member` take `cardinalPoint` (1-15, Smart 3D numbering: 1-9 the enclosing rectangle from the bottom-left, 5 centre = default, 10 centroid, 11-14 left / bottom / right / top edge at the centroid, 15 shear centre; the point of the section that sits on the axis start-end) and `mirror` (section reflected about its vertical axis, the point moves with it). 10-15 are refused for built-up sections, 15 for U / C / L. Honoured by: the body (swept along the centre line `memberCentre`), the clash box (`memberFullBox`, hence penetrations and fireproofing bodies), connection nodes (`memberGeos` centre line) and base plates / moment plates, the plan symbol, IFC (placement at the centre line, `IFCMIRROREDPROFILEDEF`, `Pset_llullMemberPlacement` with the cardinal point and the axis ends), `split_member` pieces, the CIS/2 / SDNF cardinal point and the mirrored-frame rule, `keepTopOfSteel`, load validation (`buildingErrors`, same bounds). Analysis export: nodes stay on the axis and `export_analysis_model` writes `OFFSET <member> dx1 dy1 dz1 dx2 dy2 dz2` (mm, global axes), the stated rigid link from each node to the section centroid line, plus a warning; `check_steel_members` still analyses on the axis | `steel/cardinal.ts`, `industrial/framing/memberSteelCommands.ts`, `plant/structures/analysis/analysisModel.ts` |
| S3P-STR-05 tapered / can / cone | full (was built; the tool description still said "no tapered webs or cones"): `WI`, `WIT` (tapered welded I), `CAN`, `CONE` end to end with tests for geometry (loft volume), mass and takeoff, IFC (`IFCEXTRUDEDAREASOLIDTAPERED`), clash box, split (`taperedPieceDesignation`) | `steel/profiles.ts`, `tests/unit/building/builtUpMembers.test.ts` |
| S3P-STR-06 slab composition and boundaries | full: `set_slab_layers` and `add_slab` (`slabType`, `layers` from the top face down, total thickness, structural material, takeoff per layer, `IfcMaterialLayerSet`), `add_slab_by_boundary` (edges = grid axes, steel members or fixed lines with offsets: 0 on the line, negative inside, positive outside; stored by id and re-derived by `regenerateBuilding` on every edit, load and replay; a deleted reference freezes its edge; moving the slab alone detaches it; a copy on another level drops member edges) | `building/elements/slab*.ts` |
| S3P-STR-07 walls | partial: `draw_walls` / `update_wall` `justification` left / center / right (the path on that face; mitred corners; the placement line is held when the thickness or build-up changes; joined walls are not moved). Not built: the other Smart 3D positions (numbering not in the extracts), an inclined sketch plane, mirror about the path, split turn | `building/elements/wallPlacement.ts` |
| S3P-STR-17 footings | full: `add_footing` `columnIds` (ONE combined pad under several steel / concrete columns of a level, sized to the bounding box of their footprints + `edge`, re-derived when a column moves or is deleted), `plinthHeight` / `plinthWidth` / `plinthLength` (concrete plinth under every carried column foot), `grout` (bed on the plinth or the pad), `basePlate` (composes `add_base_plates`), bodies, IFC solids and `footing.plinth` / `footing.grout` takeoff. `design_footings` and `check_foundations` still analyse only portal-frame columns with a pad centred under them: a combined footing is not analysed (no load take-down exists for non-portal columns) | `industrial/foundations/footing{Group,Add}.ts` |

Cardinal numbering source: B-ST6 (research note `structure_hvac_electrical_space.md` §1.2: 1-9 + 10 centroid, 11-14 derived from local y / z through the centre of gravity, 15 shear centre; 10-15 not available for designed members and cans) and the S3D interop note (`11-smart3d-interop/research/structural_steel.md` §4: "1 to 9 bounding-box grid, 1 bottom-left, 5 middle-centre, 9 top-right; 10 centroid"). The exact placement of 11-14 is not in the extracts: sources.md K1 grades it C.

### S3P-FU2 (follow-up rows of M1..M6, 2026-12-03)

Nine parity rows left partial by M1..M6 were closed or re-graded (no core change; every command is registered in its plugin, snapshot updated):

| Row | Result | Where |
| --- | ------ | ----- |
| S3P-HSP-04 designed supports | full: `place_designed_support` (goal post, T post, cantilever from a catalogue section; derived members, loads, check, BOM, drawing, clash bodies) and `remove_designed_support` | `systems/supports/designed/`, [systems 03 §7](../../systems/03-services-coordination/TECHNICAL_SPEC.md) |
| S3P-HVA-03 split / division | full: `split_duct_run`, `divide_duct_run` (automatic in-line transition), `set_duct_elbow_radius` and `route_duct` `elbowRadiusFactor` | `systems/hvac/route/`, [systems 01 §11](../../systems/01-hvac/TECHNICAL_SPEC.md) |
| S3P-ELE-08 cable markers | full: `place_cable_markers`, `remove_cable_markers`, `marker_schedule` (derived from the route, re-derived with it) | `systems/electrical/markers/` |
| S3P-ELE-07 + S3P-INT-08 | full: `import_electrical_reference`, `correlate_electrical`, `update_from_electrical_reference`, `import_instruments` | `systems/electrical/reference/`, [systems 02 §10](../../systems/02-electrical/TECHNICAL_SPEC.md) |
| S3P-SPC-01 spaces | full: `define_space_from_selection`, `define_space_along_path`; membership by exact convex pieces | `systems/spaces/` |
| S3P-CRD-05 grid table | full: `export_grid`, `import_grid` (CSV and XLSX) | `systems/coordinates/grids/` |
| S3P-CRD-06 relative entry | full (FU3): `relativeTo` for equipment placement, spaces, radial grids, `route_duct`, `route_containment` and every piping route / placement command (`route_pipe`, `add_branch`, `edit_route`, `add_tie_in_point`, `route_problem`, `auto_route_pipe`, `route_lines_order`, `auto_route_lines`). One entry: `resolveRelativeParams` resolves every relative point of a command's params to the frame it reads (per-line frames for auto-routing) before its own frame conversion; an unknown frame gives the command's frame code first (`RTE_FRAME_UNSUPPORTED`), an unresolvable target `RTE_RELATIVE_INVALID`; params without a relative point are untouched (golden and RTE plans byte-equal) | `systems/coordinates/relativeEntry.ts`, `plant/piping/commands/frameInputs.ts` |
| S3P-INT-01 Update from P&ID | full: `update_from_pid` (spec, line number, insulation, design conditions of routed lines; vessel design conditions; dry run; report of what could not be applied) | `plant/pid/link3d/updatePlan.ts` |
| S3P-PRJ-09 scale | full: measured and budgeted at 10^5 objects (`plant.scale.*`), measured end to end at 4 x 10^5 and 10^6 (load, `todo_list`, `run_interference_check`, `export_ifc` as a 920 MB file; below) | `server/tests/perf/plantScale*.ts` |
| S3P-CIV-03 material handling | full: `add_belt_conveyor`, `check_conveyor`, `conveyor_trajectory`, `add_transfer_chute` (plugin `materialHandling`, toolset `plant_equipment`; the priority WONT stays as data, the row was built at the owner's request) | `plant/materialHandling/` |

**Scale numbers (PRJ-09, container reference machine; `npm run perf`, `plant.scale.*`, PERF1 §3).** Synthetic plant of 100 000 building elements (50 000 steel members, 45 000 legacy pipes in 5 625 lines,
5 000 equipment boxes; 33 MB saved) plus 200 volume drawings:

| Path | 10^5 objects | 4 x 10^5 objects | Budget (10^5) |
| ---- | ------------ | ---------------- | ------------- |
| load (`deserializeDocument`) | 8.5-9.5 s | 41.6 s | 14 s |
| `todo_list` (cold) | 1.1-2.0 s (3.3-3.8 s with the 200 drawings) | 5.1 s | 3 s (5 s with drawings) |
| `run_interference_check` | 1.8-2.8 s | 14.2 s | 10 s |
| `export_ifc` | 2.0-2.3 s (1.6 M STEP entities) | 10.1 s | 4 s |
| `refresh_drawings` (200 drawings, cold) | 1.3-2.5 s | not measured | 3 s |

Paths that missed and were fixed: `run_interference_check` was 47.7 s at 20 000 objects (extrapolated minutes at 10^5): `zoneHits` scanned every tray / pipe for every equipment (now a BVH over their boxes through
the injected spatial index, 41 s -> 0.12 s) and `slabPenetrations` re-listed all elements per equipment (6 s -> 7 ms, the slab list is read once); `refresh_drawings` scanned every object per drawing (now `catalog.near(window)`,
a BVH over the object extents, same order). The remaining cost of the drawing paths is reading the object catalog of 10^5 objects (about 1.1 s). 10^6 objects: building the document and saving it fit; the first attempt aborted with `JavaScript heap out of memory` because the worker ran at the default heap (the perf config did not
apply `--max-old-space-size`; it does now: `LLULL_PERF_HEAP_MB`, with `--expose-gc` for the memory probe). **Memory profile** (`plantScaleMemory.gate.ts`, `gc()` before each reading): the loaded 10^5 plant holds 460 MiB = 4.8 KB per object
(budget `plant.scale.heap100k` 600 MiB). What it holds: 1.9 derived entities per object (190 000 for 100 000 objects: one mesh per member, two segment meshes and a joint per pipe), saved as 245 MB of JSON against 25 MB for the document
without them; about 70 % of the heap is the `positions` / `indices` number arrays of those display meshes (a member: 72 + 132 numbers, a pipe segment: 96 + 180, 8 bytes each in V8 without pointer compression). Waste fixed in domain-aec:
`prismMesh` / `loftMesh` / `sweepPolyline` returned push-grown arrays with up to 50 % spare capacity (`exactMesh` copies to exact size: -17 % heap per object in the same probe). What remains is the representation: `MeshData` is
`number[]` in `packages/core/src/model/types.ts` and the derived bodies are materialised for every element by the building restore on load (`restoreDerivedEntities` in `packages/core/src/commands/persistence/serialization.ts` calling the
building plugin); typed arrays (`Float32Array` / `Uint32Array`: about a quarter of the heap) or lazy derivation would be a core change and was not made. 10^6 objects hold 4.5 GB retained (measured, see the 10^6 run below); the run used a 12.5 GB heap (the transient parse of the saved text adds to the peak). 4 x 10^5 objects (default heap) loaded in 41.6 s.
`LLULL_SCALE_OBJECTS=1000000` repeats the measurement on a machine with the memory.

**10^6 objects, end to end (S3P-FU, 2026-12-03; 4 cores, 15 GB, no other process).** `cd server && LLULL_PERF_HEAP_MB=12500 LLULL_PERF_SEMI_MB=128 LLULL_SCALE_OBJECTS=1000000 LLULL_SCALE_DRAWINGS=0 npx vitest run --config vitest.perf.config.mts tests/perf/plantScale.gate.ts`
(about 8 minutes; not gated: the gate budgets are for 10^5, the numbers below are reported). `LLULL_PERF_SEMI_MB` is the V8 young generation (`--max-semi-space-size`): on a multi-GB heap a larger one cuts promotion and major collections (4 x 10^5 objects: load 33.7 -> 28.6 s, interference 20.2 -> 15.2 s, `export_ifc` 11.5 -> 9.2 s).

| Path | 10^5 | 2 x 10^5 | 4 x 10^5 | 10^6 (before) | 10^6 (now) |
| ---- | ---- | -------- | -------- | ------------- | ---------- |
| load (`deserializeDocument`) | 5.7-6.1 s | 13.7 s | 28.6 s | 135.6 s | 101.5 s |
| `todo_list` (cold) | 1.6 s | 4.6 s | 8.3 s | 36.6 s | 26.7 s |
| `run_interference_check` | 2.3 s | 7.2 s | 15.2 s | 161.7 s | 48.3 s |
| `export_ifc` | 2.3 s | 5.4 s | 9.2 s | RangeError "Invalid string length" | 27.2 s (920 MB file) |
| heap held by the loaded plant | 460 MiB | 1.55 GiB | 3.0 GiB | 4 564 MiB | 4 546 MiB (4 767 bytes / object) |

Fixed for 10^6: (1) `export_ifc` text over 400 million characters (V8's string limit is about 536 million; the 10^6 plant writes 920 million) is no longer built as one string: `buildIfc` writes it in chunks of 50 000 records through the host's existing
`ctx.exportFiles` sink (the one `export_3mf` toFile uses; the llull CLI and the desktop app provide it), the result carries `data.file = { path, bytes }` and `ifc: ''`, `--save` moves the file like any hosted export; without a sink the command is refused with
`EXPORT_SINK_UNAVAILABLE` instead of throwing. Output is byte-identical to the in-memory text for every document that fits (test `tests/unit/building/ifcLargeFile.test.ts` compares the chunked bytes with the string); no core type changed. (2) `externalClashes`
(the body x solid clash broad phase) swept along x: a plant has few x columns (400 here) and many objects per column, so the sweep was quadratic in the object count (62x for 10x objects); it now finds the candidate pairs with the BVH over the solids and over the bodies, tests the
same pairs in the same order (checked against the all-pairs definition on a random scene), and `findClashes` hands its own solid index over instead of building a second one: interference 161.7 -> 48.3 s at 10^6. (3) the loader's O(n^2) draw-order scan, the shared per-document catalogues and the removed per-outline WeakMaps (earlier S3P perf rounds) apply here too. What remains superlinear
(load 14x and interference 21x for 10x objects) is garbage collection on a 4.5 GB live heap (GC is 30-35 % of a 4 x 10^5 load profile) plus core validation of every derived mesh (`validateDocumentValues`, about 10 % of the load); both need the core mesh representation to change.

