# What llull is missing (found while building the sugar factory, stages 4 to 7 and 18 to 25)

Each line is a capability the plant needed and llull did not have on 2026-11-29, how it showed up, and the workaround the
plans use. Priority: **P1** blocks or falsifies a deliverable, **P2** costs real engineering time on every job, **P3**
completeness / comfort. Items were checked against `llull search` before being listed.

## Equipment

| Pri | Missing                                                                                                                                                                          | How it showed up / workaround                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| P1  | Butt-welded (non-flanged) equipment connections: `add_nozzle` is always flanged                                                                                                  | Boiler HP steam outlet and economiser inlets are tie-in points tagged `B-801:HS`, `B-801:FW1/FW2` |
| P1  | Pump types other than end-suction OH: multistage between-bearings (BB) feed pumps, vertical (VS) pumps, positive-displacement and dosing pumps                                   | `P-812A/B` (60 barg feed water) and the lime dosing pump `P-251` are end-suction envelopes        |
| P2  | Parametric cooling tower (cells, fan deck, fans, basin, louvres), agitated tank (agitator, drive, baffles), boiler, steam turbine, mills, conveyors, centrifuges, dryers         | Built from plain boxes / cylinders; not tagged equipment except an `add_equipment` envelope       |
| P2  | Equipment foundations (pump plinths, vessel and tank ring walls, block foundations) with a design check; `design_footings` / `check_foundations` cover portal-frame columns only | Pumps and tanks stand on the platform with no foundation                                          |
| P3  | Report of nozzle positions on the P&ID symbol before placement                                                                                                                   | Nozzle offsets given explicitly (`side: [dx, dy]`) after a trial export                           |

## Piping

| Pri | Missing                                                                                                                                                                                                                                         | How it showed up / workaround                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Small-bore Class 600 catalogue rows (gaskets, bolting, valves below NPS 10)                                                                                                                                                                     | HP feed water `BFW-8122/8132` are plain `add_pipe_run` (no spec, no BOM, no welds, no isometric)                                 |
| P1  | Auto-routing at plant scale: `auto_route_pipe` (TypeScript, 200,000 expansions, 7 min) and the native `llull auto_route` (20,000,000 expansions) found no path for a 117 m condensate line, even on a 200 mm grid; no corridor / waypoint input | `CD-8001-100` routed by hand along corridors read from a coarse occupancy map; ports had to be moved onto a common lattice first |
| P1  | Support steel generation: posts, T-supports, sleepers and riser guide posts from a routed line                                                                                                                                                  | 23 posts and 8 sleepers (24 members) placed by hand until `check_pipe_supports` passed                                           |
| P2  | `check_clashes` does not report two pipe runs with the same line number lying on top of each other                                                                                                                                              | The stage 1 barometric leg and the stage 4 seal-tank leg of `CW-306-600` coexisted until stage 9 found the duplicate tag         |
| P2  | Routing aware of equipment maintenance zones: risers next to pumps always end up inside the pump clearance                                                                                                                                      | Risers moved sideways by hand so their guide posts stand outside the zone                                                        |
| P2  | Flow-network hydraulics (pump curve x system curve, NPSH available, pressure drop of a whole loop); `pipe_hydraulics` is one pipe                                                                                                               | No NPSH check on the deaerator / feed pump layout                                                                                |
| P2  | Pipe sizes above NPS 12 in a spec-driven route (DN600 barometric leg and vapour ducts)                                                                                                                                                          | DN600 lines are plain pipe runs                                                                                                  |
| P3  | `line_heat_loss` has no defaults (film coefficient, steel conductivity)                                                                                                                                                                         | Not used in the plan                                                                                                             |

## Structures and access

| Pri | Missing                                                                                                                                                                                                                                                        | How it showed up / workaround                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| P1  | Openings in gratings and platforms (pipe penetrations, ladder holes) and non-convex decks                                                                                                                                                                      | The deaerator deck is four gratings leaving a strip for the outlet pipe; the strip has no toe plate or rail |
| P1  | A ladder arriving on a generated platform gets no gate: the generated railing is read-only to `add_ladder`, which only says so in its summary, and `check_access` does not flag a ladder blocked by a continuous rail; railing openings need a one-run railing | Stage 9 keeps one outer rail per landing with a gated opening and adds separate end rails                   |
| P1  | `check_access` / `access_graph` do not count spiral stairs as egress                                                                                                                                                                                           | `T-601` roof landing reported `STA_ACCESS_NO_EGRESS` although a spiral stair reaches it                     |
| P2  | Stairs and ladders around a tank shell (circumferential stair)                                                                                                                                                                                                 | Spiral stair on its own column beside the tank                                                              |
| P2  | Fireproofing, steel connections design of plant structures (only portal-frame end plates are designed)                                                                                                                                                         | Not modelled                                                                                                |
| P3  | Concrete reinforcement design (`check_foundations` states "no reinforcement check")                                                                                                                                                                            | Not modelled                                                                                                |

