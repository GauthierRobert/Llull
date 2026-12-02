# Systems 01 HVC — Validation pack (Air distribution (HVAC))

What this pack proves: the air distribution (hvac) module is **one implementation for every context** (SYS1). Every case is either a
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
| SC-HVC-01 | `office` | EU | Open-plan office floor (EN 16798-1 cat II): two rooms from add_room become spaces; terminal flows from occupancy; supply main 1.0 m3/s sized by equal … | VC-HVC-03, VC-HVC-04, VC-HVC-05, VC-HVC-06, VC-HVC-14, VC-HVC-18 |
| SC-HVC-02 | `healthcare` | UK | Operating theatre 6 x 5 x 3 m at 22 ach (HTM 03-01), anteroom positive, corridor neutral, AIIR negative at -2.5 Pa with 12 ach: room balance reproduce… | VC-HVC-08 |
| SC-HVC-03 | `data_centre` | US | Data hall row of 10 racks at 5 kW, delta T 20 F: 790 cfm per rack (3.16 W / dT), CRAH supply sized by velocity; N+1 CRAH count; units entered in cfm a… | VC-HVC-07 |
| SC-HVC-04 | `industrial_hall` | EU | Welding-fume LEV branch 0.5 m3/s at a minimum transport velocity of 18 m/s: transport sizing rounds DOWN to 160 mm (24.9 m/s); comfort equal friction … | VC-HVC-10 |
| SC-HVC-05 | `car_park` | UK | Car park 50 x 50 x 2.6 m (6500 m3): 6 ach normal (10.8333 m3/s) and 10 ach fire (18.0556 m3/s); jet-fan count ceil(9000 / (1200 x 0.8)) = 10.… | VC-HVC-11, VC-HVC-15 |
| SC-HVC-06 | `process_plant` | IEC | Analyser house at 1500 m altitude: air density 1.0048 kg/m3 (84.556 kPa) used in every pressure drop; pressurised room >= 25 Pa (NFPA 496 rule set, gr… | VC-HVC-12 |
| SC-HVC-07 | `marine_offshore` | IEC | Ship accommodation supply anchored in ship frames (frame 40..60, 700 mm spacing): the duct crosses an A-60 bulkhead space boundary at frame 50; check_… | VC-HVC-16, VC-HVC-17 |
| SC-HVC-08 | `laboratory_cleanroom` | EU | GMP suite grade B / C / D / corridor at 30 / 20 / 10 / 0 Pa (10 Pa steps), UDAF 4 m2 at 0.45 m/s = 1.8 m3/s.… | VC-HVC-09 |

## Validation cases

| VC | Title | Proves | Contexts | Priority | Grade | Gating | Closed form | Plan | Status |
| -- | ----- | ------ | -------- | -------- | ----- | ------ | ----------- | ---- | ------ |
| VC-HVC-01 | Equivalent diameters (Huebscher, Heyt-Diaz) and aspect-ratio finding | FR-HVC-01, FR-HVC-06, FR-HVC-12 | all | MUST | A | yes | VC-HVC-01 | — | unbuilt |
| VC-HVC-02 | Altshul-Tsal within 1.6 % of Colebrook; gradient; velocity pressure | FR-HVC-07 | all | MUST | closed form | yes | VC-HVC-02 | — | unbuilt |
| VC-HVC-03 | Equal-friction sizing to EN 1506 sizes (office main, residential branch, hospital riser) | FR-HVC-06 | office, residential, healthcare | MUST | closed form | yes | VC-HVC-03 | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-04 | Index run pressure drop with spec fitting losses and branch balancing damper | FR-HVC-01, FR-HVC-07, FR-HVC-08 | all | MUST | closed form | yes | VC-HVC-04 | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-05 | Leakage classes A-D at 400 Pa and SMACNA CL at 4 in w.g. | FR-HVC-10 | all | MUST | A | yes | VC-HVC-05 | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-06 | Outdoor air: ASHRAE 62.1 (SI and IP) and EN 16798-1 cat II | FR-HVC-05, FR-HVC-16 | office, education, retail | MUST | A | yes | VC-HVC-06 | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-07 | Sensible airflow from load and data-centre IT airflow | FR-HVC-05 | office, data_centre | MUST | A | yes | VC-HVC-07 | plans/sc-hvc-03-data-hall.json | unbuilt |
| VC-HVC-08 | Operating theatre air changes (US / UK), AIIR, cascade signs | FR-HVC-05, FR-HVC-11 | healthcare | MUST | A | yes | VC-HVC-08 | plans/sc-hvc-02-hospital-theatre-cascade.json | unbuilt |
| VC-HVC-09 | GMP cascade 10 Pa steps and UDAF flow | FR-HVC-11 | laboratory_cleanroom | MUST | A | yes | VC-HVC-09 | plans/sc-hvc-08-gmp-cleanroom.json | unbuilt |
| VC-HVC-10 | LEV transport velocity: size DOWN, finding when below | FR-HVC-06, FR-HVC-12 | industrial_hall | MUST | closed form | yes | VC-HVC-10 | plans/sc-hvc-04-lev-welding-hall.json | unbuilt |
| VC-HVC-11 | Grease-duct floor and car-park air changes; unit identities | FR-HVC-05, FR-HVC-16 | commercial_kitchen, car_park | MUST | A | yes | VC-HVC-11 | plans/sc-hvc-05-car-park-jet-fans.json | unbuilt |
| VC-HVC-12 | Altitude: pressure and density at 1500 m used in the flow engine | FR-HVC-07 | process_plant, all | MUST | A | yes | VC-HVC-12 | plans/sc-hvc-06-analyser-house-1500m.json | unbuilt |
| VC-HVC-13 | Fan affinity laws and operating point on K Q2 | FR-HVC-09 | all | SHOULD | A | yes | VC-HVC-13 | — | unbuilt |
| VC-HVC-14 | Sheet-metal takeoff (rect, round, flat oval) | FR-HVC-13 | all | MUST | closed form | yes | VC-HVC-14 | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-15 | Jet-fan count from thrust balance | FR-HVC-15 | car_park, tunnel_rail | COULD | closed form | yes | VC-HVC-15 | plans/sc-hvc-05-car-park-jet-fans.json | unbuilt |
| VC-HVC-16 | One command set designs eight contexts (plans SC-HVC-01..08) | FR-HVC-01, FR-HVC-02, FR-HVC-03, FR-HVC-17 | (plans) | MUST | closed form | yes | — | plans/sc-hvc-07-ship-accommodation.json | unbuilt |
| VC-HVC-17 | Fire damper required at a fire-compartment crossing; components carry loss models | FR-HVC-04, FR-HVC-12 | marine_offshore, office, healthcare | MUST | closed form | yes | — | plans/sc-hvc-07-ship-accommodation.json | unbuilt |
| VC-HVC-18 | IFC classes, predefined types and SOURCE / SINK ports | FR-HVC-14 | (plans) | MUST | closed form | yes | — | plans/sc-hvc-01-office-floor.json | unbuilt |
| VC-HVC-19 | Generic-context contract: FR context cells, plan contexts, rule sets with source and grade | FR-HVC-16, FR-HVC-17 | (plans) | MUST | closed form | yes | — | — | built |
