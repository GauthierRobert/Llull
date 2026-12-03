# Demo: cane sugar factory (diffuser extraction, evaporation, boiling house)

A plant-scale example built only with registered commands. It is a demonstration, not a design: sizes, pressures, loads and
layout are assumptions of the author, and every result llull reports stays "review required".

## Files

| File                                            | What it builds                                                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plant-1-equipment-steel.plan.json`             | Stage 1: catalogue and specs, equipment, structures, platforms, machinery detail (764 plan steps)                                                                              |
| `plant-1b-conveyors.plan.json`                  | Stage 1b, applied on the stage 1 document: the seven belt conveyors in detail (341 plan steps)                                                                                 |
| `plant-2-piping-pid.plan.json`                  | Stage 2, applied on the stage 1b document: routed piping, supports, stress model, P&IDs (470 plan steps)                                                                       |
| `plant-3-classification.plan.json`              | Stage 3, applied on the stage 2 document: plant hierarchy, classes and tags of the 46 equipment items (IFC4X3 classes)                                                         |
| `plant-4-utilities.plan.json`                   | Stage 4: cooling water, condensate and boiler feed water, liming and sulphitation; piping, supports, 3 P&IDs (336 steps)                                                       |
| `plant-5-buildings-access.plan.json`            | Stage 5: substation and control room, workshop hall, ladders and roof landings, spiral stair, cable trays (113 steps)                                                          |
| `plant-6-site-civil.plan.json`                  | Stage 6: site context and CRS, survey surface, plant platform earthworks, roads, storm drainage, gate house (41 steps)                                                         |
| `plant-7-review-deliverables.plan.json`         | Stage 7: service colours, pipe markers, stress model, isometrics, cameras, viewpoints, review issues, deliverables (51 steps)                                                  |
| `plant-8-finishes-site.plan.json`               | Stage 8: finishes (appearance rules), boiling-house cladding, site dressing, transformer yard, office, warehouse (170 steps)                                                   |
| `plant-9-integrity.plan.json`                   | Stage 9: E-301 platform headroom, gated ladder exits, end guard-rails, exhaust condensate return `CD-8001`, every line classified (169 steps)                                  |
| `plant-10-boiler-detail.plan.json`              | Stage 10: bagasse boiler `B-801` in detail: galleries, stair tower, drum fittings, firing front, hot air duct, ash conveyor, stack (373 steps)                                 |
| `plant-11-turbine-house.plan.json`              | Stage 11: turbine house over `TG-801` (portal frames, 20 t crane, open-sided cladding) and the turbo-alternator auxiliaries (120 steps)                                        |
| `plant-12-cooling-tower-transformers.plan.json` | Stage 12: cooling tower `CT-901` and the transformer yard in detail (195 steps)                                                                                                |
| `plant-13-visual-design.plan.json`              | Stage 13: presentation finish with the RV tools: textured materials, tree belts, emissive lights, sky, hero cameras, motion (169 steps)                                        |
| `plant-14-cane-preparation.plan.json`           | Stage 14: cane knife sets with rotors and hoods, chain-slat feed tables, plated shredder chutes (166 steps)                                                                    |
| `plant-15-machinery-detail.plan.json`           | Stage 15: shredder, dewatering mills, diffuser shafts and lifting drum, sulphur burner, filters, bagasse feeders, gate house (256 steps)                                       |
| `plant-16-dryer-elevator-casings.plan.json`     | Stage 16: sugar dryer, bucket elevator and boiler casings in detail (118 steps)                                                                                                |
| `plant-17-remaining-blocks.plan.json`           | Stage 17: diffuser hood and hydraulic drive, clarifier, cane trucks, weighbridge, warehouse, gearboxes (188 steps)                                                             |
| `plant-18-foundations-steel.plan.json`          | Stage 18 (S3P): 50 equipment foundations (pump blocks, tank and skirt octagons, pan pedestals, heater blocks), 1,282 steel connections by rule, HEA600 fireproofing (52 steps) |
| `plant-19-electrical.plan.json`                 | Stage 19 (S3P): tagged MCC / switchgear / UPS / DCS and E-house, containment spec, trays converted and routed, 24 cables (1,246 m), firestopped wall openings (30 steps)       |
| `plant-20-hvac.plan.json`                       | Stage 20 (S3P): substation AHU and battery-room extract fan, duct spec, SA-1 / EA-1 routed and sized, diffusers, fire damper, slab openings (23 steps)                         |
| `plant-21-spaces.plan.json`                     | Stage 21 (S3P): elevation planes, 8 areas, 5 drawing volumes, battery-room Zone 2 spaces, Ex rating, operation and escape spaces (25 steps)                                    |
| `plant-22-drawings.plan.json`                   | Stage 22 (S3P): label rules, GA view style, one A1 plan + section sheet per drawing volume with report tables, key plan (5 steps)                                              |
| `plant-23-plant-data-s3d.plan.json`             | Stage 23 (S3P): area A10 and project classes for the new equipment, Smart 3D profile and the nine mapping tables (19 steps)                                                    |
| `plant-24-coordination.plan.json`               | Stage 24 (S3P): cable / support tag grammars, work packages, interference aspects and the full interference run (5 steps)                                                      |
| `plant-25-review.plan.json`                     | Stage 25 (S3P, generated from the stage 24 document): a decision with a reason on each of the 436 interference records, discipline owners, review status (443 steps)           |
| `s3p/build_plans.py`                            | Generator of stages 18 to 25 (`python3 build_plans.py <stage-17 doc>`, then `--review <stage-24 doc>` for stage 25)                                                            |
| `s3p/sugar-factory-s3d-package.zip`             | The Smart 3D hand-over package of the stage 25 model (`export_s3d_package`, 262 files, see below)                                                                              |
| `MISSING_FEATURES.md`                           | What llull could not do while this plant was built, ranked, with the workaround used                                                                                           |
| `bracket-fea.plan.json`                         | A welded platform bracket with a static analysis set-up (mesh and solve are separate commands, see below)                                                                      |
| `bracket-topology.plan.json`                    | A design space with a topology study for the same kind of bracket                                                                                                              |

To evaluate llull on this model with real engineers, use the pilot kit: [`PILOT.md`](PILOT.md).

## Run it

```bash
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-1-equipment-steel.plan.json --doc sugar.llull.json   # or --app with the desktop app open
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-1b-conveyors.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-2-piping-pid.plan.json --doc sugar.llull.json       # a plan holds at most 1000 steps, hence several files
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-3-classification.plan.json --doc sugar.llull.json  # classifies the equipment: IfcTank / IfcPump / IfcHeatExchanger in export_ifc schema=IFC4X3_ADD2
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-4-utilities.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-5-buildings-access.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-6-site-civil.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-7-review-deliverables.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-8-finishes-site.plan.json --doc sugar.llull.json  # finishes and site dressing for render_realistic
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-9-integrity.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-10-boiler-detail.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-11-turbine-house.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-12-cooling-tower-transformers.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-13-visual-design.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-14-cane-preparation.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-15-machinery-detail.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-16-dryer-elevator-casings.plan.json --doc sugar.llull.json
node server/bin/llull.cjs run docs/demo/sugar-factory/plant-17-remaining-blocks.plan.json --doc sugar.llull.json  # all stages: about 3 min
for n in 18-foundations-steel 19-electrical 20-hvac 21-spaces 22-drawings 23-plant-data-s3d 24-coordination 25-review; do
  node server/bin/llull.cjs run docs/demo/sugar-factory/plant-$n.plan.json --doc sugar.llull.json --no-fit   # S3P stages, about 2 min
