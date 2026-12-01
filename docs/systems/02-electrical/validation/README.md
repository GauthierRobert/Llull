# Systems 02 ELC — Validation pack (Electrical containment and cabling)

What this pack proves: the electrical containment and cabling module is **one implementation for every context** (SYS1). Every case is either a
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
| SC-ELC-01 | `office` | UK | UK office floor: 20 mm conduit with 2.5 mm2 cables (factor 460 / 43 -> 10 cables), 50 x 50 trunking (1037 / 12.6 -> 82), a 30 m lighting circuit at 16… | VC-ELC-02, VC-ELC-12, VC-ELC-13 |
| SC-ELC-02 | `data_centre` | US | Data hall overhead: tier 1 power ladder (lv_power), tier 2 data basket 300 x 100 (TIA-569): 169 Cat 6A at 25 % design, 339 at 50 % max; separation A =… | VC-ELC-11, VC-ELC-15, VC-ELC-17 |
| SC-ELC-03 | `industrial_hall` | US | Factory 12 in ladder tray: three >= 4/0 cables of 1.75 in leave 7.70 in2 for smaller cables (NEC 392.22(A)); 3/4 EMT drops to motors hold 16 x 12 AWG … | VC-ELC-05, VC-ELC-09, VC-ELC-10 |
| SC-ELC-04 | `tunnel_rail` | EU | Rail tunnel: wall ladders by chainage (station / offset frame), fire-safety circuits on a separate fire-rated ladder; a duct-bank pull of 30 m + 90 + … | VC-ELC-06 |
| SC-ELC-05 | `marine_offshore` | IEC | Ship cable trays with supports <= 2 m (marine rule set), a cable transit through an A-60 deck (pack 03 penetration), duplicated essential feeds on sep… | VC-ELC-18 |
| SC-ELC-06 | `substation_energy` | US | Substation feeder in a duct bank: adiabatic check 6 kA 0.1 s k 115 -> 25 mm2 minimum (16.5 mm2), B32 loop impedance 1.37 ohm; cover depth from the rul… | VC-ELC-03, VC-ELC-04 |
| SC-ELC-07 | `process_plant` | IEC | Plant cableway on a pipe rack with a barrier: lv_power and intrinsically_safe partitions; MCC-1 to PM-101 power cable routed 41500 mm (schedule 44.5 m… | VC-ELC-16, VC-ELC-19 |

## Validation cases

| VC | Title | Proves | Contexts | Priority | Grade | Gating | Closed form | Plan | Status |
| -- | ----- | ------ | -------- | -------- | ----- | ------ | ----------- | ---- | ------ |
| VC-ELC-01 | Three-phase voltage drop (IEC Annex G) | FR-ELC-10 | all | MUST | A | yes | VC-ELC-01 | — | unbuilt |
| VC-ELC-02 | Single-phase drop vs 3 % / 5 % limits | FR-ELC-10, FR-ELC-12 | all | MUST | A | yes | VC-ELC-02 | plans/sc-elc-01-office-uk-conduit.json | unbuilt |
| VC-ELC-03 | Adiabatic minimum size and selection | FR-ELC-10 | all | MUST | A | yes | VC-ELC-03 | plans/sc-elc-06-substation-duct-bank.json | unbuilt |
| VC-ELC-04 | Maximum earth-fault loop impedance (B32, Cmin) | FR-ELC-10 | all | MUST | A | yes | VC-ELC-04 | plans/sc-elc-06-substation-duct-bank.json | unbuilt |
| VC-ELC-05 | NEC conduit fill (3/4 EMT, 12 AWG THHN) | FR-ELC-06, FR-ELC-12, FR-ELC-17 | all | MUST | A | yes | VC-ELC-05 | plans/sc-elc-03-factory-nec-tray.json | unbuilt |
| VC-ELC-06 | Pulling tension both directions, sidewall pressure | FR-ELC-08 | all | MUST | closed form | yes | VC-ELC-06 | plans/sc-elc-04-tunnel-wall-ladders.json | unbuilt |
| VC-ELC-07 | Weight-correction factors and jam ratio warning | FR-ELC-08 | all | MUST | A | yes | VC-ELC-07 | — | unbuilt |
| VC-ELC-08 | Maximum pulling tension by conductor area (lb/cmil, N/mm2) | FR-ELC-08, FR-ELC-17 | all | MUST | A | yes | VC-ELC-08 | — | unbuilt |
| VC-ELC-09 | NEC 392.22(A) mixed tray fill | FR-ELC-06 | industrial_hall, process_plant | MUST | A | yes | VC-ELC-09 | plans/sc-elc-03-factory-nec-tray.json | unbuilt |
| VC-ELC-10 | Derated capacity It Ca Cg and IB <= In <= Iz | FR-ELC-10 | all | MUST | A | yes | VC-ELC-10 | plans/sc-elc-03-factory-nec-tray.json | unbuilt |
| VC-ELC-11 | TIA-569 pathway fill (25 % / 50 %) | FR-ELC-06 | data_centre, office | MUST | A | yes | VC-ELC-11 | plans/sc-elc-02-data-hall-tiers.json | unbuilt |
| VC-ELC-12 | UK cable-factor method (conduit, trunking) | FR-ELC-06 | office, residential | MUST | closed form | yes | VC-ELC-12 | plans/sc-elc-01-office-uk-conduit.json | unbuilt |
| VC-ELC-13 | Conduit bends between pull points (360 / 370 degrees) | FR-ELC-08, FR-ELC-12 | all | MUST | A | yes | VC-ELC-13 | plans/sc-elc-01-office-uk-conduit.json | unbuilt |
| VC-ELC-14 | NEC CM voltage drop (reported, grade B) | FR-ELC-10 | office, residential | SHOULD | B | no | VC-ELC-14 | — | unbuilt |
| VC-ELC-15 | Separation A = S x P and IS 50 mm | FR-ELC-03, FR-ELC-12 | data_centre, process_plant | MUST | B | no | VC-ELC-15 | plans/sc-elc-02-data-hall-tiers.json | unbuilt |
| VC-ELC-16 | Cable bend radius against containment bends (NEC 300.34) | FR-ELC-07, FR-ELC-12 | all | MUST | A | yes | VC-ELC-16 | plans/sc-elc-07-plant-cableway-is.json | unbuilt |
| VC-ELC-17 | Tray load per span vs NEMA VE 1 class | FR-ELC-01, FR-ELC-09 | data_centre, industrial_hall | SHOULD | A | yes | VC-ELC-17 | plans/sc-elc-02-data-hall-tiers.json | unbuilt |
| VC-ELC-18 | One command set designs seven contexts (plans SC-ELC-01..07) | FR-ELC-01, FR-ELC-02, FR-ELC-03, FR-ELC-15, FR-ELC-16, FR-ELC-18 | (plans) | MUST | closed form | yes | — | plans/sc-elc-05-ship-tray-transits.json | unbuilt |
| VC-ELC-19 | Cable routed through containment and drops; schedule; takeoff | FR-ELC-02, FR-ELC-04, FR-ELC-05, FR-ELC-11, FR-ELC-13 | all | MUST | closed form | yes | VC-ELC-19 | plans/sc-elc-07-plant-cableway-is.json | unbuilt |
| VC-ELC-20 | IFC carrier segments / fittings, cable segments, systems | FR-ELC-14 | (plans) | MUST | closed form | yes | — | — | unbuilt |
| VC-ELC-21 | Generic-context contract | FR-ELC-17, FR-ELC-18 | (plans) | MUST | closed form | yes | — | — | built |
