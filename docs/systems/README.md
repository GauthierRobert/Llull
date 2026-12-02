# Building services and model coordination — one design for every context

Status: specifications and validation packs written 2026-11-30; built so far (as gap 12 S3P-M1..M6): electrical ELC-M1 (02 §10), HVAC HVC-M1 + parts of M2 / M3 (01 §11), supports, spaces and local frames of SVC (03 §7), coordination (S3P TECHNICAL_SPEC §13). Decision: [SYS1](../decisions/SYS1-generic-building-services.md).
Origin: gap 12 S3P ([../plant/12-smart3d-parity/](../plant/12-smart3d-parity/)) found that llull lacks HVAC, electrical raceway,
designed supports, spaces, coordinate frames and model-coordination features. The owner asked that everything generic be designed
and researched for **every use case where it fits**, not for plants only. These packs replace the plant-only versions.

| #  | Pack                                                                       | Id  | Functional                                                  | Technical                                                   | Validation                                                    | VCs | Context plans |
| -- | -------------------------------------------------------------------------- | --- | ----------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- | --- | ------------- |
| 01 | Air distribution (HVAC): ducts, components, terminals, airflow bases, sizing, pressure drop, balancing, leakage, cascades, fans | HVC | [spec](01-hvac/FUNCTIONAL_SPEC.md) | [spec](01-hvac/TECHNICAL_SPEC.md) | [pack](01-hvac/validation/README.md) | 19 | 8 |
| 02 | Electrical containment and cabling: ladder / tray / basket / trunking / conduit / busway / duct banks, cables, fill, segregation, pulling, sizing checks | ELC | [spec](02-electrical/FUNCTIONAL_SPEC.md) | [spec](02-electrical/TECHNICAL_SPEC.md) | [pack](02-electrical/validation/README.md) | 21 | 7 |
| 03 | Services coordination and model management: design basis + rule sets, spaces, supports for every service, penetrations / firestops, frames, tagging, interference records, object status, To Do List, drawings, copy / mirror, work packages | SVC | [spec](03-services-coordination/FUNCTIONAL_SPEC.md) | [spec](03-services-coordination/TECHNICAL_SPEC.md) | [pack](03-services-coordination/validation/README.md) | 21 | 8 |

Research (every fact with URL and grade A / B / C; no page could be opened in full from the sandbox, so grades come from
agreeing search extracts): [research/hvac.md](research/hvac.md), [research/electrical.md](research/electrical.md),
[research/services_coordination.md](research/services_coordination.md). Market comparison of what "generic" means (Revit MEP,
MagiCAD, DDS-CAD, Stabicad, OpenBuildings / OpenPlant, AVEVA E3D, Smart 3D, CADMATIC, Plant 3D):
[research/services_coordination.md §7](research/services_coordination.md).

## 1. Design rules (SYS1)

1. **Contexts differ by data, never by command.** `set_design_basis { context, region, units, ruleSets }`; every limit and default
   comes from a rule set (`validation/data/rulesets/*.json`: value, unit, source id, grade, region, contexts, `required`).
2. **One slice, one placement**: `doc.systems.*`, plugins in `packages/domain-aec/src/systems/<area>/`; building, plant, civil and
   industrial read and extend them, never copy them.
3. **Anchoring** by level, absolute / named frame, ship frames or alignment station / offset.
4. **Spaces are the bridge**: rooms, plant areas, compartments, tunnel sections, zones and volumes are one object with purposes.
5. **Model coordination is not AEC-only**: interference records, object status, To Do List, drawings and copy / mirror work on
   any llull document (a gearbox too) — core / review extensions with plugin providers (SYS1 O1, owner decision).

## 2. Context × module matrix

Contexts (SYS-4): `office`, `residential`, `healthcare`, `laboratory_cleanroom`, `data_centre`, `education`, `retail`,
`commercial_kitchen`, `industrial_hall`, `process_plant`, `hazardous_area`, `car_park`, `tunnel_rail`, `substation_energy`,
`marine_offshore`. Context groups checked by the contract: **building** (office … car_park), **industrial** (industrial_hall),
**infrastructure or marine** (tunnel_rail, substation_energy, marine_offshore), **plant** (process_plant, hazardous_area).

