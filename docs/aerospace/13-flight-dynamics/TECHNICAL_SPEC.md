# Gap 13 FLT — Technical specification

Specification 2026-11-02; FLT-M1 built 2026-11-07 (§13); FLT-M2 built 2026-11-08 (§14); FLT-M3 built 2026-11-09 (§15). Ids `TR-FLT-nn`. Validation cases in [validation/README.md](validation/README.md).

## 1. Current state in llull (audit 2026-11-02, source read, nothing executed)

| Area            | What exists                                                                                                                                                                                                                                                   | Limit for flight                                                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rigid bodies    | `add_rigid_body`, `add_body_joint`, `simulate_motion`, `plot_simulation`, `render_motion`, `inspect_dynamics` (`packages/domain-dynamics/src/commands/*`). A non-fixed body with no joint is free: `packages/physics-mujoco/src/mjcf.ts` emits `<freejoint/>` | Fine as the 6-DOF integrator (MuJoCo 3.16 WASM, RK4 default; ≤ 600 s, ≤ 1e6 steps, ≤ 6001 samples)                                                                                                                                                                                                                                        |
| Propellers      | `add_propeller`: T = Ct·ρ·n²·D⁴, P = Cp·ρ·n³·D⁵, Q = P/(2πn); optional [J, Ct, Cp] table, PCHIP, `airspeedMps`, warning `FPR_OUTSIDE_VALIDATED_RANGE` (`sim/forceLaws.ts`, `sim/propellerTable.ts`, `core/src/model/dynamics.ts`)                             | `thrustDirection` is a **fixed world vector** applied at the rotor COM; `airspeedMps` is a constant; the load callback's `SimulationState` holds joint positions / velocities only, **no body pose or twist** (`packages/core/src/dynamics/physicsEngine.ts`). docs/DYNAMICS.md: "static (no forward speed) … no blade-element model yet" |
| Motors / servos | `add_motor`: torque curve or speed governor (PD servo, `targetVelocity`, `maxForce`, gain schedule `servoSchedule.ts`)                                                                                                                                        | No electrical model, no battery, no position-setpoint scenario for a wing pivot                                                                                                                                                                                                                                                           |
| Reactions       | per-joint force / moment, peaks and times (`sim/reactions.ts`, `reactionsView.ts`)                                                                                                                                                                            | No export to FEA (FR-RBD-12 in docs/physics/10 is specified, not built)                                                                                                                                                                                                                                                                   |
| Aero            | `standard_atmosphere`, `analyze_airfoil`, `analyze_wing`, `analyze_vortex_lattice` / native `vortex_lattice_solve`, `drag_buildup`, `compute_aero_drag` (`packages/domain-aero/src/aerodynamics`)                                                             | One free-stream condition per call, inviscid, no stall, no per-panel force output in the model frame, no table sweep                                                                                                                                                                                                                      |
| CFD             | `create_cfd_case` … `cfd_solve` (native LBM D3Q19 + Smagorinsky, CPU / wgpu; `solver/crates/llull-flow-lbm`)                                                                                                                                                  | Steady / time-averaged; no rotating parts or actuator disks (12 CFD V2)                                                                                                                                                                                                                                                                   |
| V&V             | `compare_to_expected`, `check_convergence`, `check_timestep_convergence` (`packages/domain-cae/src/vnv/*`)                                                                                                                                                    | Reusable as is                                                                                                                                                                                                                                                                                                                            |

## 2. Target architecture

- **Plugin**: extend `packages/domain-dynamics` (toolset `assembly`, new toolset view `flight`) — flight is rigid-body
  dynamics plus force laws; a separate plugin would duplicate the body / joint model (L10: new capability in its plugin).
- **Core port change (the one core change)**: `PhysicsEngine` load callbacks receive, per body, the world pose
  (position, quaternion) and twist (linear and angular velocity, world and body frame) — `SimulationState.bodies`. Force
  laws return wrenches **in the frame they declare** (`frame: 'world' | 'body'`); the engine rotates body-frame wrenches
  with the step-midpoint pose (same midpoint rule as `applyLoads` today). TR-FLT-01.
- **Controller loop**: a fixed-rate discrete controller (default 400 Hz, physics 1–2 kHz) evaluated between physics
  substeps inside the engine adapter; state is plain data in the run (pure, seeded, deterministic, FR-FLT-16).
- **Native path**: the controller, mixer, wind and battery laws are pure TS first (they are cheap); the 6-DOF loop stays
  in MuJoCo. A Rust `llull-flight` crate is a later option only if profiling shows the TS callbacks dominate (C7: do not
  port a working part without cause).
- **SITL bridge**: a server host transport (`server/src/flight/sitlBridge.ts`), localhost UDP / process spawn only,
  never a command side effect (L6, AF-41 offline). The command `sitl_bridge` validates and reports (read-only; it records nothing until `record_flight_run` exists); the host runs it. The vehicle is integrated by the bridge's RK4 (default) or by a stepped engine session (`--integrator engine`, `PhysicsEngine.session`; `SITL.md`).
- Laws: commands pure (L1/L3), document = recipe (L8) — the vehicle, aero tables and scenarios are document data and
  regenerate with the design parameters.

## 3. Data model (sketch)

```ts
// packages/domain-dynamics/src/model/flight.ts (plugin document slice `flight`)
interface FlightVehicle {
  id: string;
  bodyIds: string[];
  referenceBodyId: string;
  frame: 'FRD' | 'FLU';
}
interface Rotor {
  id: string;
  bodyId: string;
  hubPoint: Vec3;
  axisBody: Vec3;
  spin: 'cw' | 'ccw';
  diameterM: number;
  table: { rows: [J: number, ct: number, cp: number][]; source: SourceRef; grade: 'A' | 'B' | 'C' };
  hForceCoeff?: number;
  motorId: string;
}
interface Motor {
  id: string;
  kv: number;
  resistanceOhm: number;
  noLoadCurrentA: number;
  escEfficiency: number;
  maxCurrentA: number;
}
interface Battery {
  id: string;
  cells: { series: number; parallel: number };
  ocv: [soc: number, volt: number][];
  internalResistanceOhm: number;
  capacityAh: number;
  cutoffVoltPerCell: number;
  source: SourceRef;
}
interface AeroSurface {
  id: string;
  bodyId: string;
  refPoint: Vec3;
  refAreaM2: number;
  refChordM: number;
  pivotJointId?: string;
  table: AeroTable;
}
interface AeroTable {
  alphaDeg: number[];
  pivotDeg?: number[];
  cl: number[][];
  cd: number[][];
  cm: number[][];
  validity: { alphaDeg: [number, number]; reynolds: [number, number] };
  provenance: 'vlm+polar' | 'cfd' | 'measured';
  unverified: boolean;
}
interface BodyDrag {
  bodyId: string;
  cdaM2: Vec3;
} // per body axis
interface Wind {
  steady: Vec3;
  gusts: { t0: number; duration: number; peak: Vec3 }[];
  turbulence?: { model: 'dryden'; intensity: number; seed: number };
}
interface Controller {
  kind: 'cascaded_pid';
  rateHz: number;
  loops: PidLoop[];
  mixer: number[][];
  outputs: OutputChannel[];
}
interface Scenario {
  id: string;
  durationS: number;
  setpoints: { t: number; position?: Vec3; yawDeg?: number; pivotDeg?: Record<string, number> }[];
  wind?: Wind;
  initialSoc: number;
}
```

Document version: plugin slice added with an empty default; no migration of existing documents (owner rule: no
backward-compat shims).

## 4. Commands

| Command                             | Kind                                                | Params sketch                                                        | Notes / failures                                                                                                                                                                                               |
| ----------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `define_flight_vehicle`             | mutating                                            | bodyIds, referenceBodyId, frame                                      | `FLT_BODY_NOT_FREE` if the reference body has a joint to ground                                                                                                                                                |
| `add_rotor`                         | mutating                                            | bodyId, hubPoint, axis, spin, diameter, table \| tableRef, motorId   | replaces `add_propeller` for free flight; `FLT_TABLE_SOURCE_MISSING`                                                                                                                                           |
| `add_flight_motor`, `add_battery`   | mutating                                            | §3 fields + source                                                   | `FLT_ECM_INVALID` (OCV not monotone)                                                                                                                                                                           |
| `generate_aero_table`               | mutating                                            | surfaceEntityIds, alphaRange, pivotRange, polar (section CL/CD vs α) | runs VLM per (α, pivot) through `ctx.registry` (`vortex_lattice_solve` native when large), adds viscous CD and stall from the polar; result `provenance: 'vlm+polar'`, `unverified` unless the polar is graded |
| `add_aero_surface`, `set_body_drag` | mutating                                            | §3                                                                   | `FLT_AERO_TABLE_RANGE`                                                                                                                                                                                         |
| `set_wind`                          | mutating                                            | §3 `Wind`                                                            | seeded, deterministic                                                                                                                                                                                          |
| `add_flight_controller`             | mutating                                            | loops, gains, mixer, limits, lags                                    | `FLT_MIXER_RANK` if the mixer cannot command the 4 axes                                                                                                                                                        |
| `define_flight_scenario`            | mutating                                            | §3 `Scenario`                                                        |                                                                                                                                                                                                                |
| `run_flight`                        | read-only (records nothing)                         | scenarioId, timestep, detail                                         | returns series + report; `FLT_DIVERGED` (attitude > 90° or NaN) with the time and state                                                                                                                        |
| `record_flight_run`                 | mutating                                            | summary from a host run                                              | same trust model as `record_cfd_results`                                                                                                                                                                       |
| `flight_report`                     | read-only                                           | runId                                                                | verdicts vs limits (thrust margin ≥ 30 %, saturation < 5 %, battery cut-off not reached …, all named and overridable)                                                                                          |
| `trim_flight`, `linearize_flight`   | read-only                                           | condition                                                            | trim state, A/B, eigenvalues + mode labels (built, §17)                                                                                                                                                        |
| `sitl_bridge`                       | read-only (records nothing until record_flight_run) | autopilot: `ardupilot_json` \| `px4`, port                           | host transport (`llull sitl ardupilot\|px4`); `FLT_SITL_TOOL_MISSING` (unused); `FLT_SITL_TIMEOUT` is reported host-side by the bridge (V1)                                                                    |
| `export_flight_loads`               | mutating                                            | runId, at: time \| `peak_load` \| `envelope`                         | creates 14 FLL load cases; see 14 TECHNICAL_SPEC (built in FLL-M2: the run id is the scenario id, FLL-D9)                                                                                                      |

Every command: `defineCommand` + zod params + `@affects @invariant @failure` + happy / failure tests (NON-NEGOTIABLE 2).

## 5. Algorithms

- **Rotor law (TR-FLT-02)**: V_axial = (v_hub_world − w_world) · a_world, with v_hub = v_cg + ω × r and a_world the rotor
  axis rotated by the body quaternion; J = V_axial/(nD); CT, CP by PCHIP in J (existing `propellerTable.ts`); T = CT ρ n² D⁴
  along a_world, Q = CP ρ n² D⁵/(2π) about −spin·a_world; optional H-force = k_H · T · v_inplane (flagged empirical).
  ρ from `standard_atmosphere` at the vehicle altitude.
- **Motor / ESC / battery (TR-FLT-06)**: ω_cmd from throttle; motor dynamics I·dω/dt = Kt·i − Q − b·ω with
  Kt = 60/(2π·Kv) (SI); i from V_esc = Kt·ω + R·i; battery V = OCV(SoC) − R_int·I_total; dSoC/dt = −I/(3600·C).
  The QPROP motor model [R4] is the reference formulation.
- **Aero surfaces (TR-FLT-03)**: local velocity at the reference point (including rotation and wind); α, β; bilinear
  table lookup in (α, pivot); forces in the wind frame rotated to the body; refuse outside validity unless
  `allowExtrapolation` is set (then `unverified`).
- **Wind (TR-FLT-04)**: 1-cosine gust v = (V_peak/2)(1 − cos(2π(t − t0)/T)); Dryden turbulence by filtered white noise
  with a seeded PRNG (`@lib` deterministic RNG).
- **Controller (TR-FLT-05)**: cascaded PID with anti-windup clamp; mixer `u = M · [T, τx, τy, τz]` → per-rotor thrust →
  ω via inverse rotor law; servo channels with rate limits.
- **Integration**: MuJoCo RK4, physics dt default 1 ms, controller at an integer divisor rate; `check_timestep_convergence`
  applies to any run.

## 6. Interop

- ArduPilot JSON SITL (V1): UDP, physics listens on 9002; SITL sends a packet with magic 18458 (16 channels), frame
  rate, frame count and pwm[16] in µs; llull answers JSON with timestamp, imu.gyro, imu.accel_body, NED position and
  velocity, attitude or quaternion; optional airspeed, wind, battery voltage and current [R6][R7].
- PX4 SITL (V1): Gazebo-style lockstep; llull replaces the physics side; `HEADLESS=1` style, external process [R8].
- Flight log export: CSV and a JSON series (same shape as `simulate_motion` series) for plotting tools.

