# Systems 03 SVC — Services coordination and model management for every context: functional specification

Gap id: **SVC** · Status: specification (no implementation) · Written 2026-11-30 · Decision: [SYS1](../../decisions/SYS1-generic-building-services.md) ·
Companions: [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · [validation/README.md](validation/README.md) · Research:
[../research/services_coordination.md](../research/services_coordination.md) · Origin: gap 12 S3P FR-S3P-10..13, 18, 22..37, 40..44
(plant parity), widened by the owner to every context.

## 1. Summary

Everything that is neither "a pipe", "a duct" nor "a cable" but that every multi-discipline model needs, in one place:

1. a **design basis** that selects context, region, units and rule sets for all disciplines (SYS1 SYS-4);
2. **spaces** — rooms, zones, fire compartments, HVAC zones, cleanroom classes, hazardous areas, ship compartments, tunnel
   sections, drawing volumes, maintenance / escape / keep-out / working-space volumes — one object with purposes;
3. **supports for every service** — pipe, duct, tray, conduit, multi-service trapezes — from catalogued components, sized by
   span tables and beam / rod checks, with seismic bracing;
4. **penetrations and fire-stopping** for every service through every fire-rated or structural element;
5. **coordinate frames** — plant E / N / EL, building shared coordinates and map conversion, ship frames, tunnel chainage;
6. **classification and naming** — one tagging engine for ISO / IEC 81346, KKS, plant line numbers, building room / system
   codes, with Uniclass / OmniClass classification and identification colours;
7. **coordination** — interference records with aspects and a status workflow, object status with ISO 19650 states and locking,
   a To Do List, integrity, rule-driven drawings that know when they are out of date, copy / mirror with relationships, and
   work packaging (CWA / CWP / IWP).

Items 3–5 serve every AEC context; items 6–7 serve every llull document (a machine assembly also needs interference records,
approval status and a To Do List), so they are specified as core / review extensions with plugin providers (SYS-8).

## 2. Contexts

| Context group                      | What this pack must handle                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buildings (office, healthcare, education, retail, residential) | rooms → spaces, fire compartments, HVAC zones; trapezes and MEP hangers; firestops UL 1479 / EN 1366-3; ASCE 7 / EC8 bracing; shared coordinates; ISO 19650 status |
| Data centres                       | hot / cold aisle zones, white-space grids, dense multi-tier trapezes, NEC 110.26 working space in front of boards                                               |
| Industrial halls / factories        | process areas, crane zones (keep-out), heavy multi-service racks, dust hazardous zones (Zone 20–22)                                                              |
| Tunnels / rail / infrastructure    | station / offset (chainage) frames, tunnel sections as spaces, fire-rated penetrations, AWP packaging                                                             |
| Marine / offshore                  | ship frames (frame number, X / Y / Z conventions per project), compartments and fire zones (A-60), transits, gastight boundaries                                  |
| Process plants                     | plant coordinates, areas / units, hazardous zones (gas / dust), maintenance and escape volumes, H&S assemblies, Smart 3D parity (gap 12)                         |
| Every llull document (incl. mechanical) | interference records, approval status, To Do List, drawings by query, copy / mirror                                                                       |

## 3. Functional requirements

| Id        | Requirement                                                                                                                                                                                                                                                       | Contexts | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------- |
| FR-SVC-01 | **Design basis**: `context`, `region`, `units`, active rule sets (with versions), project values for every `required` rule value; every check result names the rule set and value used.                                                                          | all | MUST |
| FR-SVC-02 | **Rule sets as data**: import / list / diff / approve JSON rule sets (value + unit + source + grade + region + contexts); paywalled values import-only; an unapproved or missing required value is a finding, never a silent default.                        | all | MUST |
| FR-SVC-03 | **Spaces**: box, extruded polygon or from a building room / slab / walls; parent hierarchy (site / building / level / area / unit, ship / deck / fire zone / compartment, tunnel / section); purposes (occupancy, thermal / HVAC zone, ventilation, fire compartment with rating, hazardous zone, cleanroom class, drawing volume, maintenance, escape, keep-out, working space, reservation). | all | MUST |
| FR-SVC-04 | **Membership** by rule (centroid, overlap, inside) and **attached spaces** that follow an object (valve operator, pump pull-out, panel working space); spaces take part in interference as the maintenance / operational aspect.                                | all | MUST |
| FR-SVC-05 | **Working space generation**: in front of electrical equipment by NEC 110.26 (depth by voltage-to-ground and condition, width ≥ max(762 mm, equipment), height ≥ max(2.0 m, equipment)) or the regional rule set; checked against everything else.             | all | MUST |
| FR-SVC-06 | **Hazardous areas** (gas Zone 0 / 1 / 2, dust Zone 20 / 21 / 22, NEC Class / Division mapping) and **cleanroom classes** (ISO 14644-1 Cn = 10^N (0.1 / D)^2.08) as space purposes with checks (equipment / cable Ex attributes, measured counts).            | process_plant, hazardous_area, industrial_hall, laboratory_cleanroom, healthcare | SHOULD |
| FR-SVC-07 | **Egress screening**: required widths from occupant load and the rule set (IBC 0.3 / 0.2 in per occupant; ADB rule) on escape spaces, and obstruction findings.                                                                                                 | office, healthcare, education, retail, residential, data_centre, industrial_hall, tunnel_rail | COULD |
| FR-SVC-08 | **Support catalogue** for every service: strut channels (section properties, allowable stress or permissible moment), rods (load at temperature, size limits), beam clamps, pipe clamps / shoes / guides / U-bolts, duct straps and hangers, tray brackets, trunnions, dummy legs, spring cans, anchors (load inputs). | all | MUST |
| FR-SVC-09 | **Assemblies**: single-service hangers and **multi-service trapezes / racks** carrying any mix of pipes, ducts, trays and conduits, with tiers; assembly templates with slots and rules.                                                                       | all | MUST |
| FR-SVC-10 | **Placement**: along a run at the span of the rule set (pipe: B31.1 / MSS SP-58 / EN 13480 tables; duct: SMACNA / DW/144 spacing; tray: IEC 61537 / NEMA VE 1 span; marine ≤ 2 m), at fittings and concentrated loads, by point, by structure; supports follow their services and steel. | all | MUST |
| FR-SVC-11 | **Checks**: trapeze bending (reactions, M, σ = M / S or M ≤ M_perm, deflection L / δ), rod tension and size, clamp / component capacity, anchor loads (as reactions for an external anchor tool), utilisation with stable codes.                                 | all | MUST |
| FR-SVC-12 | **Seismic bracing** of non-structural components: ASCE 7 (edition parameter; 7-16 Fp with bounds), Eurocode 8 Fa, NFPA 13 brace spacing; brace placement and forces.                                                                                         | all | SHOULD |
| FR-SVC-13 | **Support deliverables**: one drawing per support / trapeze (views, components, dimensions to steel and service centrelines), BOM per support and per area, IFC `IfcElementAssembly`.                                                                         | all | SHOULD |
| FR-SVC-14 | **Penetration detection**: every crossing of any service (pipe, duct, tray, conduit, busway, cable bundle) with a wall, slab, deck, bulkhead or member, flagged by the host's fire rating (from spaces / element data) and structural role.                     | all | MUST |
| FR-SVC-15 | **Openings, sleeves, provisions**: provision-for-void requests (proxy objects with status requested / approved / rejected / built, exportable as BCF / IFC proxies), openings and sleeves sized from service OD + insulation + annulus, linked to service and host (follow, resize, report orphans). | all | MUST |
| FR-SVC-16 | **Fire-stopping**: firestop system assignment with rating (EN 13501-2 EI tt + pipe-end code U/U…C/C; UL 1479 F / T / L / W), check rating ≥ host rating, fire damper required where ducts cross fire compartments (IBC 717 / EN 15650 classes, link to FR-HVC-12). | all | MUST |
| FR-SVC-17 | **Coordinate frames**: named systems (origin, rotation, axis names), building shared coordinates and IFC map conversion (Eastings, Northings, height, XAxisAbscissa / Ordinate, scale), ship frames (frame spacing table, axis directions as parameters), station / offset along an alignment. Entry and report in any frame. | all | MUST |
| FR-SVC-18 | **Elevation planes, radial grids**, grid import / export (CSV / XLSX), placement by grid intersection.                                                                                                                                                           | all | SHOULD |
| FR-SVC-19 | **Tagging engine**: grammars over ordered segments (ISO / IEC 81346 aspects `=` `-` `+` `%` and class letters, KKS levels, plant line numbers, room numbers, cable / support / duct tags), parse + format + validate + renumber, used by every discipline.     | all | MUST |
| FR-SVC-20 | **Classification and identification**: Uniclass 2015 / OmniClass / IFC system types per object and system; identification colour schemes (ASME A13.1, BS 1710, DIN 2403) applied through the display plugin.                                                   | all | SHOULD |
| FR-SVC-21 | **Interference records** for every document: tests (hard, hard-conservative, clearance with distance, duplicates), aspects per object (physical, insulation, maintenance, operational) set Required / Optional / Off, severities, one record per pair at the highest severity, grouping. | all incl. mechanical | MUST |
| FR-SVC-22 | **Interference status machine**: New → Active / Reviewed → Approved (kept) / Resolved; re-run: not found → Resolved, found again after Resolved → New, Approved persists; reason and author on Approved.                                                       | all incl. mechanical | MUST |
| FR-SVC-23 | **Object status**: ISO 19650 CDE states (WIP, Shared, Published, Archived) and suitability codes (S0–S4, S6, S7, A1…, B1…, CR) per object or set; Published / approved objects refuse edits (guard) until revised.                                             | all incl. mechanical | MUST |
| FR-SVC-24 | **To Do List**: every finding of every installed checker (plugin providers) with state (error, inconsistent, out of date, warning), object and fix command; deterministic.                                                                                      | all incl. mechanical | MUST |
| FR-SVC-25 | **Integrity**: dangling references, orphans, duplicate tags, replay difference; repair with a report.                                                                                                                                                            | all incl. mechanical | MUST |
| FR-SVC-26 | **Drawings by volume and by query** with view styles (graphic, label, dimension rules per object class), out-of-date tracking (content hash), batch update with revision clouds, key plans, embedded schedules; delivered styles per discipline (piping, HVAC, electrical containment, equipment, steel framing, support side / end, reflected ceiling for services). | all incl. mechanical | MUST |
| FR-SVC-27 | **Copy and mirror with relationships** for any object set, mirror behaviour per kind (mirror, rotate, copy, replace with handed part), renaming by tagging grammar, open connections reported.                                                                   | all incl. mechanical | SHOULD |
| FR-SVC-28 | **Work packaging**: CWA / CWP / EWP / IWP (AWP), membership by space / system / list, quantities per package, one IWP per installable object.                                                                                                                  | all | COULD |
| FR-SVC-29 | **Relationship report**: parents and children of an object across disciplines (service → support → steel → footing; space → terminals; drawing volume → drawings).                                                                                             | all incl. mechanical | SHOULD |
| FR-SVC-30 | **Plant parity**: Smart 3D H&S, Space Management, Grids, Hole Management, interference checking, status, To Do List, drawings, copy / mirror (gap 12) are covered by FR-SVC-03..29.                                                                              | process_plant | MUST |

## 4. Acceptance criteria

| Id    | Criterion                                                                                                   | VCs              |
| ----- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| AC-01 | Seismic forces, strut and trapeze checks, rod selection and support counts equal the closed forms.          | VC-SVC-01..07    |
| AC-02 | Working space, cleanroom limits and egress widths equal the closed forms.                                    | VC-SVC-08, 09, 11 |
| AC-03 | Map conversion and station / offset transforms round-trip and equal the closed forms.                        | VC-SVC-10, 14    |
| AC-04 | Interference state machine, bracing counts, sleeve / annulus sizes and fire damper ratings.                  | VC-SVC-12, 13, 15, 16 |
| AC-05 | One command set handles an office, a data hall, a factory, a ship, a tunnel and a plant (context plans), and the coordination features work on a mechanical assembly. | VC-SVC-17..20 |

## 5. Risks and open questions

Paywalled tables (SMACNA, DW/144, MSS SP-58 Table 4, EN 1998-1 Table 4.4, EN 50174-2) are import-only. Ship axis conventions
differ by tool (research §5): the frame is a parameter, never assumed. The core extension points (To Do providers, aspects,
status guard) need the owner (SYS1 O1).

| Id        | Question                                                      | Default                                       |
| --------- | ------------------------------------------------------------- | --------------------------------------------- |
| OQ-SVC-01 | ISO 19650 states only, or also the S3D Working / In Review / Rejected / Approved set? | ISO 19650 states + suitability; S3D names mapped in gap 11 |
| OQ-SVC-02 | ASCE 7-22 Fp form in V1?                                      | edition parameter; 7-16 first (worked example available) |