done
node server/bin/llull.cjs check_s3d_export --doc sugar.llull.json
node server/bin/llull.cjs export_s3d_package timestamp=2026-12-03T00:00:00 registers=generic --save s3d-package/ --doc sugar.llull.json
node server/bin/llull.cjs check_clashes --doc sugar.llull.json
node server/bin/llull.cjs check_steel_members --doc sugar.llull.json
node server/bin/llull.cjs check_pid --doc sugar.llull.json
node server/bin/llull.cjs export_pid_svg sheet=PID-301 --save PID-301.svg --doc sugar.llull.json
node server/bin/llull.cjs check_access 'rulesets=["iso_14122","osha_1910"]' --doc sugar.llull.json
node server/bin/llull.cjs check_drainage_network rainfallIntensityMmH=100 --doc sugar.llull.json
node server/bin/llull.cjs check_plant_data --doc sugar.llull.json
node server/bin/llull.cjs export_ifc schema=IFC4X3_ADD2 --save plant.ifc --doc sugar.llull.json
node server/bin/llull.cjs export_dexpi version=2.0 --save plant.dexpi.xml --doc sugar.llull.json
node server/bin/llull.cjs export_isometric lineId=line-1682.1 --save CWS-9004.svg --doc sugar.llull.json
node server/bin/llull.cjs export_bcf --save review.bcf --doc sugar.llull.json
node server/bin/llull.cjs export_landxml --save site.xml --doc sugar.llull.json
node server/bin/llull.cjs export_handover profile=generic --save handover --doc sugar.llull.json
node server/bin/llull.cjs estimate_cost --doc sugar.llull.json
node server/bin/llull.cjs render_view viewpointId=vp-5 width=1400 height=900 --save cooling-water.png --doc sugar.llull.json
# path-traced pictures (llull-compute: cargo build --release -p llull-compute in solver/, about 3 min; LLULL_NATIVE_DIR=solver/target/release)
node server/bin/llull.cjs find_entities kind=camera --doc sugar.llull.json   # CAM-05 .. CAM-09 are the stage 13 hero cameras
node server/bin/llull.cjs render_realistic camera=<CAM-05 id> width=1920 height=1200 samples=128 denoise=true --save boiler.png --doc sugar.llull.json
node server/bin/llull.cjs render_realistic viewpointId=vp-3 width=1920 height=1200 samples=128 denoise=true --save overall.png --doc sugar.llull.json
# the keyframed fans and crane (12 s): review sheet first, then the film
node server/bin/llull.cjs render_animation 'source={"kind":"keyframes","duration":12}' 'camera={"cameraId":"<CAM-07 id>"}' format=frames 'sheet={"every":6}' --save review/ --doc sugar.llull.json
```

The bracket analysis needs the native mesher (`llull-mesh`, `LLULL_NATIVE_DIR`) and CalculiX (`LLULL_CCX`):

```bash
node server/bin/llull.cjs run docs/demo/sugar-factory/bracket-fea.plan.json --doc bracket.llull.json
node server/bin/llull.cjs fea_mesh analysisId=an-15.1 --doc bracket.llull.json
node server/bin/llull.cjs fea_solve analysisId=an-15.1 --doc bracket.llull.json
node server/bin/llull.cjs render_fea_results analysisId=an-15.1 field=von_mises --save von_mises.png --doc bracket.llull.json
```

## What is in the plant

- Cane diffuser `DF-101` (62 m x 11.5 m, 1,500 t operating weight assumed) on a braced steel support with five column lines,
  14 stage hoppers, operating platform and stair, lifting drum; two dewatering mills (housings, rolls, drives, chutes) and a
  cane shredder.
- Seven belt conveyors (CV-100 to CV-105, CV-701) on stringers and trestle bents: belt troughed at 35 degrees on three-roll
  carrying idlers, flattened over transition lengths at the pulleys, impact idlers and skirt boards with rubber seals in the
  loading zone, return strand on return idlers; tail pulley with screw take-ups, bearings and nip guards; rubber-lagged head
  pulley with snub pulley and primary / secondary belt cleaners; shaft-mounted drive (gearbox, coupling, motor) on a drive
  platform; head hood and discharge chute; walkway with grating, brackets and guard-rail on the elevated runs.
- 14 stage recirculation loops routed on the spec: suction from the hopper nozzle with a gate valve, pump, discharge riser with a
  gate and a check valve up to the distribution pipe over the bed; posts, shoes, riser anchors and guides.
- Five-effect evaporation station: parametric vessels with nozzles, ring platforms, vapour ducts, three juice heaters, barometric
  condenser, clear juice and syrup tanks.
- Spec-driven piping on the demo spec `SUG150` (NPS 2 to 12): duty / standby clear juice pumps with gate and check valves, a flow
  element and a control valve, juice transfer lines, syrup lines, an LP steam header with an expansion loop on the pipe rack and
  branches to effect 1 and two juice heaters.
- Pipe stress model of the steam header and its branches (ASME B31.3), fabrication rules, numbered welds.
- Boiling house: steel portal hall sized with `design_portal_frames` and `design_footings`, 10 t crane runway, four vacuum pans
  fed from the syrup tank by a pan feed pump and a supported DN100 header with a gate valve at each pan; molasses header from
  the six centrifugals to a pump and on to the molasses tank.
- Steam cycle: LP steam header from the turbo-alternator exhaust to the pipe rack on T-posts; HP steam line `HS-8001-250` from the
  boiler to the turbine on the butt-weld spec `SUGHP` (schedule 80, Class 600 flange at the turbine nozzle) with offset legs at both
  ends of the riser for thermal expansion, a riser anchor and guides; its own pipe stress model at 420 degC.
- P&IDs `PID-201` (diffuser recirculation, the diffuser drawn with `symbolSize`), `PID-301` and `PID-302` (evaporation),
  `PID-401` (pan feed), `PID-501` (molasses), `PID-801` (steam cycle) whose tags and line numbers match the 3D model.

- Machinery detail from plain solids (no mechanical design, sizes assumed): bagasse boiler with buckstays, steam drum, boiler
  bank / economiser pass with ash hoppers, air heater, FD and ID fans, bagasse cross conveyor and rotary feeders, three-section
  stack; turbo-alternator train (turbine casing and valve chest, reduction gearbox, alternator, exciter, lube oil console); cane
  feed tables, leveller and heavy-duty knives, shredder with its turbine drive; diffuser side stiffeners; juice clarifier with
  flash tank and two rotary vacuum mud filters; centrifugal drives, wet sugar belt, rotary sugar dryer (tyres, trunnion rollers,
  girth gear and pinion drive), bucket elevator and silo feed gallery.

- Cooling water (stage 4, area A9): barometric leg `CW-306-600` from `C-301` into the seal tank `T-901`, hot water pumps
  `P-901A/B` to the two-cell induced-draft cooling tower `CT-901` (casing, basin, fan stacks, gearboxes, motors, fan deck
  guard-rail), injection water pumps `P-902A/B` back to a new injection nozzle `C-301:N3` at +17.5 m; check and gate valves on
  every discharge, riser guides and anchors on their own posts outside the pump maintenance zones. P&ID `PID-901`.
- Condensate and boiler feed water (stage 4, area A8): condensate tank `T-811`, pumps `P-811A/B`, deaerator `DA-811` (horizontal
  vessel on saddles) on a braced 12 x 9 m structure at +12 m with gratings, a pipe opening, guard-rail and a ladder with a fall
  arrest system; feed water pumps `P-812A/B` and two HP feed lines on T-sleepers to the economiser inlets `B-801:FW1/FW2`; LP steam
  `LS-2011` with the pressure control valve `PV-8111`. P&ID `PID-811`, continued on `PID-801`.
- Juice liming and sulphitation (stage 4, area A2): agitated milk-of-lime tank `T-251`, dosing pump `P-251`, liming tank `T-252`,
  limed juice pump `P-252`, sulphitation tower `SU-251` (process column, 5 sieve trays) with the sulphur burner `SB-251`. P&ID
  `PID-251`. The 17 new items are classified and tagged (classes `CoolingTower`, `Deaerator`, `SulphitationTower`).
- Buildings (stage 5): masonry substation and control room (MCC / switchgear room, control room, battery and UPS room, shift
  office; doors, windows, floor and roof slabs, MCC, switchgear, DCS console, battery racks); clad 20 x 30 m maintenance workshop
  with a 5 t crane, checked with `check_portal_frames`, `check_bracing`, `check_purlins`, `check_crane_runways`, `check_foundations`.
- Access (stage 5): caged ladders to the five evaporator ring platforms (they had no egress), roof landings and ladders on
  `T-101`, `T-102` and `T-811`, a spiral stair to the `T-601` roof landing, intermediate landings on the diffuser deck stair.
- Electrical (stage 5): 600 mm power and 300 mm instrumentation cable trays from the substation to the liming area and the
  cooling water pumps, on posts and brackets.
- Site (stage 6): site context and CRS (WGS 84 / UTM 36S, assumed location), survey surface, plant platform with earthworks
  (cut 3,100 m3 / fill 13,700 m3), 717 m ring road and the cane delivery road from the west gate (profiles, road sections),
  weighbridge and gate house, storm drainage of 12 manholes and 11 concrete pipes sized for 100 mm/h.
- Review and deliverables (stage 7): ASME A13.1 service colours and 490 pipe markers, electric heat tracing of `ML-5010`, a stress
  model of `LS-2011`, six isometrics defined, a sun and four cameras, two section boxes, seven viewpoints and a walkthrough, five
  review issues (BCF; the E-301 headroom issue is fixed by stage 9), design pressures of the 63 classified items, deliverable register revision A issued for review,
  civil / structural unit rates for `estimate_cost`.
- Finishes and site dressing (stage 8, applied last), for `render_realistic` and the viewport: one appearance rule per kind of element
  (`set_appearance_rule`, which reaches the plugin-generated members, equipment, pipes, gratings, railings, supports, ladders and
  trays): painted blue-grey steel, galvanised gratings, stairs, ladders, trays and supports, yellow railings, aluminium cladding on the
  evaporators, pans, heater shells, deaerator and steam / condensate / feed water lines, stainless juice and syrup lines and
  centrifugals, green cooling water lines, white storage tanks, a concrete sugar silo; roof and wall cladding on the boiling house
  (`add_panel`, a 2.5 m ventilation band left open at the base) with a ridge ventilator; grassland, the concrete plant pad inside
  the ring road and the cane yard by the west gate, cane piles and cane trucks, bagasse stockpiles, a bagged sugar warehouse north of
  the ring road, the office / laboratory building, a transformer yard beside the stage 5 substation and lighting along the south
  ring road. Stage 8 keeps the stage 6 site context and coordinate system; the cooling tower, workshop and roads of stages 4 to 6
  are the engineered ones.

- Integrity fixes (stage 9, applied last): the opening of the `E-301` ring platform turned under the steam inlet `LS-2002` (the
  headroom finding of stage 7 is closed); the eight ladders added in stages 4 and 5 arrived against a continuous guard-rail, so
  every ring and roof landing keeps a one-run outer rail with a self-closing gate at its ladder and separate guard-rails on its
  radial ends (also on the `T-601` landing, with an opening where the spiral stair arrives); the exhaust condensate of `E-301`
  returns to the condensate tank `T-811` on `CD-8001-100` (gate valve `HV-8001`, 117 m routed west of the diffuser supports and
  along y = -10 m, 30 posts, a guide and an anchor on the risers, welds numbered, on `PID-301` and `PID-811`); all 77 pipelines
  and 8 of the 9 plain pipe runs are plant objects of the class `SugarProcessLine` with resolved from / to ends. Stage 4 now removes the
  stage 1 barometric leg `PL6`, which its seal-tank leg replaces (they were duplicated).

- Boiler in detail (stage 10, applied last): the stage 1 gallery and stair-tower blocks of `B-801` are replaced by five steel
  galleries on the south wall (+7.2 to +21.6 m; HEB220 columns outside the decks, IPE270 / IPE200 framing, 19-W-4 gratings,
  guard-rails, X-bracing) and a braced stair tower of switchback steel stairs (36 + 4 x 18 risers of 200 mm, half landings);
  elliptical drum heads with a manway, drum hangers, two gauge glasses, drum and superheater safety valves with discharge stacks and
  silencers, the superheater outlet header with its start-up vent; wall outlet headers and riser tubes on the roof, downcomer
  connections and bottom headers; on the firing front four bagasse chutes and pneumatic spreaders, five overfire-air ports, the
  travelling-grate drive and ash discharge hopper, peep holes; casing doors at every gallery, rotary sootblowers on the boiler bank;
  a hot air duct from the air heater to the spreaders and OFA ports; a submerged ash drag conveyor under the economiser hoppers with
  its incline, drive and ash skip; on the stack a foundation plinth, a caged ladder, a railed sampling platform at +45 m,
  obstruction marking bands, aviation lights and lightning rods.

- Turbine house (stage 11): a 25 x 15 m portal-frame hall over `TG-801` on its own level "Turbine house" (HEA600 / IPE550
  frames sized with `design_portal_frames`, footings with `design_footings`, a 20 t crane runway), clad the tropical way: roof
  with roof lights and a ridge ventilator, walls from +6.0 m to the eaves with louvres, open below; the crane bridge, trolley and
  hook parked over the alternator. Turbo-alternator auxiliaries: lube oil pumps and duplex filter on the console, a second oil
  cooler, oil supply and drain headers to the bearings, an emergency rundown tank on posts, the governor actuator,
  trip-and-throttle handwheel, casing lagging bands and drains, the gland steam condenser and exhauster, the alternator line-side
  and neutral cubicles with the bus duct and a cable trench, a walkway with handrail on the base frame.

- Cooling tower and transformer yard (stage 12): the solid fan stacks of `CT-901` become flared velocity-recovery stacks
  (`revolve_profile`, open at the top) with stiffener rings, an eight-blade fan, hub and drive shaft in each cell; FRP casing ribs on
  all four faces, louvre blades on both air inlets, a concrete basin wall with the outlet sump, the hot water distribution header with
  its cell valves. The two stage 8 step-up transformer blocks become `TR-01` / `TR-02`: tank with stiffeners on a rail skid, radiator
  banks with headers and fans, conservator with Buchholz relay and breather, porcelain HV bushings with sheds and LV bushings, LV
  cable box, marshalling cabinet and on-load tap changer; oil bunds with gravel, a concrete fire wall between them, 33 kV line
  gantries with insulator strings and conductors, the yard fence with a double gate and a danger sign.

- Visual design (stage 13, applied last; RV-M1 to RV-M8): seven tileable procedural textures (grass, concrete, asphalt, gravel,
  bagasse, cut cane, foliage; 256 px JPEG, inline `import_texture`) on materials made with `set_material_appearance` and assigned to
  the site ground, plant and cane-yard paving, roads, transformer bunds, bagasse and cane piles; grassland to the horizon; emissive
  `LED luminaire` heads on the ring-road lighting and red obstruction lights on the stack; a clearer sky (turbidity 2.2) and a warm,
  soft-edged sun; appearance rules for the boiler casing (aluminium cladding), the turbine base frame, the terrain and the earthworks,
  ordered before the generic equipment rule; the survey contours, daylight lines, road centre / station lines, annotation text and the
  structural grid hidden for presentation (`update_layer`, show them again for engineering); three tree species (acacia, eucalyptus,
  shrub) as components scattered by `scatter_on_surface` (seeds 801-803, 550 members in 9 instance arrays) on 45 planted verges that
  follow the survey surface round the platform; five hero cameras with depth of field and their viewpoints (`CAM-05` boiler and stack,
  `CAM-06` turbine house at eye level, `CAM-07` cooling tower deck, `CAM-08` transformer yard, `CAM-09` aerial with the tree belts);
  keyframed motion over 12 s: both cooling-tower fan rotors turning (three turns each, opposite senses) and the turbine house crane
  travelling 9 m and back. Stage 13 changes no engineering object: every check below is unchanged by it.

- Cane preparation (stage 14): the two solid drums over the cane carrier become knife sets `KN-101` (leveller) and `KN-102`
  (heavy duty): a rotor shaft with twelve hubs and four knives each on a spiral, a half-shell hood (`revolve_profile`) with end
  plates and side skirts down to the cane mat, bearing pedestals, coupling guard and a 1.2 MW drive motor on a bracket. The two flat
  green feed tables become chain-slat tables `FT-101` / `FT-102`: steel deck, side skirts, six chain strands with drag bars, head and
  tail shafts with sprockets, a gearbox and motor on the head shaft, stringers, posts under both ends and a chain guard. The two green
  shredder blocks become plated feed and discharge chutes with stiffener frames and an inspection door.

- Machinery detail (stage 15): the remaining stage 1 / 4 placeholder blocks are rebuilt.
  - Shredder `SH-101`: the red drum becomes a ribbed lower casing and a half-shell hood with stiffener rings, end plates, opening
    cylinders and an access door; rotor shaft on bearing pedestals, coupling guards, a finned gearbox and a 3 MW drive turbine with
    its steam chest, steam inlet and exhaust, on the drive platform.
  - Dewatering mills `ML-101` / `ML-102`: the red rolls become grooved roll shells (`revolve_profile`), with crown wheels
    (`add_spur_gear`) on the drive side, grooved pressure-feeder rolls, plated Donnelly chutes with stiffener frames, juice trays
    and trash plates.
  - Diffuser `DF-101`: the solid head and tail drums become shafts with four sprockets and bearings; the red lifting drum becomes
    a grey drum with twelve lifter bars, end rings, shaft, bearings, coupling guard and gear drive.
  - Sulphur burner `SB-251`: horizontal combustion chamber on saddles, sulphur melter, combustion air blower and gas outlet.
  - Rotary vacuum filters `RVF-161` / `RVF-162`: drum segment bars, end rings, vacuum valve heads with vacuum pipes, wash pipes
    and cake chutes.
  - `B-801` front: the green feed hopper and feeders become a tapered, ribbed hopper and four rotary feeders with gear motors; the
    green `CV-104` head chute becomes a grey plated chute.
  - Gate house roof, windows and door; office entrance canopy, doors and rooftop units.

- Dryer, elevator and boiler casings (stage 16).
  - Sugar dryer `DR-701`: drum end seals and bands, shell doors, hood stiffeners, the wet sugar feed chute, the exhaust air duct to
    the dust cyclone, the cyclone on its legs with its dust return valve, the exhaust fan and stack; aluminium cladding finish.
  - Bucket elevator `EL-701`: the single casing block becomes a boot with take-ups, separate up and down legs with flanged joints,
    a head with a curved hood, a head drive on a railed platform, the discharge spout into the `CV-702` gallery and a caged ladder
    with rest landings.
  - Boiler `B-801` casings: vertical stiffeners on the furnace, boiler bank and air heater faces, buckstays, inspection doors,
    an air heater ash hopper with its rotary valve, fabric expansion joints at the four duct connections, aluminium cladding on
    the bank, air heater and flue ducts.

- Remaining blocks (stage 17).
  - Diffuser `DF-101`: the yellow slab roof becomes a stainless hood of fourteen gabled sections with seam ribs, eave beams,
    lifting lugs, a ridge and four vapour vents; the casing stiffeners take the casing colour. The blue drive block becomes a
    hydraulic torque motor on the head shaft with its torque arm and a power unit on the deck (two motor-pump sets,
    accumulators, control cabinet, hoses).
  - Clarifier `CL-150`: railings on the rake-drive bridge instead of yellow plates, an overflow launder ring and outlet, painted
    grey-green.
  - Cane trucks: cab-over cabs with bumper, grille, lights, mirrors, roof cap, fuel tank and exhaust stack.
  - Weighbridge `WB-001`: approach ramps, kerb rails, deck seams and a display.
  - Bagged sugar warehouse: cladding ribs on all walls, a window band, gutters and downpipes, canopies and dock bumpers at the
    three doors.
  - Mill and turbo-alternator gearboxes: cooling fins, split-line flange, lifting lugs.

## Smart 3D parity stages (18 to 25)

Stages 18 to 25 apply the Smart 3D parity (S3P) commands to the stage 17 plant and end with a Smart 3D hand-over package.
`s3p/build_plans.py` writes them from the stage 17 document (it reads member profiles and line sizes, and works out the step-scoped
ids the stages mint); stage 25 is written from the stage 24 document because it decides each interference record by id.

- **Foundations and steel (18).** 50 equipment foundations: pump blocks (deeper under the nine heavy pumps so the concrete is at
  least three times the machine mass), octagons under tanks and skirted vessels, pedestals under the vacuum pans, blocks under the
  juice heaters. 1,282 steel connections by rule on every member except the crane girders, which bear on brackets. A column
  head under a beam, and collinear beams meeting on a column cap, are bearing joints (no clip, no splice); collinear beams
  meeting at a column that runs on to the top of steel each get a shear clip to the column instead of a splice. The HEA600 turbine house
  columns are boxed in R120 fireproofing up to +9.00.
- **Electrical (19).** The stage 5 boxes of the substation become tagged equipment with cableway ports: `MCC-01..05`,
  `SWG-01..03`, `UPS-01` and `DCS-01`. A new E-house `EH-201` serves the diffuser pumps. Containment spec `SUG-CMT` (40 % fill)
  applies; the stage 5 trays are converted and extended. Four new runs (`LV-1`, `IN-1`, `LV-2` with a branch over the cooling
  water pumps, `LV-3`) are joined by tees. 24 cables (1,246 m) are routed, and three wall openings are approved, firestopped
  (EI 60) and cut.
- **HVAC (20).** An air handling unit `AHU-01` sits on the substation roof, with the battery-room extract fan `EF-01`. Duct spec
  `SUG-HVAC` applies; `SA-1` is sized to 600 x 400 at 1 Pa/m with four diffusers and a 60 min fire damper, and `EA-1` to 200 mm
  at 5 m/s. Slab and wall openings are firestopped. The index path loss is 44.5 Pa.
- **Spaces (21).** Elevation planes, eight areas, five drawing volumes, a Zone 2 IIC T1 envelope round the UPS battery racks and
  under the ceiling, an Ex rating on `EF-01`, an operation space at the DCS console and three escape routes.
- **Drawings (22).** A GA view style (double line from DN250, line and tag labels, dimensions to grid). Each drawing volume gets
  one A1 plan + section sheet, with equipment, line, nozzle, support and cable tables and a key plan.
- **Plant data and Smart 3D (23).**
  - The new equipment is classified in area `A10 Electrical and control`, with its own classes.
  - Profile: site placement, steel as CIS/2 and SDNF, equipment sheets with STEP geometry.
  - The nine mapping tables are hierarchy, section (32 profiles), material, member type, spec (`SUG150` to `1C0151`, `SUGHP`
    to `1C0601`), size, PCF component, equipment class and codelists.
- **Coordination (24, 25).**
  - Cable and support tag grammars, and work packages by discipline.
  - Interference with physical and insulation aspects required, maintenance and operational optional.
  - Each of the 436 records gets a decision with a reason; none is left to edit:
    - 402 overlapping tree canopies: accepted.
    - 34 maintenance / operational hits: accepted. These are platform guard-rails, a vessel's own lines, the switchgear
      lineup, front-access panels against a wall, and duty / standby pump lines.
  - The electrical and HVAC equipment is owned by its discipline and is `in_review`.

![Site from above (iso)](s3p/renders/iso.png)
![Overall plant](s3p/renders/overall.png)
![Substation: MCC lineup, trays, AHU on the roof](s3p/renders/substation.png)

**Smart 3D package** (`s3p/sugar-factory-s3d-package.zip`, from `export_s3d_package` with the native kernel, 25 s):

| Folder       | Files                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------ |
| `reference/` | the whole plant as IFC4 for the Smart 3D reference model (15.7 MB)                         |
| `steel/`     | CIS/2 STEP and SDNF of the steel                                                           |
| `piping/`    | 86 PCF files with their Smart 3D mapping CSV                                               |
| `equipment/` | 76 STEP bodies and the equipment, hierarchy and nozzle sheets                              |
| `pid/`       | the P&ID as DEXPI                                                                          |
| `registers/` | document, equipment, tag and tag property registers + hand-over manifest (generic profile) |
| top level    | `manifest.json` (load order, objects, mapping tables, hashes) and `validation-report.json` |

`check_s3d_export` before the export: 0 errors, 358 warnings, 96 infos. The warnings left are real open items:

- 76 equipment items placed at area level, with no unit under the areas;
- 63 design values still flagged unverified;
- 23 open ends and 9 derived fittings on the legacy stage 1 DN600 vapour ducts;
- 20 equipment fields left at their defaults;
- the 9 mapping tables, imported unverified.

Open items after stage 25:

- `UPS-01` has no Ex rating although it is the release source of its Zone 2 (`SPC_HAZARD_RATING`);
- five natural containment dead ends (`ELC_OPEN_END`);
- the electrical and HVAC equipment is reported by `check_pid_3d` as missing from the P&ID (`P3D_NOT_IN_PID`, 13 errors);
- `SO2-2541-150` is still unclassified;
- the stage 5 spiral stair to the `T-601` roof is not counted as egress.

## State of the checks (stages 1 to 17)

| Check                    | Result                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_clashes`          | no clashes                                                                                                                                           |
| `check_steel_members`    | all analysed members pass (max 0.95); platform brackets and posts are not analysed                                                                   |
| `check_pipe_supports`    | 100 of 100 pipes pass the span table                                                                                                                 |
| `check_pipe_stress`      | LP header: pass (worst ratio 0.76); HP steam line at 420 degC: pass (0.77); LS-2011: pass                                                            |
| `check_pid`              | 0 errors, 10 warnings (continuation lines after an off-page connector carry no number)                                                               |
| `check_pid_3d`           | pass: 149 items matched (63 equipment, 86 lines), nothing unmatched on either side                                                                   |
| `check_access`           | 1 fail: the `T-601` landing is reached by a spiral stair, which the access graph does not count as egress (6 fails before stage 5, 2 before stage 9) |
| `check_drainage_network` | 11 of 11 pipes pass at 100 mm/h, no surcharge, no flooding                                                                                           |
| `check_portal_frames`    | boiling house and workshop: all OK (max 0.98); turbine house (`levelId` of its level, qp 0.6): all OK (max 0.87)                                     |
| `check_equipment`        | 51 items, 0 fails, warnings (unsourced vendor values)                                                                                                |
| `check_plant_data`       | 0 fails (148 objects: equipment and lines); warnings: unverified design pressures, `SO2-2541-150` unclassified                                       |
| `check_review`           | 5 open issues, 7 viewpoints                                                                                                                          |