## 7. Surfaces and error codes

CLI first (`llull run_flight …`); UI: replay in the viewport (existing `render_motion`), report panel. Codes:
`FLT_BODY_NOT_FREE`, `FLT_TABLE_SOURCE_MISSING`, `FLT_ECM_INVALID`, `FLT_AERO_TABLE_RANGE`, `FLT_MIXER_RANK`,
`FLT_DIVERGED`, `FLT_SITL_TOOL_MISSING`, `FLT_SITL_TIMEOUT`, warnings `FLT_OUTSIDE_VALIDATED_RANGE`,
`FLT_VORTEX_RING_RISK`, `FLT_GROUND_EFFECT_EMPIRICAL`.

## 8. Budgets

60 s scenario, 4 rotors + 4 surfaces, physics 1 kHz, controller 400 Hz: < 5 s wall on the desktop; memory < 200 MB;
series decimated to ≤ 6001 samples (existing cap) with peaks kept exactly.

## 9. Test strategy

Unit tests per law (rotor, motor, battery, aero table, wind, PID, mixer) against VC-FLT-01..09; golden `build_project`
plans for the reference drone hover and gust scenarios (VC-FLT-07, 09); timestep convergence (VC-FLT-14); contract test
that body-frame thrust rotates with attitude (VC-FLT-03); server test for the SITL bridge with a recorded packet
exchange (VC-FLT-10, no network beyond localhost).

## 10. Delivery plan

| Milestone   | Content                                                                                           | Depends on    |
| ----------- | ------------------------------------------------------------------------------------------------- | ------------- |
| FLT-M1      | Core port: body pose / twist in load callbacks; body-frame rotor law with J from state; body drag | —             |
| FLT-M2      | Controller, mixer, scenario, `run_flight`, `flight_report`                                        | M1            |
| FLT-M3      | Motor / ESC / battery chain, endurance                                                            | M2            |
| FLT-M4      | `generate_aero_table` (VLM sweep + polar), pivoting surfaces, wind and gusts (built, §16)         | M1, 10 AER    |
| FLT-M5      | `export_flight_loads` → 14 FLL (built in 14 FLL-M2, audited); trim and linearisation (built, §17) | M2, 14 FLL-M1 |
| FLT-M6      | SITL bridges (ArduPilot JSON first, then PX4)                                                     | M3            |
| FLT-M7 (V2) | BEMT rotor, dataset replay / identification                                                       | M3            |

## 11. Open questions

- FLT-D1: keep the controller in TS inside the engine adapter, or a Rust crate from the start? **Decided: TS** (§14; measured: a 60 s
  closed-loop flight at 2 kHz runs in 2.6 s, inside the 5 s budget). The controller runs as an in-process actuator block on every physics
  tick, so a Rust sidecar would add one IPC round-trip per tick (120 000 for that flight); a Rust port only pays if the whole loop, physics
  included, moves native.
- FLT-D2: bundle ArduPilot SITL binaries (GPL-3.0) or detect a user install? Default: detect, never bundle (legal check).
- FLT-D3: default rotor table for unknown props: none (refuse) vs a generic APC-like table flagged grade C. **Decided: refuse** (§13).
- FLT-D4..D8 decided with FLT-M1 (§13): world wrenches from the laws, plugin slice `flight`, world twist in the port, constant rotor speed
  until M2, validated J ranges.

## 12. References