## Electrical, instrumentation, HVAC

| Pri | Missing                                                                                                                                  | How it showed up / workaround                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| P1  | Electrical model: motors, MCC, switchgear, transformers, load list, single-line diagram, cable schedule, routing of cables through trays | Substation equipment is plain boxes; trays exist but carry no cables |
| P2  | Instrument hook-ups, loop diagrams, instrument data sheets                                                                               | Instruments exist only as P&ID bubbles                               |
| P2  | Cable tray supports and fittings (bends, tees, drops); tray fill check                                                                   | Tray posts and brackets placed as steel members                      |
| P3  | HVAC ducting for buildings (substation cooling)                                                                                          | Not modelled                                                         |

## Process data

| Pri | Missing                                                                                                                                                           | How it showed up / workaround                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| P1  | Heat and mass balance / stream table linked to lines and equipment                                                                                                | All flows, temperatures and pressures typed as assumptions    |
| P2  | Relief valve sizing and flare / vent headers                                                                                                                      | No PSVs on the deaerator or vessels                           |
| P2  | P&ID symbols for cooling tower, deaerator, sulphur burner (generic `Vessel` used); automatic sheet layout                                                         | Layout done by coordinates, checked visually                  |
| P3  | Line numbers on continuation segments after an off-page connector (`check_pid` warns)                                                                             | 9 warnings accepted                                           |
| P3  | Plant line classes: `fluidCode` is letters only (`SO2` refused); branch ends written as a parent line number or a duty / standby pair (`P-812A/B`) do not resolve | `SO2-2541-150` unclassified; ends normalised when classifying |
| P3  | IFC mapping of plant classes to IfcCoolingTower / IfcBoiler / IfcChiller                                                                                          | `CoolingTower` maps to `IfcBuildingElementProxy` USERDEFINED  |

## Civil and site

| Pri | Missing                                                                                                                                                                     | How it showed up / workaround                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| P2  | Open channels, ditches, culverts and headwalls in the drainage network                                                                                                      | The outfall is a manhole at the platform toe; the ditch to the swale is a review issue                  |
| P2  | Fences, gates, kerbs, paving, road markings, parking                                                                                                                        | Not modelled                                                                                            |
| P2  | One design storm shared by `size_drainage_pipes` and `check_drainage_network`                                                                                               | Sizing with an IDF curve then checking at the 50 mm/h default disagreed silently; both now get 100 mm/h |
| P3  | Terrain display: the survey surface draws as scattered dark triangles around the platform; `groundElevation` of the site context hides the civil surface under a grey plane | `groundElevation` removed, `terrainTint` dem2                                                           |

## Cost, planning, deliverables

| Pri | Missing                                                                                                                               | How it showed up / workaround                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| P2  | Cost rates by class (equipment class, pipe spec and size, steel tonnage): `estimate_cost` keys are per equipment name and per profile | Civil / structural rates only (EUR 2.09 M); equipment and piping unpriced |
| P2  | Construction sequence (4D) and erection planning (lifting studies for the deaerator, tanks, tower)                                    | Not modelled                                                              |
| P3  | Issuing isometrics, P&IDs and deliverables for approval needs a human signature in the desktop app (by design)                        | Isometrics defined, deliverables at "issued for review"                   |

## Rendering and environment

| Pri | Missing                                                                                                           | How it showed up / workaround                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| P2  | Native binaries (`llull-kernel`, `llull-compute` path tracer, GPU raster) are not available from a plain checkout | `llull-compute` (router, path tracer) builds in 3 min with `cargo build --release -p llull-compute`; the OCCT kernel was not built |
| P2  | Reference renderer budget: above 400,000 polygons vessels are decimated to point clouds                           | Close-up views with `target` / `zoom` to judge the vessels                                                                         |

## Found in the S3P stages (18 to 25, 2026-12-03)

| Pri | Missing                                                                                                                | How it showed up / workaround                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| P2  | `set_discipline_owner` / `set_object_status` on containment runs (`crun-*`) and duct runs (`duct-*`)                   | Only the electrical and HVAC equipment is owned and put in review     |
| P2  | A way to keep non-process equipment (MCC, switchgear, UPS, AHU) out of `check_pid_3d`, or a single-line diagram for it | 13 `P3D_NOT_IN_PID` errors on the S3P electrical and HVAC equipment   |
| P3  | Fluid codes with digits: the class library pattern `[A-Z]{1,3}` refuses `SO2`                                          | `SO2-2541-150` stays unclassified                                     |
| P3  | Dust zones (20 / 21 / 22) in `define_space` hazards: gas groups only                                                   | Sugar dust areas (dryer, silo, bagging) are not classified            |
| P3  | Moving classified objects to a new hierarchy node without unassigning them                                             | Equipment stays at area level (76 `S3D_DAT_HIERARCHY_DEPTH` warnings) |
