# Systems 03 SVC — Validation pack (Services coordination and model management)

What this pack proves: the services coordination and model management module is **one implementation for every context** (SYS1). Every case is either a
closed form recomputed from graded rule sets, or a scenario plan in a named context; the generic-context contract
(`tests/unit/systems/genericContexts.test.ts`, **built**) fails if a requirement loses its context declaration, if the plans stop
covering the four context groups (building, industrial, infrastructure or marine, plant), if a rule-set value has no source or
grade, or if a closed form drifts from its second implementation.

## Files

| File | What |
| ---- | ---- |
| `data/rulesets/*.json` | engineering constants as data: value, unit, source id, grade, region, contexts, `required` for project values (SYS-4, TR-SVC-02) |
| `data/derive_expected.py` | closed forms computed from the rule sets (run with `python3 -I`); output committed as `data/expected_closed_forms.json` |
| `expected_results.json` | index of the cases |
| `plans/*.json` | one scenario plan per context (`context`, `region`, `unbuilt`, `validates`, `expected`) |
| `sources.md` | source ids with URLs and grades |

## Gate policy

Gated: closed forms, grade A values, spec budgets, the built contract. Not gated: grade B / C values (reported), project values
marked `required` (inputs, never defaults), anything requiring a licensed table (import-only, D9).

## Context plans

| Plan | Context | Region | Scenario | Validates |
| ---- | ------- | ------ | -------- | --------- |
| SC-SVC-01 | `office` | US | Office corridor ceiling: one P1000 trapeze (36 in) carrying two 300 lb pipes 9 in from each rod (13 366 psi, L/490, 3/8 in rods), ASCE 7-16 rooftop Fp… | VC-SVC-01, VC-SVC-04, VC-SVC-15, VC-SVC-16 |
| SC-SVC-02 | `data_centre` | US | Data hall: 480Y/277 V switchboard 1200 mm wide, 2286 mm high, exposed live front, wall behind (condition 2): working space 1.0 m deep x 1200 x 2286; a… | VC-SVC-08 |
| SC-SVC-03 | `industrial_hall` | EU | Factory: unsymmetric trapeze 900 mm carrying a 2.0 kN duct at 200 mm and a 1.0 kN tray at 600 mm (M 0.3778 kN m: MQ-41-L 0.959, P1000 0.661); DN50 wat… | VC-SVC-05, VC-SVC-06, VC-SVC-07 |
| SC-SVC-04 | `marine_offshore` | IEC | Ship: frames (700 mm spacing, aft perpendicular, X forward / Y port / Z up as parameters), decks and fire zones as spaces, A-60 deck transits for cabl… | VC-SVC-17 |
| SC-SVC-05 | `tunnel_rail` | EU | Tunnel: alignment frame from 2+000 at (1000, 2000), azimuth 60 deg: station 2+350, offset +3.5 -> (1304.859, 2171.969) and back; tunnel sections as sp… | VC-SVC-14 |
| SC-SVC-06 | `process_plant` | IEC | Plant: map conversion (E 500000, N 5700000, H 100, 30 deg) for the IFC handover, plant E / N / EL system, ISO 81346 and KKS tags parsed, AWP packages … | VC-SVC-10 |
| SC-SVC-07 | `all` | IEC | Not AEC: a gearbox assembly. Interference run 1 finds pairs a, b; a approved, b active; run 2 finds a, c: a approved, b resolved, c new; c resolved by… | VC-SVC-13, VC-SVC-18 |
| SC-SVC-08 | `office` | EU | Two drawing volumes over an office plant room with a pump, ducts and trays (multi-discipline view style); refresh after no change -> nothing out of da… | VC-SVC-19, VC-SVC-20 |

## Validation cases