See [FUNCTIONAL_SPEC.md §11](FUNCTIONAL_SPEC.md#11-references) and [validation/sources.md](validation/sources.md).

## 13. Implementation status — FLT-M1 (2026-11-07)

**Audit re-verified against main 5a15f6378 (after DRV-M1..M4).** The §1 rows hold for propellers (`thrustDirection` is a world vector,
`airspeedMps` a constant, `SimulationState` had joint state only), rigid bodies and aero. Two rows were out of date: motors now have
datasheet DC / PMSM / stepper / induction models with current, voltage, thermal and an energy ledger (DRV-M1..M4: `add_motor`,
`set_motor_drive`), still no battery; and `add_load_schedule` already applied a world force at a body's centre of mass (no moment). The
load callbacks are composed by wrappers (`withCylinderForces`, `withInstalledLosses`, `withLoadSchedules`) that rebuild
`{ jointForces, bodyForces }`, so the flight wrapper is the outermost one (it is the only one that adds moments).

**Built (TR-FLT-01, TR-FLT-02, the drag part of TR-FLT-03).**

| Item                                                                                                                                                                                                                                                                                                                                                                            | Where                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Port: `BodyKinematics` (world COM position, rotation from t = 0, COM velocity, angular velocity), `SimulationState.bodies` for the bodies of `SimulationModel.bodyStates`, `AppliedLoads.bodyMoments` (world N·m about the COM), `SimulationTrace.bodyVelocity`                                                                                                                 | `packages/core/src/dynamics/physicsEngine.ts`                       |
| MuJoCo: a kinematics pass (`mj_kinematics` + `mj_comPos` + `mj_comVel`) before the loads, COM velocity from `cvel` shifted from the root subtree COM, the step-midpoint rule of the joint state (position + h/2·v, orientation advanced by ω·h/2, velocities extrapolated from the last step), moments into `xfrc_applied[3..5]`; nothing extra runs when `bodyStates` is empty | `packages/physics-mujoco/src/bodyKinematics.ts`, `mujocoPhysics.ts` |
| Slice `doc.flight` `{ rotors, bodyDrag }` (plugin `dynamics`), validated on load by a zod schema plus key / id / body cross-checks                                                                                                                                                                                                                                              | `packages/domain-dynamics/src/flight/{model,document}.ts`           |
| Rotor law: v_hub = v + ω × r, J = (v_hub · a)/(nD), Ct / Cp static or PCHIP table (slopes compiled once per run), T along a at the hub (r × F), reaction -s·Q·a, gyroscopic -ω × (I_s·2πn·s·a); body drag -½ρ·CdA_i·\|v\|·v_i in the body axes                                                                                                                                  | `flight/rotorLaw.ts`, `flight/frames.ts`, `flight/flightLoads.ts`   |
| `add_rotor`, `set_body_drag`; `delete_dynamics_item` removes a rotor by id and cascades a body's rotors and drag                                                                                                                                                                                                                                                                | `commands/flight.ts`, `commands/bodies.ts`                          |
| `simulate_motion` `data.flight` (per rotor: final thrust / torque / power, J min / max / final, samples outside the validated range; per drag body: speed and force; series with detail "series"), the laws re-evaluated on the recorded states; warnings `FLT_OUTSIDE_VALIDATED_RANGE`, `FLT_ENERGY_UNCOUNTED`                                                                 | `flight/flightReport.ts`, `commands/simulate.ts`                    |

**Validation (`tests/unit/flight/`).** VC-FLT-01 (z = -g t²/2 at 2 s, < 1e-6 rel, at engine level and with an idle rotor so the body-state
pass is active), VC-FLT-03 (four rotors tilted 20°: horizontal acceleration g·tan 20° = 3.5693 m/s² within 0.1 %, vertical < 1e-3 m/s²,
attitude held), VC-FLT-04 (7.8404 N, 88.570 W within 0.5 %), VC-FLT-05 (J = 0.267 from a body held at 6.8078 m/s, T = 4.5420 N within
0.5 %, no range warning), VC-FLT-08 (yaw acceleration 0.83333 rad/s² within 1e-6 rel, through the port and through a rotor's reaction
torque). Added closed forms: body-frame thrust of an off-centre rotor (pitch θ = -F r t²/(2 I_yy), position = double integral of
F·R(θ(t))·ẑ, < 1e-5 rel); gyroscopic precession of a gyrostat under a body torque τ (ω_x = (τ/h) sin Ωt, ω_y = (τ/h)(1 - cos Ωt), Ω = h/I,
orientation integrated from the closed form, < 1e-5 per quaternion component; mean precession rate τ/h); terminal velocity under body
drag (z = -(v_t²/g) ln cosh(g t/v_t), < 1e-5 rel); midpoint twist of a jointed body (v = ω × r). A model with no rotor or drag gives
byte-identical `simulate_motion` data (`flightBaseline.test.ts`, hash taken before the change; the FR-FPR-19 legacy hashes are unchanged).
Not in M1: VC-FLT-02 (needs an initial body twist: the scenario of FLT-M2), VC-FLT-06 / 09 (`flight_report` / trim, FLT-M2 / M5).

**Decisions.**

- **FLT-D3 (default rotor table)**: refuse, as proposed. `add_rotor` has no default coefficients; a static pair or a table without a
  source is `FLT_TABLE_SOURCE_MISSING`. Rejected: a generic grade-C APC-like table (it would silently stand in for data nobody measured).
- **FLT-D4 (frame of a law's wrench)**: the engine gives the laws the midpoint pose; the laws rotate their own body-fixed vectors and return
  WORLD forces and moments. Rejected: a `frame: 'world' | 'body'` tag in `AppliedLoads` (every engine would implement the rotation and the
  midpoint pose a second time; one pure-TS place is enough and is testable without an engine).
- **FLT-D5 (where rotors live)**: a plugin slice `doc.flight` owned by the dynamics plugin (L10), referencing `doc.dynamics` bodies by id.
  Rejected: new fields on core `DynamicsModel` / `PropellerLoad` (a core model change for a plugin capability). Cost: rotor ids are checked
  against both id spaces when created, and every plugin command that creates a dynamics record checks the rotors too
  (`idTakenInDynamicsOrFlight`); `add_motion_profile` lives in core and cannot see `doc.flight`, so a profile may still take a rotor's id:
  `delete_dynamics_item` then refuses the ambiguous id instead of removing both, and load validation refuses a rotor key that is also a
  `doc.dynamics` id (hand-edited files). A body referenced by a rotor or a drag is never fixed (load validation); a future `set_body_fixed`
  must cascade or refuse.
- **FLT-D6 (twist frames in the port)**: world angular and linear velocity plus the orientation only; body-frame values are one rotation in
  the law (`flight/frames.ts`). Rejected: both frames in the port (redundant data every engine must keep consistent).
- **FLT-D7 (rotor speed in M1)**: a constant `rpm` per rotor (no spin-up torque, dΩ/dt = 0); the controller (M2) and the motor chain (M3)
  will command it. Rejected: driving it from a motion profile now (a second speed source the controller would have to replace).
- **FLT-D8 (validated range)**: a static pair is validated at |J| <= 0.05; a table over its J span (J below the first row, e.g. descent, is
  held at the first row and flagged). Air density is a per-record constant (default ISA sea level), not yet `standard_atmosphere` at altitude.
- **Energy**: rotor and drag work on the bodies is not integrated into the balance (the engine reports joint work only); a run with energy
  on says so (`FLT_ENERGY_UNCOUNTED`) instead of leaving it unexplained in `balanceErrorJ`.

## 14. Implementation status — FLT-M2 (2026-11-08)

**Built (TR-FLT-05, the steady + gust part of TR-FLT-04, FR-FLT-07 / 08 / 16 for the flight report).**

| Item                                                                                                                                                                                                                                                                                                                                        | Where                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Port: `ActuatorBlock.advance` may return `bodyMoments` (world N·m about the centre of mass); `SimulationBody.initialTwist` (free body: COM velocity + angular velocity at t = 0, world). MuJoCo adds the moments to `xfrc_applied[3..5]` and writes the twist into the freejoint `qvel` (`body_dofadr`)                                     | `packages/core/src/dynamics/physicsEngine.ts`, `packages/physics-mujoco/src/mujocoPhysics.ts` |
| Quaternion product / relative rotation moved from the adapter to `@lib/quaternion` (shared by the adapter and the controller, not duplicated)                                                                                                                                                                                               | `packages/core/src/lib/quaternion.ts`                                                         |
| Slice `doc.flight.controllers`, `doc.flight.scenarios` (optional tables), load validation (schema + keys, rotors on the body, set-point order, controller of the scenario's body); `delete_dynamics_item` removes them and cascades body -> rotors -> controllers -> scenarios                                                              | `flight/{controlModel,model,document}.ts`, `commands/bodies.ts`                               |
| Cascaded PID: position (P, speed limits) -> velocity (PID, m/s² out) -> thrust vector m(a - g) with a tilt limit -> attitude set-point (thrust axis along it, heading) -> quaternion error (P) -> body rate (PID, rad/s² out, rate limits) -> τ = Jα + ω × Jω; derivative on the measurement, conditional integration + clamp (anti-windup) | `flight/controller.ts`                                                                        |
| Mixer: effectiveness B (4 × N: collective along the mean rotor axis, r × a - s·κ·a with κ = Cp·D / (2π·Ct) at J = 0), pseudo-inverse Bᵀ(BBᵀ)⁻¹ or an explicit matrix, rank of B·M (FLT_MIXER_RANK), allocation giving up yaw first then clamping; thrust -> rpm by the inverse rotor law at J = 0                                           | `flight/mixer.ts`                                                                             |
| The loop as an engine actuator block: controller every 1/rateHz (whole physics steps, FLT_CONTROL_RATE), first-order rotor lag, every rotor's wrench under the wind, exact per-step peaks / integrals / counts in the aux state; combined with a datasheet-motor block when the model has one                                               | `flight/flightBlock.ts`, `flight/flightRun.ts`                                                |
| Wind: steady + 1-cosine gusts on the scenario, on rotor inflow and body drag                                                                                                                                                                                                                                                                | `flight/wind.ts`, `flight/flightLoads.ts`                                                     |
| Metrics (attitude / rate peaks, tracking, events + recovery, saturation, thrust margin, shaft energy / power, per-rotor final state, figure of merit, J validity, `defaulted` -> `unverified`), verdict PASS / MARGINAL / FAIL against named limits, timestep check (GCI of the max tilt over dt, dt/2, dt/4)                               | `flight/{flightMetrics,flightVerdict}.ts`, `commands/flightRun.ts`                            |
| Commands `add_flight_controller`, `define_flight_scenario` (mutating), `run_flight`, `flight_report` (read-only, kernel-optional)                                                                                                                                                                                                           | `commands/flightControl.ts`, `commands/flightRun.ts`                                          |
| Validation plans `sc-flt-01-hover`, `sc-flt-02-gust` (golden pins + replay equality)                                                                                                                                                                                                                                                        | `validation/plans/`, `tests/golden/fltPlans.test.ts`                                          |

**Validation (`tests/unit/flight/flightClosedLoop.test.ts`, MuJoCo 3.16, dt 0.5 ms, controller 400 Hz).** VC-FLT-09: the reference quad,
knocked at t = 0 (0.36 m/s, 0.37 rad/s), returns to a hover at 4082.56 rpm per rotor (expected 4082.5), 2.73364 N and 19.0122 W per rotor,
76.049 W shaft and 51.31 W ideal in total (gate 0.1 %, spec tolerance 1 %); with the controller update disabled the same test fails (the
vehicle tumbles: FLT_DIVERGED at 4.53 s). VC-FLT-06: static APC 10x4.7 at 6528 rpm: 7.84039 N, 88.5698 W, ideal 62.3082 W, FM 0.70349 (gate
0.5 %). VC-FLT-07: 3 m/s 1-cosine gust of 1 s in hover: max tilt, recovery, saturation fraction and verdict present and finite, two runs
bit-identical (JSON). Independent oracle: in a steady 3 m/s wind the settled tilt (20 s) is 0.57757° against
atan(½ρ·CdA·v² / m g) = 0.57768° (gate 0.1 %), tilting into the wind (negative pitch for a +x wind, positive roll for +y). Gust run: measured max tilt 0.3967°, the position error stays inside the 0.1 m band (recovery 0 s), saturation 0, verdict
PASS. VC-FLT-14: the gust's max tilt at 0.5 / 0.25 / 0.125 ms converges monotonically (0.396719 / 0.396723 / 0.396726°, observed order 0.97) with a GCI of 7.9e-6 (gate 1 %). VC-FLT-02:
torque-free body (I = 0.01 / 0.02 / 0.03 kg·m², 1 rev/s plus 1e-3 rad/s perturbation, 10 s, zero gravity): |H| drift < 1e-6 on all three
axes, spin about the intermediate axis reverses, the other two stay within 1 %. Also: step response (1.5 m offset + 30° heading: final
error < 2 cm and < 0.5°), initial twist (x = v t to 1e-9), saturation (maxRpm 4400: thrust-margin and saturation checks FAIL), a
sign-inverted mixer (run_flight FLT_DIVERGED, flight_report FAIL), refusals (FLT_SCENARIO_UNKNOWN, FLT_CONTROL_RATE, FLT_RUN_TOO_LONG incl.
the timestep-check budget, FLT_BODY_NOT_FREE, FLT_NO_ENGINE). Pure laws in `flightControlLaws.test.ts` (mixer inverse of a quad X, ranks,
yaw-first allocation, gust shape, attitude algebra, verdict bands, block composition, controller trim and anti-windup).

**Decisions.**

- **FLT-D9 (flight_report without runId)**: `flight_report` takes the scenario and re-runs it exactly as `run_flight` (deterministic,
  read-only) instead of reading a stored run by `runId`: `run_flight` records nothing (§4), storing traces would grow the document and a
  history replay would re-simulate them. `record_flight_run` stays the path for host runs (SITL, M6). Rejected: a mutating `run_flight`
  that stores its summary.
- **FLT-D10 (where the loop runs)**: the controller, mixer, lags and every rotor live in an engine `ActuatorBlock` (the existing port for
  stateful actuators: `advance` once per step at the midpoint state, state in `aux`), which needed `bodyMoments` in its output. The rotors
  leave the pure `loads` callback during `run_flight` (body drag stays there); `simulate_motion` keeps the M1 path unchanged. Rejected: a
  stateful `loads` closure (the port requires it pure) and a second engine loop in the adapter.
- **FLT-D11 (gains)**: normalised gains (the velocity loop outputs m/s², the rate loop rad/s²; the mass and the reference body's inertia
  come from the model), so the defaults fly any multirotor size; every defaulted input is listed in the record and in the results'
  `defaulted`, which makes them `unverified` (FR-FLT-08). Rejected: raw N / N·m gains (no default can suit every vehicle).
- **FLT-D12 (set-points)**: piecewise-constant holds; `position` is the offset of the centre of mass from its start, in metres, world axes
  (Z up); `yawDeg` the heading about world Z from the start heading; the first set-point is at t = 0. Rejected: absolute document
  coordinates (an agent does not know the centre of mass) and ramps (a step is the standard response test; a ramp can be a later field).
- **FLT-D13 (wind in M2)**: steady + 1-cosine gusts on the scenario now, because VC-FLT-07 / 14 need a gust; Dryden turbulence and a
  document-level `set_wind` stay in M4. The wind acts on rotor inflow and body drag through the air-relative body state.
- **FLT-D14 (mixer)**: default pseudo-inverse of the geometry; allocation gives up yaw before clamping (roll / pitch / thrust keep
  priority); `FLT_MIXER_RANK` is checked when the controller is added (arms about the hub centroid, no mass properties needed) and again
  at run time about the actual centre of mass. Rejected: a fixed quad-X table (no hexa / octo / tilted rotors).
- **FLT-D15 (thrust margin, verdict bands)**: thrust margin = 1 - weight / Σ T(maxRpm, J = 0) along the thrust axis (share of the maximum
  thrust left at hover; 0.3 = T/W 1.43). A check passing within 10 % of its limit is MARGINAL. Default limits: margin >= 0.3, saturation
  <= 5 %, tilt <= 45°, final error <= 0.1 m, recovery <= 5 s; all overridable, `limitsDefaulted` lists the defaults used.
- **FLT-D16 (start state)**: controlled rotors start at the speed of the first controller update at rest (trimmed), not at 0 rpm, so a run
  measures the flight, not a spin-up transient. Rotors the controller does not command keep their own `rpm`.
- **FLT-D17 (divergence)**: `run_flight` refuses a closed loop whose thrust axis passes 90° (FLT_DIVERGED, time and state in the error
  detail, §4); `flight_report` gives a FAIL verdict with a `diverged` check instead, so an owner still gets "will it fly: no".
- **FLT-D18 (vehicle)**: no `define_flight_vehicle` yet: the controller and the scenario name one free body, and a body with other bodies
  jointed below it is refused (`FLT_VEHICLE_MULTIBODY`): the controller's mass, centre of mass and inertia would otherwise silently differ
  from the dynamics. Multi-body vehicles (servo-pivoted wings) come with FLT-M4.
- **FLT-D19 (anti-windup, review round 1)**: the allocation reports a clamped rotor and a yaw cut (λ < 1) separately. A clamp holds every
  integrator; a yaw cut holds only the yaw-rate integrator, because thrust, roll and pitch were still delivered. Test: a yaw channel
  saturated on > 90 % of the updates in a 5 m/s steady wind still trims the drift to < 2 cm (holding every integrator left 0.20 m of drift
  and 1.1 m of sag).
- **FLT-D20 (mixer conditioning)**: a full-rank layout is still refused when nearly singular (`FLT_MIXER_ILL_CONDITIONED`): the smallest
  pivot of the Gram matrix of B (thrust row scaled to unit length, the three torque rows by one common factor so a weak axis stays weak)
  under 1e-8 of the largest. Four rotors 0.01 mm off a line are refused, 1 mm off pass; a quad X scores about 8e-3.
- **FLT-D21 (divergence signal)**: the port exports `SimulationDivergedError` (with the time); the MuJoCo adapter throws it and
  `run_flight` maps it to `FLT_DIVERGED` by class, never by message text. MuJoCo resets a state whose acceleration or velocity explodes
  (its own instability guard), so in practice a flight diverges through the 90° tilt check.
- **FLT-D22 (report sampling and budget)**: `flight_report` takes the same `sampleRate` as `run_flight` (the recovery times are read on the
  samples, so they agree only at equal rates); a timestep check refuses when its three runs together exceed 600 000 steps
  (`FLT_RUN_TOO_LONG` with the summed count), before anything is flown.
- **Budgets**: at most 600 000 physics steps per run (FLT_RUN_TOO_LONG; a timestep check flies its finest run first) and 6001 samples;
  peaks, integrals and counts are exact per step, recovery uses the samples (50 Hz default). Measured: the 60 s hover at 2 kHz runs in 2.6 s (budget 5 s, §8).

**FLT-M2b (host / UI, built).** Toolset `flight` in `@protocol/toolsets` (controller, scenario, battery / powertrain, aero table, endurance,
`run_flight`, `flight_report`, `trim_flight`, `linearize_flight`; the rigid-body tools stay in `assembly`). `run_flight` `detail: "poses"` adds
`data.poses` (centre of mass in document units + rotation from the start, per sample, the shape of `simulate_motion` detail "poses", one helper
`sim/posesOfTrace.ts`); `render_motion` `flightScenario` replays that run (the flight's own duration, `timestep` / `sampleRate` as `run_flight`).
UI: the Flight sidebar panel (`src/ui/panels/flight/`: scenarios, Fly = `run_flight` + `flight_report` as read-only queries on one document,
verdict, metrics, tracking charts, checks, replay scrubber) and a path overlay with a replay marker in the 3D and 2D viewports. Desktop check: owner (VIS-HUMAN).

**Not in M2 / remainder.** Later milestones: motor / ESC / battery chain (M3), aero tables, pivot servos and Dryden turbulence (M4),
trim / linearisation and `export_flight_loads` (M5), SITL (M6).

## 15. Implementation status — FLT-M3 (2026-11-09)

**Built (TR-FLT-06, FR-FLT-06 and the battery part of FR-FLT-07 / 08).**

| Item                                                                                                                                                                                                                                                                                                                  | Where                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Slice `doc.flight.batteries` / `doc.flight.powertrains` (optional tables), load validation (schema, keys, OCV curve, battery / rotor references, one powertrain per battery and per rotor, shared id space); `delete_dynamics_item` removes them and cascades battery -> powertrain, rotor -> powertrain              | `flight/{powerModel,powerDocument,model,document}.ts`    |
| Pack law: V = OCV(SoC) - R_int·I, P_bus = V·I solved in closed form I = (OCV - sqrt(OCV² - 4·R_int·P)) / (2·R_int) (a pack that cannot deliver P = OCV² / 4R is a cut-off), SoC from the charge drawn; OCV linear in SoC between the table points, inverse lookup for the cut-off floor                               | `flight/powerChain.ts`                                   |
| Motor + ESC: the DC datasheet of add_motor (kt, R, I0): i = Q/kt + I0, V = kt·ω + R·i; ESC input power V·i / η, throttle = V / V_pack; speed cap when V_motor > V_pack from the positive root of kt·ω + R·(c·ω²/kt + I0) = V (propeller torque ∝ ω² at fixed J)                                                       | `flight/powerChain.ts`                                   |
| The chain inside the flight block: per physics step the shaft torque of every fed rotor -> motor current / voltage -> bus power -> pack current, SoC, energy, minimum voltage, peak current, peak throttle, over-current and voltage-limited step counts in the aux state; the low-voltage cut-off stops the motors   | `flight/{powerBlock,flightBlock}.ts`                     |
| Battery metrics per powertrain (charge in mAh, energy in Wh, mean / peak / final current, sag, cut-off time, `enduranceS` = cut-off time, or run time + remaining time at the final current down to the SoC floor where OCV = cut-off + R·I), warnings, series, verdict checks `battery_final_soc` / `battery_cutoff` | `flight/{batteryMetrics,flightMetrics,flightVerdict}.ts` |
| `estimate_endurance`: steady discharge at fixed rotor speeds (hover) along the OCV curve with sag, to cut-off / empty / pack-power / motor-voltage, with the momentum-theory hover power and the capacity / current bound                                                                                             | `flight/endurance.ts`, `commands/flightEndurance.ts`     |
| Commands `add_battery`, `add_flight_powertrain` (mutating), `estimate_endurance` (read-only); `run_flight` / `flight_report` gain `data.battery` and the `minFinalSoc` limit                                                                                                                                          | `commands/{flightPower,flightEndurance,flightRun}.ts`    |
| Validation plan `sc-flt-03-endurance` (golden pins + replay equality)                                                                                                                                                                                                                                                 | `validation/plans/`, `tests/golden/fltPlans.test.ts`     |

**Validation (`tests/unit/flight/flightPowerCommands.test.ts`, `flightPowerRun.test.ts`, MuJoCo 4.0, dt 2.5 ms).** Closed forms written in the
tests, independent of the implementation: hover of the 1.115 kg quad from its weight: 4082.5 rpm, 76.04 W shaft, momentum-theory ideal 51.31 W,
FM = Ct^1.5 / (Cp·sqrt(π/2)) = 0.6747 (1e-9); bus power Σ V·i / η from kt = 60/(2π·Kv), R, I0 (1e-9); V·I = P at the pack terminals.
Endurance on an ideal flat pack (R = 0) is capacity / current to 0.2 % (5.6 Ah at 14.8 V); with sag and the sloping OCV curve it matches an
independent 1 s integration written in the test to 0.5 %. Flown: the mean battery current of a closed-loop hover is the analytic hover current
within 2 % (final current within 1 %), mAh = A·s/3.6 and SoC = 1 - Q/C (1e-9), the lowest voltage is OCV - R·I (0.1 %); a 10 mAh pack reaches
its cut-off at capacity / current (3 %) and the motors stop (zero thrust, FLT_BATTERY_CUTOFF, report FAIL with `battery_cutoff`); a run that
stays above the cut-off extrapolates the endurance at the final current (ideal pack: capacity / current, 1 %); a 1S pack cannot spin the hover
speed and the thrust follows an independent bisection of the motor voltage equation (1 %, FLT_PACK_VOLTAGE_LIMITED); a motor over its peak
current warns FLT_MOTOR_CURRENT_LIMIT. With the powertrain code mutated (resistance ignored, speed cap removed, cut-off removed) five of these
tests fail. Sample pack of VC-FLT-11 (plan `sc-flt-03-endurance`: 4S 5.6 Ah, R_int 40 mΩ, 920 Kv class motors, ESC 95 %, 5 W avionics; grade C
inputs): hover 104.0 W electrical, 6.286 A at 16.55 V, throttle 0.297, endurance 2813.6 s (46.9 min) to the 3.0 V per cell cut-off against
3207 s for capacity / current. The bench measurement of VC-FLT-11 (hover current of the real 1.115 kg airframe) is still open: the chain is
verified against closed forms, not against a measured pack.

**Decisions.**

- **FLT-D23 (one powertrain record, not `add_flight_motor`)**: §4 listed `add_flight_motor` + `add_battery`. A motor of `doc.dynamics` is bound
  to a joint (it would drive that joint in `simulate_motion`), and a free-flight rotor has none; llull has one motor model (the DC datasheet:
  schema, consistency check, `kt`, `R`, `I0`), so the powertrain takes either a stored direct-drive dc motor (`motor`, copied) or an inline
  `datasheet` checked like `check_motor_data`, and `add_flight_powertrain` connects battery, motors and rotors. A brushless motor is entered as
  its Kt (60 / (2π·Kv)), R and I0. Rejected: a second `Motor` record with its own law; a rotor `motorId`.
- **FLT-D24 (units)**: pack-level numbers in explicit units: `capacityMah` of the whole pack, `internalResistanceOhm` of the whole pack,
  `cutoffVoltPerCell` and the OCV curve per cell. §3's `cells.parallel` is not stored: parallel strings only change the pack capacity and
  resistance, which the caller states for the pack (a 4S2P of 2800 mAh cells is `cellsSeries` 4, `capacityMah` 5600).
- **FLT-D25 (quasi-static motor)**: the current follows the torque algebraically (i = Q/kt + I0; no winding inductance, no rotor spin-up
  I·dω/dt in the chain); the rotor speed dynamics stay the controller's first-order lag `motorTimeConstantS` (FLT-D7). §5's dω/dt equation is
  left for FLT-M7 with the BEMT rotor. The ESC efficiency is one constant (no efficiency map).
- **FLT-D26 (voltage limit and cut-off)**: a rotor whose motor needs more voltage than the pack gives is held at the speed the pack sustains
  (terminal voltage of the previous step; FLT_PACK_VOLTAGE_LIMITED); at the low-voltage cut-off, an empty pack or a pack that cannot deliver the
  power, the motors stop and stay stopped (FLT_BATTERY_CUTOFF, a failing `battery_cutoff` check): the flight ends in the simulation, so a run
  past the cut-off shows the fall. A battery feeds one powertrain and a rotor belongs to one.
- **FLT-D27 (defaults flagged)**: without `ocv` a typical LiPo rest curve is used, without `cutoffVoltPerCell` 3.3 V, without `escEfficiency`
  0.95; each is listed in `defaulted` and makes the run `unverified` (FR-FLT-08). An OCV curve that does not run from SoC 0 to 1, whose SoC is
  not increasing or whose voltage decreases, or a cut-off at or above the full-charge voltage is `FLT_ECM_INVALID`.
- **FLT-D28 (reserve limit)**: `flight_report` gains `minFinalSoc` (default 0.2, MARGINAL within 10 %): the check `battery_final_soc` is
  `not_applicable` without a powertrain. This adds one check and one limit to every report (the golden pins of the M2 plans were updated).

**Not in M3 / remainder.** Motor thermal limits and ESC efficiency maps, Peukert / temperature dependence of the cell, the bench measurement of
VC-FLT-11, a minimum-endurance limit in `flight_report`, a viewport trace of SoC, and non-dc motors (PMSM / stepper data cannot yet feed the chain).

### 15.1 As built (FLT-M3b, 2026-11-19)

**Built.** New optional fields only; absent = the M3 results bit-identical (the six `sc-flt-*` goldens are unchanged, no new command).

| Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Peukert drain: `add_battery` `peukertExponent` k in [1, 2] and `peukertRatedHours` H (required when k ≠ 1: FLT_PEUKERT_RATING_MISSING); the SoC drains at I·(I / I_rated)^(k−1), I_rated = C / H, so a constant I gives C_eff = C·(I_rated / I)^(k−1); the charge drawn (mAh, Wh) stays ∫I dt; one law (`drainCurrentA`) for run_flight, `remainingS` and estimate_endurance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `flight/{powerModel,powerChain,powerBlock,endurance}.ts`, `commands/flightPower.ts`                                           |
| ESC efficiency map: `add_flight_powertrain` `escEfficiencyMap` { throttle[], currentA[], efficiency[throttle][current] } in place of the constant (one or the other), bilinear (`interp1` per axis), end values held; the throttle V_motor / V_terminal depends on the bus power, so `solveChain` solves the fixed point V = V_t(P(V)) as a bracketed root (highest root on [OCV / 2, OCV], bisection to float exhaustion; a root at the collapse voltage is a pack that cannot deliver); a residual over 1e-9 V per V of OCV is FLT_ESC_MAP_NO_FIXED_POINT (warning in run_flight / trim_flight, summary + `escMapUnsolvedSteps` in estimate_endurance); run_flight, trim_flight and estimate_endurance call the same `solveChain`; FLT_ESC_MAP_INVALID                                                                                                                                                      | `flight/powerChain.ts`, `flight/{powerBlock,endurance,trimPower}.ts`                                                          |
| Motor winding temperature: a datasheet with `thermal` (add_motor / inline, already stored) and `motorAmbientC` (default 25 C, flagged when thermal is given; also flagged at run time for a powertrain saved before M3b, `powertrainDefaulted`): run_flight steps the drives' two-node network (`sim/actuators/thermal.ts`, DRV-M4, REUSED: `stepThermal`, `resistanceAt`) every physics step per motor with i²·R(T) at the start-of-step winding temperature; `data.battery[pt].motorThermal` (peak / final winding and housing per rotor, first time over `maxWindingC`, share of steps over it), warning FLT_MOTOR_OVERTEMP, flight_report check `motor_winding_c` (only with thermal data; MARGINAL within 10 % of the allowed rise maxWindingC − ambient), series `windingC`; estimate_endurance `motorThermal` (steady winding at the hover current, `steadyWindingC`; continuous current at the limit) | `flight/motorThermal.ts`, `flight/{flightBlock,flightMetrics,batteryMetrics,flightVerdict}.ts`, `commands/flightEndurance.ts` |
| Minimum endurance: `flight_report` `limits.minEnduranceS` (no default; in `limits` only when given, `limitsDefaulted` unchanged): check `battery_endurance_s` = the shortest pack `enduranceS` (note says when it is the extrapolated estimate), FAIL below with FLT_ENDURANCE_SHORT, MARGINAL within 10 %, `not_applicable` without a loaded pack                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `flight/flightVerdict.ts`, `commands/flightRun.ts`                                                                            |
| Load validation of the new fields (ranges, map axes strictly increasing, one row per throttle and one value per current, a rated time only with an exponent); hostile-input entry for the flight power tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `flight/powerDocument.ts`, `tests/helpers/hostile/flightReaders.ts`                                                           |

**Evidence** (`tests/unit/flight/flightPowerM3b{Laws,Run}.test.ts`).

- Fixed point (`flightPowerM3bReview.test.ts`): the review's steep seed meets V = V_t(P(V)) to < 1e-9 V on the upper branch; 400 random steep maps (throttle spans 0.001..0.05): every deliverable point < 1e-9 V, the rest past OCV² / 4R; a 1e-10 throttle span is FLT_ESC_MAP_NO_FIXED_POINT in the run block, trim and endurance. `motor_winding_c` at 125 C max / 25 C ambient: 114 C PASS, 116 C MARGINAL, 126 C FAIL. A powertrain without the motorAmbientC flag (pre-M3b shape) is flagged when read.
- Peukert, textbook case (Peukert 1897; Linden & Reddy, Handbook of Batteries, 4th ed., §3.2 t = H (C / (I H))^k): 100 Ah at the C/20 rate, k = 1.2, 20 A on an ideal flat pack: t = 20·0.25^1.2 h = 3.7893 h (13 641.4 s) to 1e-6 s, C_eff = 75.79 Ah; at I = I_rated the rated 20 h. k = 1 (or absent) is deep-equal to the M3 results (pack law, endurance, 50 run-block steps bit for bit). Flown on a flat pack with k = 1.05: identical currents and mAh, the SoC drained by (I / I_rated)^0.05 (1e-3).
- ESC map: a bilinear η = 0.7 + 0.2 throttle + 0.004 I is reproduced to 1e-12; a map constant at the scalar gives the scalar's results exactly (endurance and a flown run); the fixed point satisfies P = V_m i / η(V_m / V_t, i) + P_aux and V_t·I = P; run block, trim and endurance return the same bus power for the same load; a lossy map flies within 1 % of estimate_endurance with the same map.
- Thermal: the in-loop step equals `windingTemperatureSeries` of the drives code at a constant current (1e-9) and, with α → 0, the closed-form network rise; flown at hover the final winding matches the network at the estimate_endurance motor current within 3 % of the rise; maxWindingC 25.05 C warns FLT_MOTOR_OVERTEMP and fails `motor_winding_c`; after a battery cut-off the windings cool (final < peak).

**Decisions.**

- **FLT-D45 (Peukert as a drain rate; the rating is required)**: no default H: datasheets rate at 1C, 0.2C (IEC 61960, H = 5) or C/20, and a wrong H moves I_rated by that factor (1 h would be optimistic for a 0.2C rating), so k ≠ 1 without H is refused (add_battery FLT_PEUKERT_RATING_MISSING, and the load check). the integrated form dSoC/dt = −I (I / I_rated)^(k−1) / C is the one that reduces to Peukert's constant-current law; the charge counted stays ∫I dt (what a coulomb counter shows), so a Peukert pack shows the same mAh but a lower SoC. Below I_rated the law gives more than the rated capacity (Peukert's known optimism at low rates), not capped. k in [1, 2].
- **FLT-D46 (no cell temperature)**: §15 specifies no temperature dependence of the cell, so none is added: capacity, R_int and OCV stay at their stated temperature. Left (an Arrhenius R_int(T) and a capacity derating need a cell thermal model and data).
- **FLT-D47 (ESC map axes and fixed point)**: throttle = V_motor / V_terminal (the duty cycle of an ideal ESC) and the motor current (the ESC phase current); one map for every ESC of the powertrain. The terminal voltage depends on the power the map sets, so V = V_t(P(V)) is a root, not an iteration: a plain fixed-point sweep cycles when the loop gain (sag × throttle · η′ / η) exceeds 1, which a steep map reaches (review probe: throttle [0.7, 0.71], η 0.3 → 1). g(V) = V − V_t(P(V)) is continuous, ≥ 0 at OCV and ≤ 0 at OCV / 2, so a root always exists; the highest one is taken (the point an ESC ramping from idle reaches). FLT_ESC_MAP_NO_FIXED_POINT is reachable only with a map steeper than the float resolution (throttle span ~1e-10); it warns and the nearest bisection point is used (not a refusal: the run, trim and endurance stay usable).
- **FLT-D48 (winding temperature warns, does not limit)**: like the peak current (FLT-D44), the over-temperature is counted and judged (FLT_MOTOR_OVERTEMP, `motor_winding_c` FAIL), not enforced: an ESC thermal derate is controller policy. The electrical law keeps the datasheet R (no R(T) feedback into the motor voltage); the copper loss uses R(T) as the drives code does. Thermal slots exist only for thermal motors, after the aero slots: a run without one keeps its aux layout. A `thermal` block was storable before M3b (core `DcMotorDatasheet.thermal`) but not read by the chain: such existing documents now gain `motorThermal`, the `motor_winding_c` check (which can FAIL) and the `motorAmbientC` defaulted flag (unverified).
- **FLT-D49 (endurance limit opt-in)**: unlike `minFinalSoc` (FLT-D28), `minEnduranceS` has no default, so no existing report gains this check or limit (no golden change); the winding check, by contrast, appears on any existing document whose powertrain motor has a thermal datasheet (FLT-D48).

**Left / plans.**

- VC-FLT-11 bench measurement (grade C stays) and the viewport SoC trace (src/ui): not done (out of this lane).
- PMSM / stepper feeding the chain (plan, not a small adapter): a PMSM powertrain needs `motor` as a union (dc | pmsm datasheet) in the record, schema and load validation; the motor point under FOC with i_d = 0 is i_q = (Q + T_f) / K_t, v_q = R i_q + ω_e λ, v_d = −ω_e L i_q, motor power 1.5 v_q i_q and the bus requirement √3·|v| (SVPWM, the drives' `PmsmDatasheet.busVoltageV` convention); `maxOmega` then has no closed form (the L term): a bracketed root on |v(ω)| = V_bus / √3; thermal r25 = 1.5 R (as `thermalNetwork`). Field weakening is out. Test: a PMSM with L = 0 must equal the dc datasheet with kt = K_t, R = 1.5 R_phase. A stepper is an open-loop position drive (pull-out torque, no speed governor at a propeller load): no flight use, `add_flight_powertrain` keeps refusing it.
- Cell temperature (FLT-D46), an ESC map per rotor, thermal derating policy.

## 16. Implementation status — FLT-M4 (2026-11-09)

**Built (TR-FLT-03 aero surfaces, TR-FLT-04 Dryden turbulence, FR-FLT-03 / 04 / 12 / 08 for aero tables).**

| Item                                                                                                                                                                                                                                                                                                                                                        | Where                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `generate_aero_table`: one `analyze_vortex_lattice` call per pivot angle through `ctx.registry` (angles of attack swept inside the call, one factorisation); CL, Cm as solved, CD = cd0 + CDi; stored as `doc.flight.aeroSurfaces[id]` with reference S / c / span (m², m), moment centre, provenance `vlm+polar`, `unverified`, `designHash`, solver stats | `commands/flightAero.ts`, `flight/{aeroModel,aeroTable,aeroSweep}.ts` |
| Table lookup: bilinear in (α, pivot), held at the edges and counted (`FLT_AERO_OUTSIDE_TABLE`); stall bound: with `profileDrag.clMax` only the run of angles around zero lift where \|CL\| stays within it at every pivot angle is kept (valid range stored)                                                                                                | `flight/aeroTable.ts`                                                 |
| Surface law: air velocity at the moment centre u = -(v + ω × r) (relative to the wind) on the flow frame, α = atan2(uz, ux), q = ½ρ(ux² + uz²), F = q·S·[CD cos α - CL sin α, 0, CD sin α + CL cos α], pitching moment q·S·c·Cm about the spanwise axis, force at the moment centre                                                                         | `flight/aeroSurface.ts`                                               |
| Pivot servo in the flight block: per surface the angle slews toward the scenario command at `rateDegS` inside `[minDeg, maxDeg]`; the law reads the mean angle of the step; exact per-step peaks in aux; scenario set-points gain `pivotDeg` per surface id                                                                                                 | `flight/aeroBlock.ts`, `flight/flightBlock.ts`                        |
| Dryden turbulence: `wind.turbulence { sigmaMps, lengthScaleM, airspeedMps, seed }`, MIL-HDBK-1797 spectra realised by forming filters on Philox-counter Gaussian noise (every 5 ms, linear between samples, held after the end); steady + gusts + turbulence in one `WindSource`                                                                            | `flight/turbulence.ts`, `flight/wind.ts`                              |
| Stale detection: `designHash` = hash(generation inputs, body record, entities of the body); `run_flight` compares it again (`FLT_AERO_TABLE_STALE`, `unverified`, `data.aero[id].stale`)                                                                                                                                                                    | `flight/aeroTable.ts`, `flight/flightRun.ts`                          |
| Run output `data.aero[surfaceId]` (α range, final pivot / CL / CD / lift / drag, peak lift and time, share of steps outside the table, valid α range, stale, unverified); `simulate_motion` applies the table at the neutral pivot                                                                                                                          | `flight/aeroMetrics.ts`, `flight/flightLoads.ts`                      |
| Load validation of `aeroSurfaces`, `wind.turbulence`, set-point `pivotDeg` (keys, grid shape, servo inside the pivot range, pivot commands name servo surfaces of the scenario's body); `delete_dynamics_item` cascades body -> surface and strips pivot commands                                                                                           | `flight/{aeroDocument,document,model}.ts`                             |

**Evidence** (`tests/unit/flight/{aeroTableCommand,aeroRun,turbulence}.test.ts`, MuJoCo 4.0).

- Lift slope: an elliptic AR 20 wing gives CL_α within 3 % of 2πA/(A + 2) (VLM below the lifting-line value, as in VC-AER-35); a rectangular AR 20 wing
  sits 4.6 % below it (the known rectangular-wing gap); CD - cd0 = CL² / (π A e) with e near 1 for the elliptic planform (3 digits).
- VC-FLT-12: the force of a run at α = 4° equals ½ρV²S·CL from `analyze_vortex_lattice` at the same condition to 1e-5 (the dynamics samples the state at the
  step midpoint, so 1e-6 is not reachable at one step; the heavy body keeps the velocity change below 2e-7 m/s).
- 1-cosine gust: the peak load factor of a heavy wing equals ρ V CL_α U_g / (2 W/S) within 3 % and peaks at the gust midpoint (2.0 s).
- Dryden: Welch spectra (Hann, 8192-sample segments, 20 independent 600 s realisations) against Φu, Φv, Φw: log-mean ratio within 5 %, every bin of
  [corner/4, 10·corner] within a factor 1.6, pooled standard deviation within 5 % of the stated σ, same seed -> identical series, sample i independent of
  the series length. Mutation check: replacing the second-order numerator of the lateral / vertical filter fails the spectrum and variance tests.
- Steady crosswind on a drag body (zero gravity, CdA 0.5 m², 2 kg, 6 m/s): ground track within 0.5 % of x(t) = w·t - ln(1 + k·w·t) / k, k = ½ρCdA/m.
- Pivot servo: -10° -> +10° at 10 deg/s is at -5.0° after 1 s, 0° after 1.5 s, +10° held; a hand-edited command beyond the limit is held at the limit.
- Golden plan `sc-flt-04-wind-aero` (wing quad, pivoting wing, 6 m/s head wind, 1 s gust, Dryden σ 0.5 / 0.5 / 0.3, seed 3): pinned in `tests/golden/fltPlans.test.ts`.

**Decisions.**

- **FLT-D29 (pivot = servo state, not a second body)**: §3 sketched `pivotJointId` and FLT-D18 deferred multi-body vehicles to M4. The controller's mass,
  centre of mass and inertia are the vehicle body's own, so a jointed wing body would silently disagree with them; the pivot is instead a servo state of the
  surface (angle, rate limit, travel limits) that selects the table column. Consequence: (superseded by FLT-D50: opt-in wing mass and hinge reaction) the wing's own mass does not move and its hinge reaction is not
  a separate load (the aero wrench acts at the moment centre on the vehicle body); FLT_VEHICLE_MULTIBODY stays. Rejected: real jointed bodies with the
  controller re-derived from the whole subtree (a rewrite of M2's mass model, left for a later milestone when a mass-moving wing matters).
- **FLT-D30 (table axes and what the lattice cannot give)**: the table is (α, pivot) as §3 says. `analyze_vortex_lattice` has no sideslip, rotation-rate
  or flap-deflection input, so there is no β axis, no control-surface (hinged flap) deflection and no rate derivatives: lift and drag use the flow in the
  surface's x-z plane (the cross flow is ignored), and rate effects enter only through the local velocity ω × r at the moment centre. An all-moving surface
  (stabilator, pivoting wing) is covered by the pivot axis. A flap needs a VLM input first (reported to the aerodynamics owner).
- **FLT-D31 (turned wing is not the flat wing at α + pivot)**: the lattice keeps its trailing legs along the free stream, so a wing turned by 10° gives
  CL 5.6 % above the flat wing at α = 10°; the pivot sweep therefore solves the turned geometry (leading edges rotated about the pivot axis plus the incidence
  change) at each pivot angle instead of shifting α.
- **FLT-D32 (flow frame and half-wing direction)**: `forward` names the body axis of travel (default "+x"); the flow frame is x downstream, y = z × x, z up.
  The lattice measures incidence and camber about the span direction of the section list, so a half wing that runs toward -y of the flow frame is mirrored
  about y = 0 (or reversed when `mirror: false`); a "+x" table of a mirrored wing is identical to the "-x" one (test).
- **FLT-D33 (viscous model, stall, validity)**: CD = cd0 + CDi with a constant, stated `profileDrag.cd0` (default 0.01, then `unverified`; a stated `source`
  makes the result verified). The lattice is inviscid, so stall is a bound, not a model: `clMax` truncates the angle-of-attack axis, and outside the table
  the coefficients are held at the edge with a warning (FR-FLT-08), never extrapolated. §5's `allowExtrapolation` was not built.
- **FLT-D34 (staleness)**: the design is the body record and the entities of the body (the sections are inputs of the command, stored only as a hash):
  moving or reshaping the body's entities stales the table; editing the inputs means calling the command again. Rejected: storing the sections in the record
  (duplicates geometry the agent already holds).
- **FLT-D35 (turbulence model)**: Dryden with a fixed airspeed (frozen field, the stated `airspeedMps`, default 10 m/s listed in `defaulted`) and
  world-axis components u = x, v = y, w = z; the spectra are the MIL-HDBK-1797 forms (Φu with L, Φv / Φw with the (1 + 3(Lω/V)²) numerator).
  The realisation is a pure function of the seed (Philox counter noise, 5 ms hold-first-order stages started after an 8τ warm-up), computed once
  per run up to 600 s. The turbulence is not altitude or airspeed scheduled; the von Kármán form was added in FLT-M4b (FLT-D45).
- **FLT-D36 (load validation fix)**: `referenceErrors` spread its own `errors` before the later checks pushed body problems into it, so a controller or
  scenario on a missing body passed load validation; the later checks now run first.

**Not in M4 / remainder.** A hinged control surface (flap) and sideslip / rate derivatives (need VLM inputs), a mass-moving pivoting wing (multi-body vehicle),
a graded section polar, viewport replay of the surface, the `U3` forward-flight power comparison with pivoted wings (the
pieces exist: run `sc-flt-04-wind-aero`-style scenarios at two pivot commands), the `flight` toolset view. Next: FLT-M5 (`export_flight_loads`, trim, linearisation).

**FLT-M4b (post-stall, von Kármán).**

- **FLT-D45 (von Kármán turbulence = spectral synthesis, `wind.turbulence.model: "von_karman"`)**: the continuous MIL-HDBK-1797 / MIL-F-8785C spectra
  Φu = σ²(2τ/π)/(1+(1.339τω)²)^(5/6), Φv,w = σ²(τ/π)(1+(8/3)(1.339τω)²)/(1+(1.339τω)²)^(11/6), τ = L/V, one-sided, are realised exactly (`flight/vonKarman.ts`):
  harmonics ω_k = 2πk/(N dt) of a fixed 2^17-sample (655 s) period with amplitudes² = Φ(ω_k)Δω (cell mean for k = 1), rescaled so Σ A² = σ² (the variance outside the
  band is folded in), seeded Gaussian coefficients (Philox), one FFT per axis. The published rational filters were rejected: with the quoted coefficients they keep 79 % (u) / 71 % (v, w)
  of the variance and sit 2 to 4 dB under the spectrum above ωτ = 10. Absent `model` = Dryden, unchanged (same series, same stored scenario). Sample i does not depend on the run length. Limits:
  components slower than 0.0096 rad/s are absent; the lengths are the scale lengths of the chosen spectrum.
- **FLT-D46 (post-stall = Viterna–Corrigan, opt-in `profileDrag.postStall`)**: with `clMax` the table stops at the stall (assembleTable); `postStall` continues it per stalled side from the table-edge
  point (αs, CLs, CDs) with the Viterna–Corrigan flat-plate extrapolation (1982) to CL = 0, CD = CDmax at 90°, continuous at αs (`flight/postStall.ts`). CDmax is given or 1.11 + 0.018 AR (AR = span²/area
  of the reference values, refused above 50: give it); needs `clMax` and a sweep that exceeds it; Cm is held at the stall value (no post-stall moment data); no hysteresis (static curve, none was specified).
  Stored on the surface as `postStall { model, cdMax, cdMaxSource, stallAlphaDeg [neg, pos] }` (absent on older documents = held at the edge, flagged outside). Validation: `tests/unit/flight/{postStall,vonKarman}.test.ts`.

- **FLT-D50 (pivoting wing mass = mass-property contribution + hinge reaction; supersedes the "wing's mass does not move" consequence of FLT-D29)**: `set_pivot_wing_mass` stores on a servo surface `pivotBody { massKg, centreOfMass, inertiaKgM2 (principal, body axes at pivot 0), axisPoint }`; the pivot axis is the surface's spanwise (flow-frame y) axis, positive nose up, right-handed (`flight/pivotMass.ts`). The vehicle body stays ONE rigid body (FLT_VEHICLE_MULTIBODY unchanged; its mass, centre of mass and inertia include the wing at pivot 0; a run refuses a wing mass >= the body mass). Mass properties at pivot angles δ: J(δ) = J0 - Σ[J_w0 + m S(c_w0)] + Σ[Q J_w0 Qᵀ + m S(c_w(δ))] about the modelled centre of mass (S(d) = |d|² I - d dᵀ, Q = rotation by δ about the axis), then moved to the new centre of mass Δ = Σ m (c_w(δ) - c_w0) / M by -M S(Δ): reported per sample (`series.vehicleMass.{centreShiftM, inertiaDiagKgM2}`) and finally in `aero[id].hinge.vehicleMassProperties`. Hinge reaction (force and moment the vehicle exerts on the wing at the axis, body axes) from Newton-Euler of the wing alone: F = m (a_w - g) - F_aero, M = I α_w + ω_w × I ω_w - M_aero(about the wing centre) + s × F, with a_w from the vehicle's centre-of-mass acceleration, α × h, ω × (ω × h), the wing's own α_w × s + ω_w × (ω_w × s), ω_w = ω + δ̇ a, α_w = α + δ̈ a + δ̇ ω × a; accelerations are backward differences of the previous physics step's ground-frame velocities (the first step none), δ̇ / δ̈ from the servo step. Output: `data.aero[id].hinge { final, peakForceN, peakMomentNm, peakAxialNm (+ times), vehicleMassProperties }` and, with detail "series", `series.hinge[id].{pivotDeg, forceN, momentNm, axialMomentNm}`; `flight_report` carries them in `data.metrics`. NO named check or limit: the spec defines none (FLT-D33 style: report, do not invent). Dynamics are quasi-static: the engine and the controller keep the vehicle's pivot-0 mass, centre of mass and inertia; the only feedback is the torque m (R Δc_w) × (g - a) of the displaced wing mass (specific force: zero in free fall, a = backward difference of the centre-of-mass velocity) about the modelled centre of mass (added to the aero moments); the reaction of a moving mass (ΔJ α, ω × ΔJ ω, servo-driven momentum) and the true centre-of-mass shift in the linear dynamics are NOT fed back (the hinge reaction does include them). `trim_flight` / `linearize_flight` do not apply the torque (warning FLT_TRIM_PIVOT_MASS_IGNORED, `pivotMassIgnored`); `run_flight` warns FLT_PIVOT_INERTIA_NOT_COUPLED. The servo is an ideal rate limiter: δ̈ = 0 in the reaction, its start / stop impulse is reported apart (`peakSlewImpulseNms` = axial inertia x |Δδ̇|) so the peaks do not depend on dt, and peaks start from the second step. A run refuses a wing whose pivot-0 inertia terms leave the body inertia not positive definite; load validation rejects `pivotBody` on a surface without a servo. The aero stays one lumped force at the moment centre, and the whole surface record is the pivoting wing (a table that also holds fixed surfaces gets all their aero on the wing). Validation (`tests/unit/flight/pivotMass.test.ts`): static hinge moment m g r (2 kg, 1 m: 19.613 N·m, force the weight); vehicle inertia and centre shift at pivot 0 / 90° against the hand parallel-axis tensor ([[2.8, 0, 0.4], [0, 1.2, 0], [0.4, 0, 0.4]], shift (-0.2, 0, -0.2) m); equilibrium a = 0: F = m g - F_aero; level flight run: hinge force = -F_aero to 1 %; displaced-weight rate ω = m g s_x t / J within 3 %; determinism. The U3 forward-flight power comparison is not built: the spec defines neither its flight nor its acceptance numbers.

## 17. Implementation status — FLT-M5 (2026-11-09)

**Built (FR-FLT-10 trim and linearisation; the FR-FLT-09 hand-off to 14 FLL audited).**

| Item                                                                                                                                                                                                                                                                                                                          | Where                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `trim_flight` (read-only): steady straight flight at `airspeedMps` and `flightPathDeg` (or `freeFlightPath`) of a scenario's vehicle; unknowns roll, pitch, the controller's rotor speeds (within minRpm..maxRpm) and the pivot of every servo surface (within its travel); damped Gauss-Newton on the six body accelerations | `commands/flightTrim.ts`, `flight/trimSolve.ts`                               |
| State derivative of the vehicle from the SAME laws as `run_flight` (`rotorOutput`, `bodyDragForce`, `aeroOutput`, the document's own loads) plus rigid-body dynamics; no engine, no controller                                                                                                                                | `flight/trimModel.ts`                                                         |
| `linearize_flight` (read-only): trim, then central-difference A (8 x 8) and B (8 x controls), eigenvalues of A, labelled modes (phugoid / short period / Dutch roll / roll subsidence / spiral for aero vehicles; heave / yaw / pitch_translation / roll_translation in hover)                                                | `commands/flightTrim.ts`, `flight/{linearModel,flightModes}.ts`               |
| Dense nonsymmetric eigenvalue solver (balancing, Hessenberg, shifted QR; EISPACK balanc / elmhes / hqr), no dependency                                                                                                                                                                                                        | `flight/eigenvalues.ts`                                                       |
| `prepareVehicle`: the vehicle set-up of `runFlight` (model without flight records, free-body and multibody checks, compiled rotors / aero / drag, mass properties, controller, powertrains) factored out so a trim reads exactly what a run reads                                                                             | `flight/flightRun.ts`                                                         |
| Golden plan `sc-flt-05-loads`: reference quad -> `trim_flight` -> `linearize_flight` -> `run_flight` -> `export_flight_loads` -> static case (free-body support) -> `check_analysis` (no relief finding)                                                                                                                      | `validation/plans/sc-flt-05-loads.plan.json`, `tests/golden/fltPlans.test.ts` |

**Hand-off audit (`export_flight_loads`, 14 FLL-M2, already built).** It flies the scenario itself through `ctx.registry` (`run_flight`, detail `series`, 1 kHz) and reads
velocity, attitude, rates and rotor thrust, so no stored run id is needed (FLL-D9 / FLT-D9: **the run id of the §4 sketch is the scenario id**; `record_flight_run` stays for host
runs). The flight side owed it nothing new; what was missing was the end-to-end pin (flight -> loads -> analysis) and the statement of the trimmed hand-off: a trimmed flight is a
steady 1 g state, so its loads are `trim_flight` `data.rotors[].thrustN` as mount forces with zero acceleration; the golden plan runs the dynamic case (a climb scenario, peak load)
and `tests/unit/cae/flightLoadsRun.test.ts` stays the proof of the relief balance. Nothing of FLL-M2 was duplicated.

**Evidence** (`tests/unit/flight/{flightTrim,flightTrimWing,flightLinear}.test.ts`; no physics engine involved).

- Hover trim of the reference quad (M3 rotor, UIUC 4029 row, 1.115 kg): every rotor at sqrt(m g / (4 k)) = 4082.5 rpm with k = C_T ρ D⁴ / 3600 (closed form, to 1e-4 rpm; VC-FLT-09), level to 1e-7°, residual force / moment 1e-7 N / 1e-8 N·m. A symmetric vehicle keeps equal speeds because the damping selects the minimum-norm step.
- Forward flight at 8 m/s with body drag: tan(tilt) = drag / weight to 1e-2, nose down.
- Open-loop hover, rate controller out of the loop ("M2 controller off"): A has pitch-dot = -q (q about the +y axis, document axes), roll-dot = p, q-dot = p-dot = 0 to 1e-6, u-dot = -g pitch and v-dot = -g roll to 1e-5 (analytic integrator chains), dw/drpm = 2 k rpm / m on B; every eigenvalue is a defective zero (|λ| < 0.05, the cube root of the round-off), none growing.
- Linear test system: `centralJacobian` returns the A and B of x-dot = A x + B u to 1e-9; the eigenvalue solver reproduces triangular, companion ((s + 1)(s² + 2s + 5)), Jordan and badly scaled (1e-4..1e4 similarity) spectra to 1e-6.
- Glider (VLM wing 6 m x 1 m + pivoting tail, 50 kg, 20 m/s, `freeFlightPath`): trims at flight path -3.42°, pitch +1.24°, tail pivot -3.11° (inside ±8°), lift = W cos γ and drag = -W sin γ to 1e-3 N. **Phugoid period 9.075 s against Lanchester's sqrt(2) π V / g = 9.061 s (0.15 %)**, test tolerance 10 %; short period T 1.286 s, ζ 0.583, stable. The phugoid damping (theory ≈ 1 / (√2 L/D) ≈ 0.04) comes out at ζ ≈ -0.005 because the tables carry no pitch-rate damping (Mq, Zq, Malpha-dot: each surface is lumped at its moment centre): the PERIODS of the phugoid and short period are results, their DAMPING is not (stated in `warnings`, FLT-D30 extended). The path speed derivative Xu = -2 D / (m V) is asserted within 1 %, and `angleOfAttackDeg` is with z up (= pitch - flight path = the surface alpha).
- Refusals: `FLT_TRIM_SATURATED` (maxRpm 4000: rotors at the limit, weight not carried), `FLT_TRIM_NOT_CONVERGED` (no controls to move), `FLT_TRIM_UNSUPPORTED` (aero surface travelling along -x), a level flight without thrust (glider); every refusal returns the unchanged document.

**Decisions.**

- **FLT-D37 (trim reuses the force laws, not the engine)**: the derivative is built from the laws `run_flight` calls (same functions, same compiled vehicle through `prepareVehicle`), evaluated at a body state with the controls given directly; the controller and the actuator lags are NOT in the loop, so the linearisation is the airframe plus rotors (A, B per rpm / per degree), which is what a controller is designed against. Rejected: finite differences of full engine runs (noise, 100x slower, MuJoCo-version dependent).
- **FLT-D38 (state and sign conventions)**: states [u, v, w, p, q, r, roll, pitch]; velocities and rates in the body axes of the document (x forward, y left, z up); roll about +x (right wing down positive), pitch nose-up positive (hence pitch-dot = -q); heading and position are not states (no wind, flat earth: they do not enter the dynamics), so the 8 x 8 A has no integrator for them.
- **FLT-D39 (condition and unknowns)**: the vehicle flies along body +x (an aero surface with another `forward` is `FLT_TRIM_UNSUPPORTED`); no turn (rates zero), no sideslip input (the solver finds the roll the symmetry allows), scenario wind ignored (warning). Unknowns are attitude and the controls (controller rotors, servo surfaces). Newton from fixed starts (level, ±3°, ±8°, 17°): deterministic.
- **FLT-D40 (named refusals)**: `FLT_TRIM_SATURATED` when the iteration ends with a control at a limit (untrimmable there: more thrust, a wider servo, a gentler condition), `FLT_TRIM_NOT_CONVERGED` otherwise; the residual is in units of the reference acceleration (g, and g / radius of gyration for the angular ones), tolerance 1e-9.
- **FLT-D41 (mode labels are heuristics; lateral aero modes are zero by construction)**: labels are read on the decoupled longitudinal / lateral blocks of A and matched to the full spectrum (`coupled` when no block root lies within 10 %); the M4 aero tables have no sideslip or rate dependence (FLT-D30), so the Dutch roll, roll subsidence and spiral of an aero vehicle are neutral roots, and the result says so in `warnings`. Eigenvectors are not computed (participation-based labelling is left).

**Not in M5 / remainder.** Steady turns and sideslip trim, trim with the controller's loops (closed-loop poles), lateral derivatives (need VLM sideslip / rate inputs, FLT-M4b), `plot_flight` of a trim, a `flight` toolset view. Participation labelling, longitudinal rate damping (opt-in) and the powertrain check of a trim: built in FLT-M5b (§17.1). Next: FLT-M6 (SITL bridges).

### 17.1 As built (FLT-M5b, 2026-11-19)

**Built.** Read-only changes to `trim_flight` / `linearize_flight`; no slice, no new command.

| Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Where                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Eigenvalue iteration limit is a parameter (`maxIterations`, default 60 sweeps per root); non-convergence returns null, tested at 0 / 1 sweeps; the cyclic permutation exercises the exceptional shifts                                                                                                                                                                                                                                                                                          | `flight/eigenvalues.ts`                                      |
| Mode labels from participation factors p_k = w_k v_k / (wᵀ v) (right / left eigenvectors by inverse iteration on the real 2n form of A − λI); `modes[].participation` (per state, sums to 1, null for a defective or repeated root), `longitudinalShare`, `labelBasis` (participation / eigenvector / block); new labels `lateral_neutral`, `lateral_oscillatory`, `phugoid_real` / `short_period_real` (an overdamped mode split in two, named by its leading states; was `longitudinal_real`) | `flight/{modeVectors,flightModes}.ts`                        |
| Longitudinal rate damping Zq, Mq, Mα̇ by the tail-arm estimate of every table with a pivoting tail; `linearize_flight` `rateDamping: "none"` (default: A is the Jacobian of what run*flight integrates) / `"tail_arm"` (opt-in), `data.rateDamping { requested, method, terms[], skipped[] }`; a pivot that does not look like a tail (CL*δ / CL_α > 0.5 or arm < 1 c̄: a servo-pivoted wing) is skipped with the reason                                                                          | `flight/rateDamping.ts`, `flight/linearModel.ts`             |
| Powertrain operating point at the trim (run_flight pack / ESC / motor laws at the battery `initialSoc`): `data.powertrains[]`; motor voltage above the pack, or the cut-off run_flight latches (`packCutOff`, shared with the run: pack power, cut-off sag, empty pack) ⇒ `FLT_TRIM_SATURATED` with `error.detail.reason` "powertrain" ("controls" for a control at its limit); motor over its peak current ⇒ warning                                                                           | `flight/{trimPower,powerChain}.ts`, `commands/flightTrim.ts` |
| Load validation of `dynamics.bodies.*.inertiaKgM2`: positive definite and the triangle inequality (`@lib/inertiaProblem`, shared with `add_rigid_body`); hostile-load cases added                                                                                                                                                                                                                                                                                                               | `core/commands/persistence/dynamicsValidation.ts`            |
| Golden `sc-flt-06-glider-linear`: the lattice glider linearised with the default and with `rateDamping: "tail_arm"` (a default change shows up as a diff)                                                                                                                                                                                                                                                                                                                                       | `validation/plans/sc-flt-06-glider-linear.plan.json`         |

**Evidence** (`tests/unit/flight/{flightLinear,flightModeLabels,flightRateDamping,flightTrimPower,flightTrimWing}.test.ts`).

- Nelson's Navion (Flight Stability and Automatic Control, 2nd ed., ch. 4 / 5 derivatives): the five roots (short period −2.49 ± 2.60i, phugoid −0.017 ± 0.213i, roll −8.43, Dutch roll −0.489 ± 2.33i, spiral −0.0088) are labelled from their participation (phugoid u + pitch > 0.95, short period w + q > 0.95, Dutch roll v + r > 0.9, roll p > 0.95, spiral roll > 0.9); labels and participations are unchanged under a 1e-3..1e4 rescaling of the states.
- Glider: phugoid and short period keep their labels; the lateral roots, previously `spiral` / `roll_subsidence` / `lateral_real` on a nilpotent block, are now `lateral_neutral` (a defective zero has no participation and is no spiral). Hover keeps its block labels (every root a defective zero).
- Rate damping, linear table (CL = 4.5 α + 0.8 δ, Cm = 0.05 − α − 2.4 δ): tail arm 3 c̄ and CL_δ 0.8 recovered to 1e-9; C_mq = −14.4 = Nelson −2 η a_t V_H l_t / c̄ (η a_t 4.0, S_t / S 0.2); the A[q][q] and A[w][q] increments equal the closed form to 1e-6; the trim is bit-identical with and without it.
- Rate damping, lattice glider: tail arm 2.71 m against the 2.925 m quarter chord (the tail's induced wing load pulls it forward), CL*δ 0.805 /rad against Helmbold a_t S_t / S = 0.886; C_mq −11.8, C_mα̇ −5.4 (dε/dα 0.45). Short period ζ 0.58 → 0.92; phugoid ζ −0.004 → +0.057 (stable; 1 / (√2 L/D) = 0.042) and period 9.08 s → 13.2 s. The period change is physics, not a bug: Z_w M_q (43 s⁻²) is comparable with M*α (36 s⁻²) on this light wing loading, and the residualised (ẇ = q̇ = 0) phugoid gives 9.04 s / 13.2 s, within 2 % of the full model both ways; Lanchester holds only without pitch damping.
- Trim power: the hover point equals `estimate_endurance` at m g (bus power, pack current, terminal voltage, motor current); a 270 KV motor on 4S (motor voltage), R = 5 Ω (pack power) and R = 0.3 Ω (cut-off sag) are `FLT_TRIM_SATURATED` no-ops with the operating point in `error.detail`.
- The singular-inertia branch of `trimVehicle` was reachable through a file (the reader only checked 6 finite numbers). The reader now refuses such a tensor by name (`inertiaKgM2 is not positive definite`); the branch stays for an in-memory document and is tested on one (`FLT_MODEL_INVALID`).
- Pivoting wing (glider with `pivots: true` on the wing, tail fixed): no term, `skipped[0].reason` names the gate, the damping-absent warning. Overdamped Navion short period (Mq x 20): two `short_period_real` roots. Empty pack (`initialSoc` 0): `FLT_TRIM_SATURATED`, limit `empty_pack`.

**Decisions.**

- **FLT-D42 (participation labels, supersedes the fixed-wing half of FLT-D41)**: a mode is longitudinal at a longitudinal participation share >= 80 %, lateral at <= 20 %, `coupled` between; inside a group the leading states name it (phugoid u + pitch vs short period w + q, `phugoid_real` / `short_period_real` for a real root; Dutch roll v + r; roll subsidence p; spiral roll angle); a neutral real or defective lateral root is `lateral_neutral`. Σ|p_k| > 100 is defective: no participation, the right eigenvector groups it; a repeated root (within 1e-9 (1 + |λ|)) has no unique eigenvector: no participation, grouped by the decoupled block(s) that have it (`longitudinalShare` null and `coupled` when both do, as the hover zeros). Hover keeps the FLT-D41 block heuristic; the golden `sc-flt-05-loads` only gains the new fields (labels and roots unchanged).
- **FLT-D43 (rate damping is an opt-in estimate, in the linearisation only; run_flight pending owner decision)**: default `rateDamping: "none"`, so A stays the Jacobian of what run*flight integrates and results are reproducible (the PERF1 precedent: reproducible default, opt-in change); `"tail_arm"`: Δα_tail = (l_t / V)(q + dε/dα α̇) on the pivot lift slope at l_t = −c̄ Cm*δ / CL*δ behind the table's moment centre, dε/dα = 2 CL*αw / (π A) with A of the table reference; α̇ from the acceleration of the other forces (no Z*α̇ feedback). Valid for an all-moving tail in attached, quasi-steady flow; the wing and fuselage rate terms are left out (Nelson adds ~10 % for them). Zero at the trim, so trims are unchanged; `run_flight` does NOT apply it (pending owner decision, below). The table does not record which lattice surface pivots, so "the pivot is a tail" is a plausibility gate (CL*δ / CL_α <= 0.5, |arm| >= 1 c̄); persisting the pivoting surfaces' role on the table would replace it. A table without a pivoting tail keeps the FLT-D30 warning, and the default warning says that neither the damping nor (on a light wing loading) the periods of the longitudinal modes are results.
- **FLT-D44 (powertrain limits are a check of the trimmed point)**: the laws run_flight integrates, evaluated once at the trim and `initialSoc`; the limits run_flight enforces (packRpm speed cap; the `packCutOff` predicate both share: pack power, cut-off sag, empty pack) refuse with `detail.reason` "powertrain", the one it only counts (peak current) warns. Not a constrained solve: with more controls than equations another speed split might fit (none for a symmetric vehicle).

**Left / owner decisions.**

- Rate damping (decision needed): whether `tail_arm` becomes the default and whether `run_flight` applies it: adding the q term to the aero law changes every pinned aero run; the α̇ term needs the body acceleration, which the engine loads do not see (a lagged estimate or an extra state). Until decided, a controller tuned on `linearize_flight` A sees more damping than `run_flight` flies.
- Steady turns + sideslip trim (plan): condition `turnRateDegS` (or bank) and `sideslipDeg`; body rates Ω (world up in body) enter `stateDerivative` (ω × v, ω × Iω, rotor gyroscopics), unknowns add roll / heading rate; for an aero vehicle sideslip needs lateral table data (CY, Cl, Cn vs β: VLM sideslip input, FLT-M4b), so a coordinated multirotor turn is the first case; test: bank = atan(V Ω / g).
- Closed-loop poles (plan): linearise the controller (`flight/controller.ts` cascade) as extra states (rate / attitude integrators, D filters, actuator lags) about the trim set-points, close it on the airframe A, B (mixer as the input map), eigenvalues of the 8 + n_c system; test: a PD rate loop on the hover double integrator gives s² + k_d s + k_p.
- Lateral derivatives (Yv, Lp, Lr, Nv, Np, Nr) still need the VLM sideslip / rate inputs (FLT-M4b), owned by the aerodynamics plugin.

**Correction (audit 2026-12-24, C-16).** A rotor trimmed at an end of its J table (a hover trims at J = 0, where most tables start) sat on the corner
between the table and the held end coefficient: the central difference averaged the end slope with zero and returned half the inflow damping.
`linearize_flight` now takes the slope of the end segment on both sides for such a rotor (`flight/{rotorLaw,linearModel}.ts`) and names it in a warning.
`run_flight` is unchanged: it still holds the end coefficients outside the table. Test: `tests/unit/flight/flightHoverDamping.test.ts`.

## 18. Implementation status — FLT-M6 tilt servos (as built)

**Built.** Tilting rotors: an optional `tilt` on a rotor (document data), the command `set_rotor_tilt`, a `tiltDeg` set-point per rotor in `define_flight_scenario`, the servo state in `run_flight`, and servo channels in both SITL bridges (`docs/aerospace/13-flight-dynamics/SITL.md`, "Tilt servos").

| Item                                                                                                                                                                                                                                                                   | Where                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Rotor.tilt { axis, minDeg, maxDeg, initialDeg, rateDegS?, timeConstantS?, channel?, controlRange?, holdPowerW?, energyPerDegJ? }`; servo law, axis rotation, PWM / control decoding, set-point lookup                                                                 | `flight/{model,rotorTilt}.ts`                                       |
| `set_rotor_tilt` (replaces the rotor's servo); `define_flight_scenario` set-points take `tiltDeg: { rotorId: deg }` (rotor with a servo, on the body, inside its limits); load validation and `delete_dynamics_item` clean-up of the commands                          | `commands/flightTilt.ts`, `flight/{tiltDocument,document,model}.ts` |
| `rotorOutput(runtime, body, rpm, tiltDeg)`: the thrust axis, the reaction torque and the gyroscopic torque use the turned axis; the hub (arm) does not move                                                                                                            | `flight/rotorLaw.ts`                                                |
| run_flight: one aux slot per rotor (`ROTOR.tilt`, deg), stepped before the rotor wrench of every physics step; the wrench uses the mean of the step's two angles; `rotors[id].finalTiltDeg` (summary) and `series.rotors[id].tiltDeg` (series) only for tilting rotors | `flight/{flightBlock,flightMetrics}.ts`                             |
| simulate_motion (loads callback) holds the rotor at `initialDeg`                                                                                                                                                                                                       | `flight/flightLoads.ts`                                             |
| SITL: servo state per tilting rotor, `SitlSession.tiltDeg()` / `Px4Session.tiltDeg()`; `sitl_bridge` data `tilts[]`                                                                                                                                                    | `flight/sitl/{sitlTilt,sitlSession,sitlVehicle,px4/px4Session}.ts`  |

**Formulas.** Servo, per step of `Δt`: `e = clamp(cmd, minDeg, maxDeg) - θ`; `Δ = e (1 - exp(-Δt / τ))` (`Δ = e` without `timeConstantS`); `θ += clamp(Δ, ±rateDegS Δt)` (no cap without `rateDegS`). Held command: `θ(τ) = cmd (1 - e⁻¹) = 0.632 cmd` for a lag only; a rate-limited step takes `|Δθ| / rateDegS`. Axis: `a(θ) = a cos θ + (k × a) sin θ + k (k·a)(1 - cos θ)`, `k` the unit tilt axis (right-hand rule); thrust `T a(θ)`, reaction `-s Q a(θ)`, gyroscopic `-ω × (I_s Ω s a(θ))` plus the torque of the servo turning the rotor frame, `-(θ̇ k) × (I_s Ω s a(θ))` (`θ̇` = the step's `(θ_after - θ_before) / Δt`; at `I_s` 1e-4 kg·m², 6000 rpm and 90 deg/s it is 0.099 N·m). A rotor tilted by `θ` about an axis perpendicular to its thrust axis gives `T sin θ` across and `T cos θ` along the nominal axis. Channel decoding: ArduPilot `θcmd = minDeg + clamp((pwm - 1000) / 1000, 0, 1) (maxDeg - minDeg)` (pwm < 500 or not finite = no signal, the command holds); PX4 control `c` -> pwm `1000 + 1000 (c + 1) / 2` (bipolar, default) or `1000 + 1000 c` (unipolar), a non-finite control is no signal (holds), as an ArduPilot channel below 500 µs; controls are read while disarmed too, so the first disarmed PX4 message (control 0, the trim value) sets θ to mid-range (`minDeg` for a unipolar channel).

**Evidence** (`tests/unit/flight/{flightTilt,sitlTilt}.test.ts`). Hover-less closed forms on a 1 kg body in zero gravity with a torque-free rotor (`Ct` 0.1, 3000 rpm, D 0.254 m: T = Ct ρ n² D⁴): held 30° gives `x = ½ (T sin 30°) t²` and `z = ½ (T cos 30°) t²` (MuJoCo, 1 s, to 1e-3 m); `rotorOutput` force `(T sin θ, 0, T cos θ)` to 1e-12; a 100 deg/s command of 40° at 0.2 s is at 20° at 0.4 s and 40° at 0.6 s; a lag of 0.1 s is at `40 (1 - e⁻¹)` = 25.29° at 0.3 s (exact recurrence 63.2 % to 1e-12 at the servo law); ArduPilot channel 5 at 2000 µs with 40 deg/s is at 10.0° after 100 frames of 400 Hz, a PX4 control of +1 / -1 / 0 reads +40° / -40° / 0°. No tilt, a tilt without channel at `initialDeg` 0, and a channel held at 1500 µs fly bit-identically to the fixed rotors (JSON replies compared as strings); the existing flight goldens and the SITL / PX4 suites are unchanged.

**Decisions.**

- **FLT-D51 (the tilting parts are massless; the vehicle model is the nominal pose)**: the tilt only turns the rotor's force and torques. The tilt servo's gyroscopic torque `-(θ̇ k) × H` is included. The mass and inertia of the nacelle / wing that tilts do not move with `θ` (a pivoting wing has `set_pivot_wing_mass`; a tilting nacelle is out of scope). Why not built (follow-up item 4): the vehicle is ONE rigid body whose mass, centre of mass and inertia are fixed in the physics engine; the engine port has no per-step mass update, so, as FLT-D50 does for a pivoting wing, only a quasi-static displaced-weight torque could be fed back, with the moving-mass reaction and the centre-of-mass shift in the linear dynamics missing. That is a second, partial mechanism on a new document field and was left rather than shipped half-true. simulate_motion holds `initialDeg`.
- **FLT-D53 (the controller, the trim and the SITL hover know the angle)**: `controllerUpdate` rebuilds the allocation from each controlled rotor's CURRENT servo angle (`mixerAt` in `flight/controller.ts`): the effectiveness column of rotor `i` is `[a_i(θ_i) · t, r_i × a_i(θ_i) - s_i κ_i a_i(θ_i)]` (`t` the vehicle thrust axis, the mean rotor axis at θ = 0, kept fixed; arm and `κ` do not move), pseudo-inverted at every controller update that has a non-zero angle (deterministic, a pure function of the angles; with all angles 0 the compiled mixer is returned as is, bit-identical to a fixed rotor). The initial hover speeds use the angles at t = 0. An EXPLICIT `mixer` (add_flight_controller) is flown as given at every angle (it describes the θ = 0 vehicle), and a tilt set that leaves no rotor with a thrust share of at least `MIN_THRUST_AUTHORITY` = 0.01 (cos 89.4°) along `t`, or whose effectiveness cannot be inverted, keeps the θ = 0 mixer, which turns a roll demand into other axes: that is counted (aux slot `SLOT.mixerFallbackTicks`, `control.mixerFallbackTicks` when > 0) and warned (`FLT_MIXER_TILT_FALLBACK`). Pinned: with all four rotors on a common +y axis, 89° still builds the tilted mixer (collective 1/(4 cos 89°) = 14.3 N/N), 89.99° and exactly 90° (a tilt-rotor at `maxDeg` 90, the usual end state) fall back and report it; a rotor still upright keeps the authority. `trim_flight` / `linearize_flight` take `tiltDeg { rotorId: deg }` (rotors with a servo on the scenario body, inside their limits, else FLT_MODEL_INVALID no-op); a rotor not named sits at `initialDeg`; the servo angles are held inputs (not controls), `data.rotors[].tiltDeg` reports them. The SITL hover PWM uses every servo at `initialDeg`. The angle is never a control of the allocation: the scenario or the SITL peer gives it, the allocation only follows it.
- **Behaviour change (FLT-D53 / D54)**: a servo with `initialDeg` ≠ 0 now shifts results that used θ = 0: `trim_flight` / `linearize_flight` (unnamed rotors at `initialDeg`), the SITL hover PWM, `estimate_endurance` (`alongRatio` at `initialDeg`) and the `run_flight` mixer and initial hover speeds (angle at t = 0, which a t = 0 `tiltDeg` set-point overrides; trim, linearize and SITL ignore set-points). Documents with `initialDeg` 0 or no servo are unchanged bit for bit.
- **FLT-D54 (servo power: llull's two-number model, off by default)**: `holdPowerW` (W, electrical, drawn whenever the servo is powered: quiescent plus holding torque; datasheet V · I_idle) and `energyPerDegJ` (J per degree of travel: `P = holdPowerW + energyPerDegJ · |θ̇|`, with `θ̇` the step's `(θ_after - θ_before) / Δt`; datasheet (V · I_moving - holdPowerW) / slew speed). It is a linear-in-speed model of a servo at constant load torque, not a measured servo curve, and ignores the dependence of the load on the aerodynamic hinge moment. It is drawn at the bus of the powertrain that feeds the rotor (as `auxiliaryPowerW`: no converter loss), so it sags the pack and shows in `battery[id].energyWh`; `rotors[id].servoEnergyJ` books each servo's energy (hold · t + J/deg · travel) whether or not a powertrain feeds the rotor. `estimate_endurance` adds the hold power of the powertrain's servos to the bus (`bus.servoHoldPowerW`; a hover has no travel) and takes `tiltDeg` (default `initialDeg`) so that with `totalThrustN` (the thrust along the mean rotor axis, i.e. the weight in a hover) a rotor tilted by `θ` puts out `T = share · (a(0) · t) / (a(θ) · t)`, `T = share / cos θ` when the servo turns the axis away from `t` by θ about an axis perpendicular to it. Absent servo-power parameters = exactly the earlier output (pinned). A pack past its cut-off stops the servo's draw and booking, as it stops the motors. The servo's torque limit and mechanical power are FLT-D55.
- **FLT-D55 (servo torque limit: llull's DC-servo model, off by default)**: `set_rotor_tilt` takes `stallTorqueNm` (N·m, datasheet stall torque), `noLoadRateDegS` (deg/s, datasheet no-load speed; absent = `rateDegS` is the no-load speed, and `rateDegS` may not exceed it) and `thrustArmM` (signed lever arm of the thrust line about the tilt axis, default 0: the hub is on the axis); `noLoadRateDegS` and `thrustArmM` need `stallTorqueNm`, which needs a no-load speed (else refused / load error). No source in `docs/validation` (the folder has none for servos): this is the textbook linear DC motor characteristic τ = τ_stall (1 − |ω| / ω_noload), labelled llull's model like FLT-D54. The hinge moment the assembly puts on the body about +k (k = the world tilt axis; the servo supplies its negative D) is computed each step from the state at the step's start (angle before the step, midpoint rpm, body rate): `L = thrustArmM · T − s · Q · (k · a) − k · (ω × H)` with T the thrust, Q the shaft torque, s = ±1 the spin, a the thrust axis at θ and H = I_s 2π n s a (`flight/servoTorque.ts`). The servo's own θ̇ k drops out of k · (ω_total × H), so the hinge sees only the body-rate gyroscopic term (rotor axis x, hinge y, yaw rate r: |L| = I_s Ω r). Not in the moment: the inertia of the tilting part (FLT-D51: the tilting parts are massless, so there is no θ̈ term and the law is quasi-static), aero moments of the nacelle / wing (none modelled), friction. Speed law (`loadedRateDegS`), with `cmd` the speed the lag / rate law asks for and d its sign: D opposing the motion and |D| <= τ_stall (1 − |cmd| / ω_noload): ω = cmd; D opposing and above that: ω = d · ω_noload (1 − |D| / τ_stall) (0 at |D| = τ_stall, the stall); |D| > τ_stall: back-driven in the load direction at ω = ω_noload (|D| / τ_stall − 1), the speed where a shorted motor's back torque τ_stall (1 + |ω| / ω_noload) balances the load (an assisting load runs at least at |cmd|); D assisting or cmd = 0 with |D| <= τ_stall: ω = cmd (brake / hold with up to the stall torque). The angle then moves by ω Δt and is clamped to the travel limits (a hard stop). The hinge moment is evaluated at the angle before the step, so a step has one-step lag (O(Δt)); the power sag of the motors (`packRpm`) is not fed into it. Output per rotor (only with `stallTorqueNm`): `peakHingeMomentNm` (largest |L|), `servoStallTime` (s the limit reduced the speed: slowed, stalled or back-driven) and `servoMechanicalEnergyJ` (∫ max(0, −L θ̇) dt, the work the servo did). Warning `FLT_TILT_SERVO_SATURATED` when the time is > 0. Mechanical power is reported apart and is NOT added to the FLT-D54 electrical draw: `energyPerDegJ` is measured on a datasheet at load, so adding τ θ̇ / efficiency would count the work twice (the model has no efficiency parameter). `trim_flight`, `linearize_flight`, `estimate_endurance` and the SITL servo ignore the limit (held angles / peer-commanded angles). Absent fields = exactly the earlier output (pinned by a sha-256 of a run_flight series). Evidence (`tests/unit/flight/flightTiltTorque.test.ts`): `I_s Ω r` to 1e-12 for the yaw / pitch-hinge geometry (ccw −, cw +), `c T`, `−s Q / √2` for a 45° hinge; a servo with margin reaches 40° at 0.2 + 40 / 80 s; a loaded one (D = 0.637 N·m, τ_stall 1, ω_noload 100) runs at 36.3 deg/s = ω_noload (1 − D / τ_stall) and does `D · 40°` = 0.445 J of work; a servo whose stall torque is below the load is back-driven at ω_noload (D / τ_stall − 1) and clamps at its travel limit.
- **FLT-D52 (one angle per servo, default off)**: no `tilt` = a fixed rotor with the very same code path (`tiltDeg = 0` returns the nominal axis unchanged); `initialDeg` is the angle at t = 0 unless the t = 0 set-point commands it; a SITL tilt needs a `channel` above the motor outputs; `set_rotor_tilt` refuses limits that exclude an existing scenario command; the first command each servo receives after a (re)start sets its angle without slewing (a PWM-0 frame or a PX4 `freeRun()` is no command) (ArduPilot / PX4 do not know the initial angle), a channel with no signal holds the last command.

**Evidence, follow-ups** (`tests/unit/flight/{flightTiltAware,flightTrimTilt,flightTiltPower}.test.ts`). The reference quad with every rotor canted 25° outward about its tangent axis, flown 4 s in hover with the controller: the tilt-aware mixer holds the start altitude to 1e-6 m (0 m measured, per-rotor thrust `m g / (4 cos 25°)` = 3.0165 N to 2e-3), the θ = 0 mixer (the same `mixer` given explicitly) sinks 0.184 m at its peak and is still 0.069 m low at 4 s (collective `m g` delivers `m g cos 25°`, an initial `(1 - cos θ) g` = 0.92 m/s² shortfall that the integrator then pays back). With only the diagonal pair r1, r2 canted 25° the aware mixer holds to 1e-14 m and the θ = 0 mixer drifts 0.091 m (0.035 m at 4 s). `trim_flight` canted 25°: level, every rotor `m g / (4 cos θ)` (rpm `sqrt(T / k)` to 1e-4), residual at round-off; all four rotors turned 20° about +y: pitch ±20.000° and `T = m g / 4`. The rpm column of `linearize_flight`'s `B` (central differences) equals the analytic `[2 k rpm sin θ r̂ / m, 2 k rpm cos θ / m, -s κ 2 k rpm cos θ / I_zz]` to 1e-6 and the vertical column against θ = 0 scales by `sqrt(cos θ)` (cos θ from the axis, 1 / sqrt(cos θ) from the higher hover speed). SITL hover PWM of the canted quad rises by `1 / sqrt(cos θ)` in rpm. Servo power: 4 servos at 0.5 W + 0.02 J/deg, one 30° rate-limited (30 deg/s) command over a 4 s run book `0.5 · 4 + 0.02 · 30` = 2.6 J each and the pack gives exactly 10.4 J more (terminal energy = bus energy).

**Left.** Mass / inertia of the tilting parts (see FLT-D51: the engine has no per-step mass update), a scheduled (transition) allocation that commands the angle. (The tilt row of the flight panel: built, `src/ui/panels/flight/FlightRotors.tsx`, `FlightTiltResult.tsx`.)
