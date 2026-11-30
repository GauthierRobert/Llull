/** Guide sections 23-25 of `llull guide` (contact, flow / CFD, flight); appended to CONVENTIONS_GUIDE. Every command named here must exist (conventions test). */

export const FLOW_GUIDE_SECTIONS: string = `
## 23. Contact: who touches, motion clearance, FE contact pairs (toolsets measure, assembly, analysis)

Three different questions, three tool families. Pick by the question, never mix the results.

1. Static touching / interference of solids (geometry only): \`find_contacts\` (entityIds optional, tolerance, nearMissFactor >= 1 also lists near misses). Read-only. Galvanic pairs of the
   same contacts: \`check_material_compatibility\`, \`declare_isolation\`.
2. A mechanism that must not collide while it moves: \`create_contact_set\` pairs='[["slider","block"]]' (instance ids) / \`delete_contact_set\`, then \`check_motion_clearance\` (duration covering one full
   cycle, crankAxis = a revolute joint id to label findings by angle, clearanceMm for a required gap: FPR_MOTION_CLEARANCE_LOW). \`motion_study\` flags interference per step of a sweep.
3. Structural contact in a nonlinear_static FE case (CalculiX): \`create_analysis\` analysisType=nonlinear_static → \`set_part_idealization\` for BOTH parts → \`add_contact_pair\` analysisId name slave master
   behaviour='{"kind":"hard"}' [formulation friction='{"mu":0.2}' adjust] (slave / master = { entityId, facesNear:[[x,y,z]] }; the first pair fixes the formulation for the case, a different one is
   CNT_MIXED_CONTACT_TYPES; the id is affected[1]) → loads and constraints → \`check_contact\` BEFORE the solve → \`llull fea_mesh\` → \`llull fea_solve\` → \`contact_report\` (per pair and step: closed / sliding
   fractions, max pressure, normal force, penetration, slip) → \`check_contact\` AFTER (set penetrationTolerance { value, source }: no default, ask; else CNT_PENETRATION_TOLERANCE_UNSET).
4. Refusals to expect: CNT_RIGID_BODY_BY_CONTACT_ONLY (a part held only by contact: add a displacement-controlled first step or a constraint), CNT_INITIAL_OVERCLOSURE (use adjust clearance),
   CNT_CONTACT_NOT_CONVERGED, CNT_PENETRATION_EXCESSIVE, CNT_SLIP, CNT_SEPARATED (bolted joint opens), CNT_PRELOAD_MISMATCH. A result of a changed model is FEA_RESULTS_STALE.
5. Hand checks before the solve: \`hertz_contact\` (sphere / cylinder), \`interference_fit\` (Lame), \`pin_in_hole\` (lug / clevis template: explicit clearance holeDiameter > pinDiameter, adds the pair), then
   \`pin_bearing_report\`. \`update_contact_pair\` / \`delete_contact_pair\` edit a pair by id or name. Thermal conductance between parts is a different record: \`add_thermal_contact\`.
   Contact results are reviewRequired ("computed by llull, not approved").
6. Bolted joint / pretension (nonlinear_static case, add_contact_pair for the clamped faces): \`add_bolt_pretension\` analysisId name entityId section='{"point":[x,y,z],"normal":[nx,ny,nz]}' preload='{"kind":"force","value":10000}'
   preloadStepId (the FIRST step, affected[0] of add_analysis_step; a torque preload needs nutFactor + nutFactorSource, never defaulted: CNT_NUT_FACTOR_MISSING; lockAfter default true) / \`delete_bolt_pretension\`.
   For a placed fastener stack use \`joint_from_fastener_stack\` analysisId stackId boltEntityId preload preloadStepId: it adds the pretension and the clamped-interface pairs in one go and returns the Shigley
   stiffness estimate (CNT_STACK_NOT_FOUND). After \`fea_solve\`: \`contact_report\` (bolt axial force, bending, separation) and \`check_contact\` (CNT_SEPARATED the joint opens, CNT_SLIP,
   CNT_PRELOAD_MISMATCH the solved preload differs from the requested one). \`joint_stiffness_from_fe\` analysisId pretension loadProbe stepId gives n*phi from the solved increments. Margins by hand:
   \`bolted_joint_check\` (NASA-STD-5020: separation, slip, ultimate; factors and nut factor have no defaults: CNT_FACTORS_UNSET, CNT_MS_NEGATIVE for a failed margin, CNT_DEFAULT_GAMMA_USED).

## 24. Flow simulation (CFD): case, solve, then SEE the field (toolset flow)

Low speed only here (Mach < 0.3, native lattice-Boltzmann \`llull-compute flow\`); 0.3..5 is the compressible solver; a forced solver outside its range is CFD_REGIME_MISMATCH. Lengths are metres.

1. Case: \`create_cfd_case id=c1 entityIds='["body"]' freestream='{"speedMS":30}' reference='{"areaM2":0.8,"lengthM":1.2}'\` (give exactly one of mach / speedMS; domain rule external_aero | buildings | custom;
   quality draft | standard | fine) → \`prepare_cfd_case caseId=c1\` (pass / warn / fail list: watertight, small features, domain, blockage, memory; fix every fail first).
2. Solve: \`llull cfd_solve caseId=c1\` (device cpu default = deterministic f64; gpu | auto = wgpu f32, CFD_GPU_UNAVAILABLE warning without an adapter; --progress prints drag samples; \`cfd_stop caseId=c1\`
   cancels). No binary: CFD_SOLVER_MISSING. \`gridStudy=true\` solves n, n/2, n/4 and records the Richardson / GCI value. Then \`cfd_report caseId=c1\` (Cd, Cl, per-body forces) and \`check_cfd\`.
3. Queries on the recorded field (all refused unless the result is recorded, trusted and current: CFD_NO_RESULT, CFD_RESULT_MISSING, CFD_RESULT_HASH_MISMATCH, CFD_RESULT_STALE = the case or geometry
   changed, solve again):
   - \`cfd_probe caseId=c1 points='[[x,y,z]]'\` values at world points.
   - \`cfd_slice caseId=c1 origin='[0,0,0.3]' normal='[0,1,0]' field=speed\` (speed | p | cp | ux | uy | uz; spacingM, extentM) stores an LLSL file: its hash is data.file.sha256 (read it with --json).
   - \`cfd_streamlines caseId=c1 rake='{"kind":"line","start":[-1,0,0.2],"end":[-1,0,0.8],"count":16}'\` (rake line | plane | sphere | points, at most 4096 seeds; device auto | gpu | cpu, cpu = deterministic)
     stores an LLST file: data.file.sha256.
4. See it: either \`cfd_render caseId=c1 slice='{"origin":[0,0,0.3],"normal":[0,1,0]}' streamlines='{"rake":{...}}' view=right --save flow.png\` (one call; render_view params otherwise), or the file flow: run
   cfd_slice / cfd_streamlines, then \`render_view overlay=cfd overlayOptions='{"cfd":{"caseId":"c1","sliceFile":"<sha256>","streamlinesFile":"<sha256>"}}' --save flow.png\`. Orthographic views only;
   the overlay is drawn over the surface (not occluded) with a legend (field, unit, range). A file from another result is CFD_RESULT_STALE, an absent one CFD_RESULT_MISSING: the overlay draws nothing and
   detail.note names the code; run the query again.
   The body itself: \`cfd_surface caseId=c1\` (data.file.sha256, fields cp / p) then add \`"surfaceFile":"<sha256>","surfaceField":"cp"\` to the overlay options: front-facing triangles coloured by the field, legend included.
5. Report only what the run proved: converged true / false, grid study GCI, never "the exact value". Results are reviewRequired.

## 25. Flight: multirotor and aero vehicles with a controller in the loop (toolset flight, 13 FLT)

\`llull list flight\` shows the set. Everything is deterministic and read-only (replays bit-identical); units: metres, seconds, rev/min, kg; the world is Z up.

1. Vehicle: \`add_rigid_body entityIds=[…]\` (the airframe, free: not fixed; give massKg / inertiaKgM2 when known) → \`add_rotor\` per rotor (body, hub, axis, spin cw | ccw, rpm, diameter in METRES, and
   thrustCoefficient + powerCoefficient + source, or a table; the coefficients are never defaulted from memory) → \`add_flight_controller body=… maxRpm=…\` (rateHz default 400: the physics timestep must
   divide 1/rateHz) → optional \`set_body_drag\`, \`add_battery\` (source required) + \`add_flight_powertrain battery rotors motor | datasheet\`, \`generate_aero_table\` for lifting surfaces.
2. Scenario: \`define_flight_scenario body controller durationS setpoints='[{"t":0},{"t":4,"position":[0,0,1]}]' wind='{"gusts":[{"startS":6,"durationS":1,"peak":[3,0,0]}]}'\` (first set-point at t = 0;
   position is the OFFSET from the start in metres; the scenario id is affected[0]; omit controller for an open-loop flight).
3. Before flying: \`trim_flight scenario airspeedMps=…\` (steady flight, rotor speeds inside minRpm..maxRpm), \`linearize_flight\`, \`estimate_endurance\` (hover endurance of a powertrain).
4. Fly: \`run_flight scenario=f1\` (detail summary | series | poses; sampleRate, timestep). Read data.attitude, tracking, events (recovery time per set-point change or gust), control.thrustMargin and
   saturationFraction, power, per-rotor figure of merit and battery. FLT_OUTSIDE_VALIDATED_RANGE = a rotor left the advance-ratio range of its coefficients; FLT_RUN_TOO_LONG = over 600 000 physics steps
   (raise timestep or cut durationS).
5. Judge: \`flight_report scenario=f1 [limits='{"maxAttitudeDeg":30}'] [timestepCheck=true]\` gives PASS | MARGINAL | FAIL per named check (thrust_margin >= 0.3, saturation_fraction <= 0.05,
   max_attitude_deg <= 45, final_position_error_m <= 0.1, recovery_time_s <= 5, battery_final_soc >= 0.2; limits are the owner's: say which defaults were used, data.limitsDefaulted).
   minEnduranceS is checked only when given (FLT_ENDURANCE_SHORT). timestepCheck adds the observed order and GCI of the max tilt.
6. See it: \`llull run_flight scenario=f1 detail=poses\` carries data.poses (centre of mass + rotation per sample, document units); \`render_motion flightScenario=f1 frames=6 trace='["airframe"]'
   view=front --save f1.png\` replays the SAME run (controller in the loop) as a frame grid with the path trace. Hand the loads to structures with \`export_flight_loads\` (inertial relief, analysis toolset).
`;
