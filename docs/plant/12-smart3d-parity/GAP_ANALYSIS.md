# Gap 12 S3P — llull plant / factory layer versus Hexagon Smart 3D: gap analysis

Baseline **2026-11-30** (llull `main` after PR #145) · Reference: Hexagon **Smart 3D** v13 / 13.1 / v14, renamed **Octave Forte 3D**
in March 2026 [B-S0a, A-E12] · Per-capability table: [PARITY_MATRIX.md](PARITY_MATRIX.md) (rendered from
[validation/data/parity_matrix.json](validation/data/parity_matrix.json)) · What to build: [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md),
[TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · How it is proven: [validation/README.md](validation/README.md).

## 1. Verdict

llull's plant layer matches Smart 3D on the **piping core** and goes beyond it in places, but Smart 3D is a **multi-discipline
model with model-management behaviour**, and llull covers fewer disciplines and less of that behaviour.

| Measure                                                | Value                                                    |
| ------------------------------------------------------ | -------------------------------------------------------- |
| Capabilities compared                                  | **149** in 16 Smart 3D task areas                        |
| In scope (product directive LC1 excludes 9)            | 140                                                      |
| Full / partial / absent                                | 59 / 34 / 47                                             |
| **Parity score** (full 1, partial ½, absent 0)         | **54 %**                                                 |
| After the 33 MUST items                                | 74 %                                                     |
| After every planned item (M1–M11)                      | 99 % (material handling stays out, WONT)                 |
| Claims run end to end today                            | 14 rows of plan SC-S3P-11 (9 matrix capabilities), 2 findings |

The score is computed by `tests/unit/plant/parity/smart3dParity.test.ts` from the JSON and re-rendered into PARITY_MATRIX.md;
the test fails if a cited command or test disappears, or if a command the matrix plans is built without re-grading the row.

## 2. Score by Smart 3D task

| Module | Smart 3D task                                           | In scope | Full | Partial | Absent | Score  | Main gap                                                                                    |
| ------ | ------------------------------------------------------- | -------- | ---- | ------- | ------ | ------ | ------------------------------------------------------------------------------------------- |
| PIP    | Piping                                                  | 23       | 18   | 3       | 2      | 85 %   | mitred turns, taps on fittings / vessels, laterals, insulation exclusion                    |
| REF    | Catalog / reference data                                | 8        | 4    | 4       | 0      | 75 %   | shared select lists, naming rules beyond tags, maintenance / operation aspects on parts     |
| PRJ    | Project administration                                  | 4        | 2    | 2       | 0      | 75 %   | (5 rows out of scope: database server, permissions, claims, workshare, backup)              |
| STR    | Structure (+ access)                                    | 17       | 9    | 4       | 4      | 65 %   | fireproofing, hole management, assembly connections / autoconnect, built-up members         |
| CPY    | Common editing                                          | 8        | 4    | 2       | 2      | 62 %   | copy / mirror of a plant set with relationships                                             |
| EQP    | Equipment                                               | 10       | 5    | 2       | 3      | 60 %   | equipment foundations, non-piping ports, air cooler / heater / compressor templates         |
| ICK    | Interference checking                                   | 6        | 2    | 3       | 1      | 58 %   | aspects Required / Optional, stored records with required action, local detect             |
| INT    | Integration                                             | 6        | 3    | 1       | 2      | 58 %   | update-from-P&ID, cable data, construction packages                                         |
| MDL    | To Do List, integrity, status                           | 7        | 3    | 1       | 3      | 50 %   | To Do List, database integrity, approval status with lock                                   |
| DRW    | Drawings and reports                                    | 11       | 3    | 5       | 3      | 50 %   | drawings by volume / query, view styles with label rules, out-of-date tracking; F-01 / F-02 |
| CRD    | Grids and coordinate systems                            | 6        | 1    | 3       | 2      | 42 %   | named plant coordinate systems, elevation planes, radial grids                              |
| HSP    | Hangers and supports                                    | 10       | 2    | 3       | 5      | 35 %   | catalogued assemblies, selection rules, capacity check, support drawings                    |
| CIV    | Civil, material handling                                | 3        | 1    | 0       | 2      | 33 %   | trenches (COULD); conveyors (WONT)                                                          |
| SPC    | Space management                                        | 6        | 1    | 1       | 4      | 25 %   | named spaces, drawing volumes, keep-out / escape, hazardous areas                           |
| ELE    | Electrical (cableway, tray, conduit, cables)            | 8        | 0    | 1       | 7      | 6 %    | everything but a plain tray: specs, fittings, conduit, cables, fill, segregation            |
| HVA    | HVAC                                                    | 7        | 0    | 0       | 7      | 0 %    | the whole discipline                                                                        |

## 3. What Smart 3D does, per area (summary of the research)

The research notes ([research/](research/)) hold every fact with its URL and grade. No Hexagon page could be opened in full from
the authoring sandbox; facts come from search extracts of docs.hexagonppm.com (A = two extracts agree, B = one, C = inferred).

- **Piping** [A-S1..S50, A-R3..R10]: pipe run → features (straight, turn, branch, end, run change, split, along-leg) → parts
  generated from the spec by short code + option code + NPD; Route Pipe from nozzle / point / tap / branch port; Insert Component,
  Insert Split (welded or takedown joint from split rules), Insert Tap; sloped legs against a run Minimum Slope with an
  "Invalid Slope Angle" To Do record; branch table (tee, reducing tee, lateral, olet, pad, half coupling); gasket / bolt
  selection filters; weld type rule; bend radius multiplier; valve operator data; insulation spec with exclusion rule;
  spools by rule. No automatic router was found in Smart 3D piping.
- **Hangers and supports** [A-H1..H16]: place by structure / point / reference; assemblies (beam clamp + rod + pipe clamp) and
  Data-Driven Assemblies (U / L / T / I / box frames, attachments by rule); an Assembly Selection Rule filters types by OD and
  distance to steel and swaps the type when inputs change; designed supports with their own steel; multi-route and combined
  pipe + tray supports; one drawing per support with embedded reports. No span-driven placement and no load-driven sizing found.
- **Equipment** [A-E1..E11]: catalogue (.NET symbol) equipment, designed equipment from shapes + nozzles, imported shapes;
  ports for piping, HVAC, cable tray, conduit and foundation; equipment foundations matched to the bolt-hole pattern.
- **Structure** [B-ST1..ST21, B-HM1]: member systems and parts, frame connections, assembly connections by rule (base plate,
  gusset, clip, splice, cutbacks), autoconnect, split by rule, built-up members, slabs, walls, openings, a separate Hole
  Management task for penetrations, stairs / ladders / handrails, fireproofing by rule (concrete, fibrous), a structural analysis
  model exported as CIS/2.
- **HVAC** [B-HV1..HV10]: duct runs (round, flat oval, rectangular) with spec, flow, insulation and maximum velocity; transitions,
  splits, divisions, inline and surface-mount components; sizing only through a Flow Calculator (equal friction, straight duct).
- **Electrical** [B-EL1..EL8]: cableway (space reservation), cable tray, duct bank and conduit routes from specs with fittings;
  barriers partition a tray (segregation by signal type and voltage grade); cables auto-routed by shortest path; fill
  calculation and max-fill check; cable schedule retrieved from Smart Electrical; cable markers.
- **Space management** [B-SM1..SM5]: volumes by points, selection or path; areas, zones, interference volumes, drawing volumes;
  hazardous-atmosphere classification; keep-out / evacuation interference zones.
- **Grids** [B-GR, B-CM-PP]: coordinate systems (E / N / EL or ship), elevation planes, grid planes, radial grids, XML / Excel
  exchange; PinPoint active coordinate system and relative entry.
- **Model integrity** [A-M1..M12, C-P1..P8]: To Do List (out of date, error, warning; update, synchronize); Database Integrity
  and Clean Database; object status Working → In Review → Rejected / Approved (approved objects cannot be updated or deleted);
  permission groups, claims, Global Workshare, backup / restore, Model Data Reuse.
- **Interference** [C-I1..I5]: Database Detect (server, continuous) and Local Detect; aspects physical / insulation / maintenance
  / operational set Required, Optional or Not checked; severities Severe, Clearance, Optional; Required Action (None = accepted)
  kept across re-checks.
- **Drawings and reports** [C-D1..D19]: drawings by query (one per object) and volume drawings; view styles of graphic, label
  and dimension rules; delivered styles (piping plan, equipment plan, structural framing plan, support side / end); refresh →
  out of date → batch update; composed drawings with key plans, section and detail views; Isogen isometrics with revision
  clouds; spreadsheet reports from templates.
- **Integration** [C-N1..N9]: SPF / SDx publish and retrieve; Correlate with Design Basis and Compare Design Basis (P&ID);
  Smart Electrical / Instrumentation cables; Smart Materials MTO; CAESAR II by PCF; SmartPlant Review; Smart Construction
  CWA / CWP / IWP; CloudWorx point-cloud clash.

## 4. Where llull is already at or beyond Smart 3D

| Capability                                                                         | llull                                                                               |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Spec-driven routing, fittings, flange sets, cut lengths                             | `route_pipe`, `insert_inline_component`, `add_branch`, `piping_takeoff` (02 RTE)    |
| Automatic pipe routing between ports, around insulated runs                        | `auto_route_pipe`, `auto_route_lines` (native `llull-compute route`); none in S3D   |
| Built-in pipe stress (B31.3 sustained / expansion / occasional, SIFs, springs)      | `analyze_pipe_stress`, `check_pipe_stress` (07 PST); S3D hands off to CAESAR II     |
| Vessel / tank code thickness, nozzle reinforcement, datasheets                      | `vessel_thickness`, `tank_shell_thickness`, `nozzle_reinforcement` (03 EQP)          |
| Steel design and footing design (EN 1993 / foundations)                            | `check_steel_members`, `design_portal_frames`, `design_footings`                     |
| Support placement by span with steel attach / re-attach                             | `add_pipe_support` spacing mode; not found in S3D                                    |
| Access reachability from grade                                                     | `check_reachability`, `access_graph` (06 STA)                                        |
| P&ID authoring with DEXPI 1.3 / 2.0 import / export and P&ID ↔ 3D check            | 04 PID                                                                              |
| Point-cloud registration, pipe / steel extraction, as-built clash                  | 10 SCN                                                                              |
| Replayable, deterministic model history and an agent-drivable CLI                   | feature history (L8), `llull` CLI, `build_project` plans                             |

## 5. Findings from running the claims (plan SC-S3P-11)

Running plan [`plans/sc-s3p-11-parity-claims-built.json`](validation/plans/sc-s3p-11-parity-claims-built.json) through
`build_project` (the `llull run` path) confirmed 14 checks on 9 capabilities graded `full` (spec elbows and flange sets, run follows a moved nozzle,
stretch of the parallel leg only, line edit re-derivation, nozzle schedule, clash run) and found two gaps that the matrix now
grades `partial` (S3P-DRW-10, closed by FR-S3P-45):

| Id   | Observed (2026-11-30)                                                                                                                | Smart 3D behaviour                                 | Pinned by                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------- |
| F-01 | `plant_report kind=line_list` returns **0 rows** for a routed line until the line is assigned as a plant object (`assign_plant_object`) | reports run over every pipeline of the model       | SC-S3P-11 step 11 (`finding: F-01`)            |
| F-02 | `plant_report kind=nozzle_schedule` row of `P-101:N2` has `line: null` although `100-P-1001-CS150` is created `from: "P-101:N2"` and routed from it | nozzle trim reports name the connected line        | SC-S3P-11 step 12 (`finding: F-02`)            |

Both rows fail as soon as the behaviour changes, so the fix and the re-grade land together (S3P-M1).

## 6. Out of scope (9 rows, priority WONT)

Multi-user database, permission groups, claims, Global Workshare, backup / restore server tooling, SDx / SPF publish, SmartPlant
Review / web viewer, continuous server-side interference detection, molded forms. Each is excluded by the product directive
**LC1** (local-first, one document, one writer, no server or cloud) or is not a process-plant capability; the matrix states the
replacement (single-writer guards, file handover, local check after each command, llull review tools). Material handling
(conveyors, chutes) is in scope but WONT for now.

## 7. Recommended order

**Revised 2026-11-30 (SYS1):** HVAC, electrical, supports, spaces, frames, penetrations and the coordination features are designed once for every context in [`docs/systems/`](../../systems/README.md) (packs 01 HVC, 02 ELC, 03 SVC, each validated in building, industrial, infrastructure / marine and plant contexts). The steps below keep their order; steps 2–6 are now delivered by those packs' milestones (SVC-M1..M7, HVC-M1..M4, ELC-M1..M4).

1. **S3P-M1** — F-01 / F-02, To Do List, integrity check, object status guard (cheap, cross-cutting, MUST).
2. **S3P-M2** — interference aspects and stored records (turns the existing clash check into Smart 3D-style coordination).
3. **S3P-M3 / M4** — the two missing disciplines: electrical raceway, then HVAC, on a shared linear-route kernel factored out
   of piping.
4. **S3P-M5** — designed supports (the weakest module after the disciplines).
5. **S3P-M6 / M7** — spaces and coordinate systems, then volume drawings (drawings depend on drawing volumes).
6. **S3P-M8..M11** — equipment foundations / templates, fireproofing / penetrations / connections, copy / mirror, the COULD items.

Effort ≈ 38 lane-weeks (TECHNICAL_SPEC §10.2); M1–M3 can run in parallel lanes (W5).

## 8. Method and limits

- The capability list was built from three research threads (piping / supports / equipment / reference data; structure / HVAC
  / electrical / space / grids / common; drawings / interference / project / integration / releases) and the existing gap-11
  research. Every row cites its extract ids.
- llull's side was taken from the live registry (`llull list`, `llull describe`, 1 245 commands) and the test tree; every
  `full` or `partial` row names commands and tests that the contract test re-checks.
- Grades: a row takes the lowest grade it relies on. Smart 3D facts never gate a validation case; they decide only what is
  compared. A Smart 3D behaviour graded C (e.g. what happens to a run when a nozzle moves) is marked in the row.
- Limits: no Hexagon page read in full; delivered catalogue contents (equipment types, support assemblies, view styles) and v14
  Update 5+ features are partly unknown; the score weighs every capability equally (it is a coverage measure, not a market
  weighting).