| Context              | HVAC (01): airflow basis / special                     | Electrical (02): containment / rules                   | Services (03): spaces, supports, frames, special             | Plans                       |
| -------------------- | ------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------ | --------------------------- |
| office / education / retail | ASHRAE 62.1 / EN 16798-1, VAV, NR                | conduit, trunking, basket; NEC Ch.9 / BS 7671 factors   | rooms → spaces, trapezes, firestops, ASCE 7 / EC8, shared coords | SC-HVC-01, SC-ELC-01, SC-SVC-01, SC-SVC-08 |
| residential          | Approved Doc F extract rates, MVHR                     | conduit / trunking, cable factors                       | rooms, dwellings as spaces                                     | (VC-HVC-03 residential case) |
| healthcare           | ASHRAE 170 / HTM 03-01 ach, cascades, HEPA             | medical IT and safety routes, fire-alarm separation     | cascade zones, egress                                          | SC-HVC-02                    |
| laboratory_cleanroom | ISO 14644 / GMP cascades, UDAF                         | as building                                            | cleanroom class spaces                                         | SC-HVC-08                    |
| data_centre          | IT-load airflow, CRAH, containment                      | overhead ladder / basket, TIA-569 fill, busway, A = S × P | working space NEC 110.26, dense trapezes, white-space grids    | SC-HVC-03, SC-ELC-02, SC-SVC-02 |
| commercial_kitchen   | grease duct ≥ 2.54 m/s, fire-rated duct                 | as building                                            | fire compartments                                              | (VC-HVC-11)                  |
| industrial_hall      | LEV transport velocity (size down), make-up air          | NEMA VE 1 ladders, NEC 392, VFD separation              | multi-service racks, dust zones, crane keep-out                | SC-HVC-04, SC-ELC-03, SC-SVC-03 |
| car_park             | 6 / 10 ach, jet fans                                    | as building                                            | smoke zones                                                    | SC-HVC-05                    |
| tunnel_rail          | jet-fan thrust balance                                  | wall ladders, troughs, circuit integrity                | alignment station / offset frames, tunnel sections             | SC-ELC-04, SC-SVC-05         |
| substation_energy    | (heat removal)                                          | duct banks, trenches, adiabatic / Zs                    | cable trench spaces                                            | SC-ELC-06                    |
| marine_offshore      | ship accommodation, fire / gastight / blast dampers     | marine trays (supports ≤ 2 m), transits                 | ship frames, compartments, A-60 penetrations                   | SC-HVC-07, SC-ELC-05, SC-SVC-04 |
| process_plant / hazardous_area | pressurised rooms (NFPA 496 / IEC 60079-13), altitude | cableways, IS separation 50 mm, Ex routes              | plant frames, map conversion, hazardous zones, H&S, AWP        | SC-HVC-06, SC-ELC-07, SC-SVC-06 |
| any llull document   | —                                                       | —                                                      | interference records, status, To Do List, drawings, mirror     | SC-SVC-07 (mechanical)       |

## 3. Order and effort

```
SVC-M0 (owner: extension points) ─> SVC-M1 basis + spaces ─┬─> HVC-M1..M4 ──┐
                                                           ├─> ELC-M1..M4 ──┼─> SVC-M3 supports (needs services) ─> SVC-M4 penetrations
                                                           └─> SVC-M2 coordination (interference, status, To Do) ─> SVC-M6 drawings
SVC-M5 frames / tagging (independent) · SVC-M7 copy / mirror / packaging (last)
```

Effort: HVC ≈ 8 wk, ELC ≈ 8 wk, SVC ≈ 21 wk (one lane each; HVC and ELC can run in parallel after SVC-M1; W5 ≤ 3 lanes).
The shared linear-route kernel (TR-HVC-01) is the first step of HVC-M1 and also serves ELC-M1 and the existing piping.

## 4. How gap 12 uses these packs

Gap 12 S3P keeps its parity matrix; the rows it delegates (HVAC, electrical, supports, spaces, frames, penetrations, coordination)
now close with these packs' requirements and commands (its FUNCTIONAL_SPEC §5.15). Plant-specific extensions stay in plant:
Smart 3D mappings (gap 11), hazardous-area cable glands, H&S drawing styles, pipe-specific support components.