| VC | Title | Proves | Contexts | Priority | Grade | Gating | Closed form | Plan | Status |
| -- | ----- | ------ | -------- | -------- | ----- | ------ | ----------- | ---- | ------ |
| VC-SVC-01 | ASCE 7-16 Fp with bounds (rooftop welded piping) | FR-SVC-12 | all | MUST | A | yes | VC-SVC-01 | plans/sc-svc-01-office-trapeze-firestop.json | unbuilt |
| VC-SVC-02 | Eurocode 8 Sa / Fa (formula grade B; identity at base) | FR-SVC-12 | all | SHOULD | B | no | VC-SVC-02 | — | unbuilt |
| VC-SVC-03 | Strut catalogue back-calculation and point-load rule | FR-SVC-08 | all | MUST | A | yes | VC-SVC-03 | — | unbuilt |
| VC-SVC-04 | Symmetric trapeze: stress, deflection, rods | FR-SVC-09, FR-SVC-11 | all | MUST | closed form | yes | VC-SVC-04 | plans/sc-svc-01-office-trapeze-firestop.json | unbuilt |
| VC-SVC-05 | Unsymmetric multi-service trapeze (SI) | FR-SVC-09, FR-SVC-11 | all | MUST | closed form | yes | VC-SVC-05 | plans/sc-svc-03-factory-multi-service-rack.json | unbuilt |
| VC-SVC-06 | Support count from span tables | FR-SVC-10 | all | MUST | A | yes | VC-SVC-06 | plans/sc-svc-03-factory-multi-service-rack.json | unbuilt |
| VC-SVC-07 | Hanger rod selection by load and size limit | FR-SVC-08, FR-SVC-11 | all | MUST | A | yes | VC-SVC-07 | plans/sc-svc-03-factory-multi-service-rack.json | unbuilt |
| VC-SVC-08 | NEC 110.26 working space | FR-SVC-05 | data_centre, office, industrial_hall, process_plant | MUST | A | yes | VC-SVC-08 | plans/sc-svc-02-data-hall-working-space.json | unbuilt |
| VC-SVC-09 | ISO 14644-1 class limits | FR-SVC-06 | laboratory_cleanroom, healthcare | SHOULD | A | yes | VC-SVC-09 | — | unbuilt |
| VC-SVC-10 | IfcMapConversion forward / inverse | FR-SVC-17 | all | MUST | closed form | yes | VC-SVC-10 | plans/sc-svc-06-plant-map-tags-workpacks.json | unbuilt |
| VC-SVC-11 | Egress widths from occupant load | FR-SVC-07 | office, healthcare, education, retail | COULD | A | yes | VC-SVC-11 | — | unbuilt |
| VC-SVC-12 | NFPA 13 brace counts on a main (grade B) | FR-SVC-12 | all | SHOULD | B | no | VC-SVC-12 | — | unbuilt |
| VC-SVC-13 | Interference status machine over three runs | FR-SVC-21, FR-SVC-22 | all | MUST | A | yes | VC-SVC-13 | plans/sc-svc-07-mechanical-assembly-coordination.json | unbuilt |
| VC-SVC-14 | Station / offset along an alignment and back | FR-SVC-17 | tunnel_rail | MUST | closed form | yes | VC-SVC-14 | plans/sc-svc-05-tunnel-chainage.json | unbuilt |
| VC-SVC-15 | Sleeve / opening sizes for pipe, duct and tray | FR-SVC-14, FR-SVC-15 | all | MUST | closed form | yes | VC-SVC-15 | plans/sc-svc-01-office-trapeze-firestop.json | unbuilt |
| VC-SVC-16 | Fire damper rating and EN classification strings | FR-SVC-16 | all | MUST | A | yes | VC-SVC-16 | plans/sc-svc-01-office-trapeze-firestop.json | unbuilt |
| VC-SVC-17 | Six AEC contexts through one command set; tags; work packages | FR-SVC-01, FR-SVC-03, FR-SVC-04, FR-SVC-13, FR-SVC-14, FR-SVC-18, FR-SVC-19, FR-SVC-20, FR-SVC-28, FR-SVC-30 | (plans) | MUST | closed form | yes | VC-SVC-17 | plans/sc-svc-04-ship-frames-compartments.json | unbuilt |
| VC-SVC-18 | Coordination on a mechanical assembly: status lock, To Do List, integrity, relationships | FR-SVC-21, FR-SVC-23, FR-SVC-24, FR-SVC-25, FR-SVC-29 | (plans) | MUST | closed form | yes | — | plans/sc-svc-07-mechanical-assembly-coordination.json | unbuilt |
| VC-SVC-19 | Drawings regenerate byte-identically; only the changed volume goes out of date | FR-SVC-26 | (plans) | MUST | closed form | yes | — | plans/sc-svc-08-volume-drawings-mirror.json | unbuilt |
| VC-SVC-20 | Mirror with reflected ports and handed parts | FR-SVC-27 | all | MUST | closed form | yes | VC-SVC-20 | plans/sc-svc-08-volume-drawings-mirror.json | unbuilt |
| VC-SVC-21 | Generic-context contract and rule-set schema | FR-SVC-01, FR-SVC-02, FR-SVC-30 | (plans) | MUST | closed form | yes | — | — | built |