## Known limits

- The piping catalogue `sugar-demo-cs150` inside the plan was typed in by the author from published ASME tables. 69 of its
  values were compared with the sourced tables of `docs/plant/*/validation/data` and are equal; the others have no
  sourced reference in the repository and stay unverified. The Class 600 NPS 10 flange of `SUGHP` equals the sourced ASME B16.5
  table (outside diameter, thickness, bolt circle, bolting, raised face); its hub length and gasket have no sourced reference. Replace it with the project catalogue before using any quantity or dimension.
- Boiler (stage 10 included), turbo-alternator, mills, conveyors, dryer, clarifier and filters are assemblies of plain solids for layout and
  presentation: no mechanical design, and they are not tagged equipment (only the furnace `B-801` and the turbine base frame
  `TG-801` are). The vapour ducts are simple DN600 pipe runs without fittings.
- The support posts and brackets are placed to satisfy the span table; they are not designed members.
- The crystalliser and the silo are equipment only (massecuite and sugar handling are not piping). Bagasse handling is not modelled.
- Stage 4 to 7 sizes, flows, pressures, rates, the site location and the survey are assumptions of the demo author. The HP feed
  water lines are plain pipe runs (no Class 600 rows below NPS 10 in the demo catalogue); the cooling tower (a casing envelope with plain-solid detail from stage 12), sulphur burner and
  agitators are layout blocks. Isometrics are defined, not issued (issue needs a human signature in the desktop app).
- What llull could not do on this plant is listed in [`MISSING_FEATURES.md`](MISSING_FEATURES.md).
- S3P stages: the connection plates, foundations, cable lists, duct sizes and fire ratings come from rule tables and demo assumptions,
  not from a design. llull has no dust zone classes, no P&ID exemption for electrical equipment, and its
  fluid code pattern (`[A-Z]{1,3}`) rejects `SO2`; `set_discipline_owner` and `set_object_status` do not accept containment or duct runs yet.
