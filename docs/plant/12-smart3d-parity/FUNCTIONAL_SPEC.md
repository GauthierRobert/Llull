# Gap 12 S3P — Smart 3D capability parity: functional specification

Gap id: **S3P** · Status: specification (no implementation) · Written 2026-11-30 · Companions:
[GAP_ANALYSIS.md](GAP_ANALYSIS.md) (the evaluation) · [PARITY_MATRIX.md](PARITY_MATRIX.md) (rendered, per capability) ·
[TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · Validation: [validation/README.md](validation/README.md) · Sources:
[validation/sources.md](validation/sources.md) · Research notes: [research/](research/) · Agent-first rules:
[../../aerospace/AGENT_FIRST.md](../../aerospace/AGENT_FIRST.md) (`AF-nn`).

## 1. Summary

Gaps 01–10 brought llull's plant layer to the level of AutoCAD Plant 3D on piping, equipment, P&ID, isometrics, stress,
plant data, structures/access, review and point clouds. Gap 11 (S3D) makes llull's files land in Hexagon Smart 3D. This gap
asks the other question: **what does a Smart 3D designer do every day that llull cannot do at all, or only in part?**

The evaluation ([GAP_ANALYSIS.md](GAP_ANALYSIS.md), 120 capabilities in 16 modules, each backed by commands and tests that a
contract test re-checks against the live registry) finds three kinds of gap:

1. **Disciplines llull does not have**: HVAC ducting (absent), electrical raceway beyond a plain tray (no cableway spec, fittings,
   conduit or cables), designed hangers and supports (llull has four simple support types), space management volumes,
   fireproofing, equipment foundations and the remaining equipment types (air coolers, fired heaters, compressors, filters).
2. **Model-management behaviour** that Smart 3D builds into every object: an approval status per object (Working, In Review,
   Rejected, Approved) that locks approved objects, a To Do List and a database integrity check, persistent interference
   records with aspects and a required action, mirror / copy that keeps relationships and maps specs, named coordinate systems.
3. **Deliverable automation**: drawings by volume or by query with view styles, label and dimension rules, out-of-date
   tracking and batch update, key plans and support drawings.

What llull deliberately does not copy (out of scope, product directive LC1): the multi-user database server, permission groups
enforced across users, Global Workshare replication, SDx / SPF publishing, the web viewer and SaaS hosting, and the .NET API
(replaced by the `llull` CLI and plugins). Marine molded forms are outside the plant scope.

## 2. Plant context and value

| Who                                         | Today in llull                                                                     | What they need from this gap                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| EPC multi-discipline design team            | piping, equipment, steel, access, P&ID; HVAC and electrical done in another tool   | HVAC ducts, cable trays with fittings, conduit and cables in the same model and clash run      |
| Pipe support engineer                       | `add_pipe_support` (shoe / hanger / guide / anchor), spring hangers in stress      | catalogued support assemblies picked by rule, loads checked against capacity, support drawings |
| Lead designer / design coordinator          | read-only `check_*` commands, BCF issues                                           | one To Do List, object approval and locking, interference records that keep their decision     |
| Drawing office                              | piping GA, plan / elevation sheets, isometrics                                     | volume drawings for all disciplines with label rules, refreshed when the model changes         |
| Layout engineer / safety engineer           | equipment clearance, bundle pull, access reachability                              | maintenance / escape / hazardous-area volumes and checks, named plant coordinate systems        |
| Civil / structural engineer                 | steel, footings, base plates                                                       | equipment foundations with anchor bolt patterns, fireproofing quantities, penetrations         |
| Construction planner                        | quantity takeoffs per document                                                     | construction work packages (CWA / CWP / IWP) with quantities                                    |

## 3. Personas and user stories

| Persona                | Role                                                       | Uses                                                                       |
| ---------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Operator (primary)** | AI agent with the `llull` CLI (`--doc` or `--app`)         | plans (`llull run plan.json`), every command below, `--save`               |
| **Owner**              | asks for a result in plain language                        | reads the To Do List, opens drawings                                       |
| **Qualified reviewer** | lead discipline engineer (piping, HVAC, electrical, civil) | sets objects to Approved, decides interference actions, signs deliverables |

User stories (each maps to FRs in §5):

- US-01 As an operator I route a rectangular supply duct from an air-handling unit outlet to three diffusers and get every elbow,
  transition and take-off from the HVAC spec, a sized duct and the pressure drop of the critical path (FR-S3P-01..05).
- US-02 As an operator I route a ladder cable tray network with fittings, a conduit drop to a motor, and route three cables
  through it; I get fill per segment, a cable schedule with lengths and a refusal when a power cable shares a tray with
  instrumentation (FR-S3P-06..09).
- US-03 As a support engineer I let llull place supports on a line by rule, each one a catalogued assembly (clamp, rod, beam
  attachment), check its load against the component capacity and print one drawing per support (FR-S3P-10..13).
- US-04 As a layout engineer I place an air cooler and a compressor with their nozzles, put both on foundations with anchor
  bolts, and attach maintenance and escape volumes that the clash run respects (FR-S3P-14..16, 22..24).
- US-05 As a design coordinator I open one To Do List that shows every inconsistent object of every discipline, approve the
  objects that are done (they lock), and keep interference decisions across re-runs (FR-S3P-27..34).
- US-06 As a drawing office I define a drawing volume per area, generate plan drawings for piping, equipment and steel with
  labels and dimensions to the grid, and see which drawings are out of date after a change (FR-S3P-35..39).
- US-07 As an operator I mirror pump P-101 with its suction and discharge lines to make P-102, with tags renamed and the
  eccentric reducer flat side reflected (FR-S3P-40, 41).

## 4. Scope

In scope (this gap): FR-S3P-01..49 below. Each is a new command or an extension of an existing one, in a plant plugin
(`packages/domain-aec/src/plant/<area>/`, rule D2 of [../README.md](../README.md)).

Out of scope, with the reason (rows `out_of_scope` of the matrix):

| Smart 3D capability                                              | Why not                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Multi-user model database, concurrent editing, claims            | LC1: local-first; one document, one writer. Live sync of the desktop app covers one user.    |
| Permission groups enforced between users                         | LC1; replaced by discipline ownership as data + guards (FR-S3P-31), single writer           |
| Global Workshare (host / satellite replication, consolidate)     | LC1: no server, no replication                                                              |
| SPF / SDx publish and retrieve, web viewer, SaaS                 | LC1: no cloud host; interop by files (gap 11)                                               |
| .NET API, custom commands, .NET symbols                          | the `llull` CLI, plans and plugins are the API (L1, L10)                                    |
| Marine / molded forms, hull structure                            | not a process-plant capability                                                              |
| Smart Electrical / Smart Instrumentation / Smart Materials apps  | separate products; llull reads their lists as CSV (FR-S3P-08) and writes MTO (exists)        |

## 5. Functional requirements

Priorities: MUST (parity blocker for an EPC unit), SHOULD (expected by a Smart 3D user), COULD (useful, later).

### 5.1 HVAC (module HVA)

| Id        | Requirement                                                                                                                                                                                                                                                                                  | Priority |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-01 | An HVAC spec (imported or created) lists, per shape (rectangular, round, flat-oval), the sizes, the gauge / wall by size, the fitting types (radius and mitred elbows with or without vanes, transitions, tees, wyes, take-offs, end caps) with their loss coefficients, and the materials. | MUST     |
| FR-S3P-02 | Route a duct from an equipment HVAC port, a terminal or a free point by compass legs (as `route_pipe`): every turn, size change and branch gets the spec fitting; the run keeps its ports and connectivity; open ends are reported.                                                          | MUST     |
| FR-S3P-03 | Insert inline HVAC components (volume, fire and smoke dampers, silencers, VAV boxes, filters, coils) and place terminals (grilles, diffusers) with a design flow each.                                                                                                                         | MUST     |
| FR-S3P-04 | Size ducts by equal friction or by velocity limit from the terminal flows (flows summed upstream), round to spec sizes, and report the pressure drop of every path (Darcy–Weisbach with Altshul–Tsal friction and the spec loss coefficients) and the critical path.                         | MUST     |
| FR-S3P-05 | HVAC takeoff (sheet-metal area by gauge, length per size, fitting and component counts), a `check_hvac` with stable codes, HVAC in clash checks, and IFC export as `IfcDuctSegment` / `IfcDuctFitting` / `IfcDamper` / `IfcAirTerminal` with ports.                                     | SHOULD   |

### 5.2 Electrical raceway and cables (module ELE)

| Id        | Requirement                                                                                                                                                                                                                                                                                         | Priority |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-06 | A cableway spec (tray type ladder / ventilated / solid / wire mesh, widths, side heights, material, fittings: horizontal and vertical bends with radius, tees, crosses, reducers) and tray routing with automatic fittings, tiers, and a segregation class per tray (power HV / LV, control, instrumentation, communication). | MUST     |
| FR-S3P-07 | Conduit routing from a spec (trade sizes, inner diameters, bend radius), with pull points, and a check that the sum of bends between pull points stays within the spec limit (default 360 degrees).                                                                                       | SHOULD   |
| FR-S3P-08 | Cables (from a cable list CSV or created) with OD, minimum bend factor, segregation class and two equipment ends; route each through the raceway network (shortest path over trays and conduits that accept its class); cable schedule with routed length + termination allowance. | MUST     |
| FR-S3P-09 | Raceway checks: tray fill against a project limit, conduit fill against the NEC Chapter 9 Table 1 limits (53 % / 31 % / 40 %), cable bend radius against tray bend radius, segregation violations, unrouted cables; takeoff and IFC (`IfcCableCarrierSegment`, `IfcCableCarrierFitting`, `IfcCableSegment`). | MUST     |

### 5.3 Hangers and supports (module HSP)

| Id        | Requirement                                                                                                                                                                                                                                                                                 | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-10 | A support catalogue: components (pipe clamps, U-bolts, shoes, guides, wear pads, trunnions, dummy legs, rods, turnbuckles, beam clamps, spring cans from `import_spring_table`) with dimensions by pipe size and rated load, and support assembly templates (ordered components + port rules). | MUST     |
| FR-S3P-11 | Place a support assembly on a run at a point: the pipe part is sized from the pipe OD (insulation aware), the structure part attaches to the nearest steel (as `add_pipe_support`), the connecting part (rod, leg) is sized to fit; rule-based selection picks the assembly by DN, insulation, temperature and restraint type, and `add_pipe_support` types map onto default assemblies. | MUST     |
| FR-S3P-12 | Support loads from the weight of the tributary spans (pipe, contents, insulation) or from a stress result (07 PST `record_pipe_stress_results`), and a capacity check of every component (utilisation, refusal code when over).                                                            | MUST     |
| FR-S3P-13 | Support deliverables: a BOM per support and per line, and a support drawing per support (side and end views, components, dimensions to steel and pipe centreline, mark).                                                                                                                  | SHOULD   |

### 5.4 Equipment completions (module EQP)

| Id        | Requirement                                                                                                                                                                                                                                       | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-14 | Parametric templates for the remaining common types: air-cooled exchanger (bays, headers, fans, plenums), fired heater (box and cylindrical, stack), centrifugal and reciprocating compressor with driver on a skid, filter / strainer vessel, and a generic skid. Same rules as 03 EQP (tag, nozzles as ports, weights, datasheet). | SHOULD   |
| FR-S3P-15 | Equipment foundations: block, pedestal and octagonal foundations under an equipment, sized from its footprint with an edge distance, anchor bolt pattern from the equipment base, grout, a mass-ratio check for rotating equipment (project default 3), concrete takeoff and loads to `check_foundations`. | MUST     |
| FR-S3P-16 | Equipment from an imported shape (STEP / mesh body) with nozzles and other ports (HVAC, cable, conduit, foundation) placed by `{ position, direction }`, so vendor equipment takes part in routing, clash, reports and IFC.                                                                     | SHOULD   |

### 5.5 Structure completions (module STR)

| Id        | Requirement                                                                                                                                                                                                                                       | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-17 | Fireproofing on steel members and equipment skirts / legs: box encasement or contour (spray), thickness, rating, a height zone from grade; area, volume and added mass in the takeoff and in member self-weight.                                  | SHOULD   |
| FR-S3P-18 | Penetrations: where a run, duct or tray crosses a slab, wall or grating, create an opening or a sleeve sized from the outside diameter (insulation aware) plus clearance, linked to the crossing object (moves and resizes with it); report unopened crossings. | MUST     |
| FR-S3P-19 | Export the structural analysis model (nodes, members, sections, releases, supports, load cases) in a documented text format for an external analysis program.                                                                                    | COULD    |
| FR-S3P-48 | Steel connections by rule: frame connections with offsets at member ends, autoconnect by tolerance, assembly connections (shear clip angle, fin plate, gusset, splice) with cutbacks / copes, member split at nodes, and built-up (plate) members as a later step. | SHOULD   |

### 5.6 Piping completions (module PIP)

| Id        | Requirement                                                                                                                                                                                                                                       | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-20 | Mitred bends from the spec (number of mitre joints, effective radius): segment lengths, weld count, PCF and isometric output; flagged for a qualified reviewer as pressure design of mitres is code-specific and import-only.                     | SHOULD   |
| FR-S3P-21 | Branch and tap completions: a tap (drain, vent, instrument) on a pipe, a fitting, a valve body or a vessel shell with its own end type that can start a run; laterals (45 degree branches) and reinforcing pads / half couplings as branch-table results.                                                                    | SHOULD   |

### 5.7 Space management (module SPC)

| Id        | Requirement                                                                                                                                                                                                                                     | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-22 | Named spaces of kinds area, zone, drawing volume, keep-out, maintenance, escape, operation, lifting and hazardous area, as boxes or extruded polygons, in a hierarchy; a query lists the objects in a space by rule (centroid inside, any overlap, fully inside). | MUST     |
| FR-S3P-23 | Spaces attached to an object (maintenance volume of a valve operator or pump, escape route of a platform) follow it, and take part in the interference check as the maintenance / operational aspect.                                                | SHOULD   |
| FR-S3P-24 | Hazardous areas (zone 0 / 1 / 2, gas group, temperature class) and a check that equipment and instruments inside carry a suitable rating, as findings with stable codes.                                                                          | COULD    |

### 5.8 Grids and coordinate systems (module CRD)

| Id        | Requirement                                                                                                                                                                                                       | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-25 | Named plant coordinate systems (origin, rotation about Z, axis names such as E / N / EL), any command result or report can give positions in one of them, and positions can be entered in one of them.            | MUST     |
| FR-S3P-26 | Elevation planes and radial grids (a centre, angles, radii) next to the existing rectangular grid; snapping and placement by grid intersection.                                                                    | SHOULD   |

### 5.9 Model integrity, status and relationships (module MDL)

| Id        | Requirement                                                                                                                                                                                                                                                       | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-27 | One plant To Do List: every finding of every plant check (piping, equipment, data, P&ID ↔ 3D, access, supports, raceway, HVAC, interference) with object, code, severity, a state (error, inconsistent, out of date, warning) and the command that fixes it.          | MUST     |
| FR-S3P-28 | A plant integrity check: dangling references (a run end on a deleted nozzle, a support on a deleted member, a tag in the registry with no object), orphan derived parts, duplicate tags, replay determinism; a repair command that only removes or re-links with a report. | MUST     |
| FR-S3P-29 | A relationship report: for an object, what it depends on and what depends on it (nozzle → run → supports → member → footing; spec → line; drawing volume → drawings), so the operator knows what a change will move.                                             | SHOULD   |
| FR-S3P-30 | An approval status per plant object (Working, In Review, Rejected, Approved): only Working objects are edited; In Review, Rejected and Approved refuse every mutating command with a stable code; only the reviewer role sets or clears Approved, with a reason.    | MUST     |
| FR-S3P-31 | Discipline ownership as document data (piping, HVAC, electrical, structure, equipment): a command run with an active discipline refuses to edit an object owned by another discipline unless forced with a reason (single writer, LC1).                            | COULD    |

### 5.10 Interference management (module ICK)

| Id        | Requirement                                                                                                                                                                                                                                                       | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-32 | Aspects per object (physical, insulation, maintenance, operational) with a project setting Required / Optional / Not checked per aspect; severity Severe (required vs required), Clearance (with a clearance distance), Optional; one record per object pair at the highest severity. | MUST     |
| FR-S3P-33 | A stored interference run: records with stable ids (pair + aspect), a required action (undefined, edit, none = accepted) with reason and author; re-runs keep the decision when the pair still interferes, mark records resolved when it no longer does, add new ones. | MUST     |
| FR-S3P-34 | A local check after an edit: re-check only the objects a command affected and their neighbours (BVH), and report new interferences in the command result.                                                                                                       | SHOULD   |

### 5.11 Drawings (module DRW)

| Id        | Requirement                                                                                                                                                                                                                                                       | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-35 | View styles: per object class a graphic rule (single / double line, hidden, centre line, colour), a label rule (template over object properties, e.g. `{lineNumber}`, `EL {cl}`, `{tag}`) and a dimension rule (to grid lines, to equipment centres, elevations).    | MUST     |
| FR-S3P-36 | Drawings by volume and by query: a drawing per drawing volume (or per object returned by a query, e.g. one per pump) with plan / section / elevation views of every discipline in the volume, labels and dimensions from the view style, a border and title block.  | MUST     |
| FR-S3P-37 | Out-of-date tracking: each drawing stores the hash of what it drew; a refresh lists the drawings whose content changed; update regenerates them and marks changed regions with a revision cloud; unchanged drawings stay byte-identical.                       | MUST     |
| FR-S3P-38 | Composed sheets: key plan of the drawing volumes, section and detail views from a cutting plane, embedded report tables (BOM, nozzle schedule).                                                                                                                 | SHOULD   |
| FR-S3P-39 | Delivered view styles: piping plan, equipment arrangement, structural framing plan, HVAC plan, cable tray plan, support side / end view.                                                                                                                         | SHOULD   |

### 5.12 Copy, mirror and reuse (module CPY)

| Id        | Requirement                                                                                                                                                                                                                                                       | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-40 | Copy a set of plant objects (equipment with nozzles, the runs between them, supports, platforms) with an offset / rotation, keeping the relationships inside the set, renaming tags and line numbers by a rule, and leaving connections to objects outside the set open (reported). | MUST     |
| FR-S3P-41 | Mirror the same set across a plane: positions and directions reflected, handed parts swapped (eccentric reducer flat side, valve operator side, nozzle orientation), an optional spec map, a report of objects that cannot be mirrored (non-symmetric vendor body). | SHOULD   |

### 5.13 Construction packaging and reference data (modules CWP, REF)

| Id        | Requirement                                                                                                                                                                                                                                       | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-42 | Construction work areas and packages (CWA / CWP / IWP) as document data: objects assigned by space, system or list; quantities per package (pipe length and welds, steel mass, concrete volume, cable length) and a check that every object is in exactly one IWP. | COULD    |
| FR-S3P-43 | Naming rules per object class (equipment, line, support, duct, tray, cable, drawing), applied on creation and on copy, with a bulk rename that reports collisions.                                                                                 | SHOULD   |
| FR-S3P-44 | Select lists (codelists) as project data that properties of plant classes reference (fluid codes, insulation purposes, support types, required actions), imported from CSV and validated on assignment.                                          | SHOULD   |
| FR-S3P-49 | Trenches: a path with a cross-section type, start and end invert elevations, curved segments, cover and concrete quantities, and clash participation.                                                                                                     | COULD    |

### 5.14 Cross-cutting (all modules)

| Id        | Requirement                                                                                                                                                                                       | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| FR-S3P-45 | Every new object kind is reachable from `plant_report`, `check_clashes`, `export_ifc`, `render_view`, the colour-by-rule profiles and the plant data classes (no discipline is a silo).           | MUST     |
| FR-S3P-46 | Every new command follows AF rules: stable error codes, `data` results, determinism, purity, a `--doc` CLI path; agents can drive a whole unit (pipes, ducts, trays, supports) from one plan.     | MUST     |
| FR-S3P-47 | The parity matrix stays true: a contract test fails when a cited command disappears, when a planned command is built without the row being re-graded, or when an FR loses its validation case. | MUST     |

### 5.15 Delegation to the generic systems packs (decision SYS1, 2026-11-30)

The owner asked that everything generic be designed for every context, not for plants only. These requirements are therefore
**realised by** the domain-neutral packs in [`docs/systems/`](../../systems/README.md); the plant requirement stays as the parity
acceptance (a Smart 3D user's need), the generic requirement carries the design, contexts and validation. The parity matrix closes
each delegated row with both ids, and `smart3dParity.test.ts` resolves them in either spec.

| Plant requirement | Realised by (generic) | Pack |
| ----------------- | --------------------- | ---- |
| FR-S3P-01 | FR-HVC-01 | 01 HVC |
| FR-S3P-02 | FR-HVC-03 | 01 HVC |
| FR-S3P-03 | FR-HVC-04 | 01 HVC |
| FR-S3P-04 | FR-HVC-05..07 | 01 HVC |
| FR-S3P-05 | FR-HVC-12..14 | 01 HVC |
| FR-S3P-06 | FR-ELC-01..03 | 02 ELC |
| FR-S3P-07 | FR-ELC-01, 08 | 02 ELC |
| FR-S3P-08 | FR-ELC-04, 05, 11 | 02 ELC |
| FR-S3P-09 | FR-ELC-06, 07, 12 | 02 ELC |
| FR-S3P-10 | FR-SVC-08, 09 | 03 SVC |
| FR-S3P-11 | FR-SVC-09, 10 | 03 SVC |
| FR-S3P-12 | FR-SVC-11 | 03 SVC |
| FR-S3P-13 | FR-SVC-13 | 03 SVC |
| FR-S3P-18 | FR-SVC-14..16 | 03 SVC |
| FR-S3P-22 | FR-SVC-03, 04 | 03 SVC |
| FR-S3P-23 | FR-SVC-04 | 03 SVC |
| FR-S3P-24 | FR-SVC-06 | 03 SVC |
| FR-S3P-25 | FR-SVC-17 | 03 SVC |
| FR-S3P-26 | FR-SVC-18 | 03 SVC |
| FR-S3P-27 | FR-SVC-24 | 03 SVC |
| FR-S3P-28 | FR-SVC-25 | 03 SVC |
| FR-S3P-29 | FR-SVC-29 | 03 SVC |
| FR-S3P-30 | FR-SVC-23 | 03 SVC |
| FR-S3P-31 | FR-SVC-23 | 03 SVC |
| FR-S3P-32 | FR-SVC-21 | 03 SVC |
| FR-S3P-33 | FR-SVC-22 | 03 SVC |
| FR-S3P-34 | FR-SVC-21 | 03 SVC |
| FR-S3P-35 | FR-SVC-26 | 03 SVC |
| FR-S3P-36 | FR-SVC-26 | 03 SVC |
| FR-S3P-37 | FR-SVC-26 | 03 SVC |
| FR-S3P-38 | FR-SVC-26 | 03 SVC |
| FR-S3P-39 | FR-SVC-26 | 03 SVC |
| FR-S3P-40 | FR-SVC-27 | 03 SVC |
| FR-S3P-41 | FR-SVC-27 | 03 SVC |
| FR-S3P-42 | FR-SVC-28 | 03 SVC |
| FR-S3P-43 | FR-SVC-19 | 03 SVC |

Not delegated (plant-specific): FR-S3P-14..17, 19..21, 44..49 (equipment templates and foundations, fireproofing, analysis export, mitre bends, taps, select lists, steel connections, trench) and the cross-cutting FR-S3P-45..47.

## 6. Workflows

### 6.1 CLI (primary, complete)

```bash
# HVAC: spec, route, size, check
llull exec import_hvac_spec spec=@hvac_spec_galv.json
llull exec route_duct @supply_main.json            # from AHU-101:SA1 by compass legs
llull exec size_ducts system=SA-1 method=equal_friction targetPaPerM=1.0
llull exec hvac_pressure_drop system=SA-1          # data.paths[], data.criticalPath
# Raceway: trays, conduit, cables
llull exec import_containment_spec spec=@tray_spec.json
llull exec route_containment @tray_main.json
llull exec import_cable_list file=@cables.csv
llull exec route_cables all=true
llull exec check_electrical
# Supports by rule, then the drawings of a volume
llull exec place_supports line=100-P-1001-CS150 ruleSet=default
llull exec define_space kind=drawing_volume name=AREA-100 min=[0,0,0] max=[30000,20000,15000]
llull exec create_volume_drawings volume=AREA-100 viewStyle=piping_plan
llull exec todo_list
```

### 6.2 Toolsets

New toolsets: `hvac`, `raceway`, `supports`, `spaces`, `plant_model` (to-do list, integrity, status, relationships, copy /
mirror, coordinate systems), `plant_drawings`. Interference management joins `review`.

### 6.3 UI (review)

The desktop app shows the To Do List as a panel (rows → select the object), object status as a badge in the properties
panel, spaces as translucent volumes toggled per kind, interference records in the existing review issue list.

## 7. Acceptance criteria

| Id     | Criterion                                                                                                                                        | VCs                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| AC-01  | Duct equivalent diameters, gradients, sizing and run pressure drop equal the closed forms within 1e-3 relative.                                 | VC-S3P-01..05          |
| AC-02  | Conduit and tray fill, bend radius and 360-degree rules give the closed-form value and the stated code.                                          | VC-S3P-06..09          |
| AC-03  | Support load, rod length, trunnion moment and capacity utilisation equal the closed forms; one drawing per support.                              | VC-S3P-10..14          |
| AC-04  | Foundation, fireproofing, sleeve and mitre quantities equal the closed forms.                                                                    | VC-S3P-15..19, 23      |
| AC-05  | Approved objects refuse edits with the stated code and an unchanged document; the To Do List equals the sum of the check findings.              | VC-S3P-24..27          |
| AC-06  | Interference decisions survive a re-run; a moved object resolves its record.                                                                      | VC-S3P-28..30          |
| AC-07  | Drawings regenerate byte-identically when nothing changed and only the drawings of a changed volume go out of date.                              | VC-S3P-31..33          |
| AC-08  | Mirror / copy give the closed-form positions, directions and tags.                                                                               | VC-S3P-21, 34          |
| AC-09  | The parity matrix contract test is green, no planned command is silently built, and the built claims plan SC-S3P-11 passes.                      | VC-S3P-40, 44          |

## 8. Target behaviour (what Smart 3D does)

Summarised per module in [GAP_ANALYSIS.md](GAP_ANALYSIS.md) §3 with source ids; the research notes in [research/](research/)
hold every fact with its URL and grade. Hexagon's documentation host could not be read in full from the authoring sandbox
(network policy); facts come from search extracts of docs.hexagonppm.com and secondary sources and are graded A only when two
independent extracts agree. No functional requirement copies a Smart 3D behaviour that is only grade C; those are open
questions (§11).

## 9. KPIs

| KPI                                                                       | Target                       |
| ------------------------------------------------------------------------- | ---------------------------- |
| Parity score (PARITY_MATRIX.md, in-scope rows; baseline 54 %)            | ≥ 74 % after MUST items, ≥ 95 % after S3P-M11 |
| Disciplines in one clash run (pipe, duct, tray, conduit, steel, equipment) | 6 of 6                       |
| Drawings regenerated unchanged when the model did not change              | 100 % byte-identical         |
| To Do List completeness (rows = sum of check findings)                    | exact                        |

## 10. Risks and assumptions

- HVAC and raceway engineering values (loss coefficients, gauges, fill limits other than NEC Table 1) are project data, never
  defaulted silently; a missing value is a refusal or an `unverified` flag (rule D9 of [../README.md](../README.md)).
- NEC is a US code; IEC 61537 / IEC 61386 projects set their own fill limits (project setting, no default claim).
- Object status adds a guard to many commands; it must reuse the derivation-guard path of `execute` (L5), not one check per
  command.
- Drawings by volume can be heavy; the budget (TECHNICAL_SPEC §9) follows PERF1.

## 11. Open questions (OQ-S3P-nn)

| Id        | Question                                                                                                                  | Default until answered                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| OQ-S3P-01 | Smart 3D sizes ducts only with a Flow Calculator (equal friction, straight duct; grade A, B-HV4). Is network sizing wanted? | yes: llull sizes the network (beyond parity) |
| OQ-S3P-02 | Exact delivered list of Smart 3D H&S assemblies and their naming                                                          | llull's own catalogue, mapped by gap 11    |
| OQ-S3P-03 | Should object status live in the PLM plugin (`set_lifecycle_state`) or in the plant data plugin?                          | plant data, reusing the PLM guard pattern  |
| OQ-S3P-04 | Hazardous-area rating rules: IEC 60079-10-1 zones only, or NEC 500/505 classes too?                                       | IEC zones; NEC as a later option           |

## 12. References

[GAP_ANALYSIS.md](GAP_ANALYSIS.md) · [validation/sources.md](validation/sources.md) · [research/](research/) · gap 11
[../11-smart3d-interop/FUNCTIONAL_SPEC.md](../11-smart3d-interop/FUNCTIONAL_SPEC.md) (file routes into Smart 3D).
