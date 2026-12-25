# Rigid-body dynamics (motion physics)

llull can run a mechanism forward in time with real physics: mass and inertia from the CAD geometry, joints, gear
trains, engines and propellers, integrated by **MuJoCo** (Google DeepMind's C engine, official WASM build
`@mujoco/mujoco`, pinned) behind the injected `PhysicsEngine` interface (`@core/dynamics/physicsEngine`, architecture L9).
The same commands run in the `llull` CLI, on the local backend (what the desktop app uses while connected) and, while the backend is
unreachable, in the desktop app's own physics worker (`src/physics.worker.ts`: MuJoCo's WASM off the UI thread, warmed when the Physics
or Review panel opens).

## The model (document data, `doc.dynamics`)

| Command                                                   | What it adds                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_rigid_body`                                          | entities that move as one part; mass / centre of mass / full inertia tensor from their geometry (material density, else `density` kg/m³, default steel); `massKg` rescales; `fixed` welds to ground                                                                                                                                     |
| `add_body_joint`                                          | revolute (shaft, hinge, crank pin), prismatic (piston) or spherical (ball pin, loop closure only) joint to `ground` or a parent body, anchor in document units, damping, dry friction, initial speed. A body may be the child of several joints: closed loops (see below)                                                               |
| `add_transmission`                                        | gear / belt / lead screw / ball screw / rack and pinion between two joints: a near-rigid ratio constraint that loses power as friction on the driver (forward η_f, back-drive η_b, a thread from its geometry, self-locking when η_b <= 0) and can have backlash                                                                        |
| `add_spring`                                              | point-to-point spring-damper between two bodies (or a body and the ground): world attachment points, stiffness N/m, damping N·s/m, free length (default the distance at the modelled pose) or preload; a MuJoCo spatial tendon                                                                                                          |
| `set_joint_physics`                                       | friction model of a joint (coulomb, stiction, Stribeck, load-dependent), end stops (stiffness, damping ratio or restitution) and armature; `add_load_schedule` applies a force / torque profile to a body or joint                                                                                                                      |
| `add_motor`                                               | `torque_curve` engine (N·m vs rpm × throttle) or `speed` governor (holds rpm, max torque; on a prismatic joint m/s and N)                                                                                                                                                                                                               |
| `add_propeller`                                           | static-thrust propeller: T = Ct·ρ·n²·D⁴, P = Cp·ρ·n³·D⁵, Q = P/(2πn)                                                                                                                                                                                                                                                                    |
| `add_cylinder_pressure`                                   | gas pressure on a piston (prismatic joint) driven by a crank: `table`, `wiebe` (exact IMEP calibration) or `single_zone` (Woschni heat loss) model, four- or two-stroke; crank radius, rod length and TDC read from the joints                                                                                                          |
| `set_dynamics_solver`                                     | timestep (`auto` = 0.5 deg of crank), integrator, loop constraint stiffness and the residual tiers                                                                                                                                                                                                                                      |
| `set_gravity`, `delete_dynamics_item`, `inspect_dynamics` | gravity vector; removal with cascade; read-only listing (mass, inertia about the joint axis, problems) plus topology, mobility, redundancy and loop gaps                                                                                                                                                                                |
| `engine_quick_check`                                      | analytic slider-crank kinematics, torque, rod force, side thrust and MEP / torque / power without simulating                                                                                                                                                                                                                            |
| `simulate_motion`                                         | read-only run: final rpm per joint, settle time, engine torque/power, propeller thrust/torque/power/tip Mach, measured gear ratios, warnings; `detail: "series"` adds time series, `"poses"` adds body poses for playback. With loops or cylinders also `data.loops` (residual, tier, solver), `data.reactions` and `data.engineReport` |

### Free flight: rotors and body drag (13 FLT M1, [spec](aerospace/13-flight-dynamics/TECHNICAL_SPEC.md) section 13)

`add_rotor` fixes a rotor to a body (slice `doc.flight`): thrust T = Ct·ρ·n²·D⁴ along the body-fixed axis at the hub (so it tilts with the
airframe and an off-centre rotor adds r × F), J = V_axial/(nD) from the hub velocity v + ω × r, reaction torque Q = Cp·ρ·n²·D⁵/(2π) about
-spin·axis and gyroscopic torque -ω × H of the spinning parts. Coefficients are a sourced static pair (validated at |J| <= 0.05) or a [J, Ct, Cp]
table (PCHIP, held and flagged outside it, FLT_OUTSIDE_VALIDATED_RANGE); no default coefficients (FLT_TABLE_SOURCE_MISSING). The rotor speed is a
constant `rpm` until the flight controller (FLT-M2). `set_body_drag` gives a body quadratic drag -½·ρ·CdA_i·|v|·v_i in its own axes. The load
callback receives the pose and twist of the bodies the laws read (`SimulationModel.bodyStates` → `SimulationState.bodies`, step midpoint) and
returns moments as well as forces (`AppliedLoads.bodyMoments`); a model with no rotor or drag lists no body and runs bit-identically.
Each step the body-state pass (`mj_kinematics`, `mj_comPos`, `mj_comVel` of the current state) runs before the loads, the actuator block,
the servo gain schedule and the constraint physics; it only recomputes position and velocity quantities, so datasheet drives, governors,
transmissions and joint physics give the same results with an idle rotor as without (`tests/unit/flight/flightActuators.test.ts`). Rotor ids
share the dynamics id space: every dynamics command refuses a rotor's id, and `delete_dynamics_item` refuses an id that names both a rotor
and a motion profile (`add_motion_profile` lives in core and cannot see rotors).
`simulate_motion` reports `data.flight` (rotor thrust / torque / power / J range, drag speed and force, series with detail "series"). The work
of rotors and drag is not in the energy balance (FLT_ENERGY_UNCOUNTED).

UI: **Mechanisms › Physics** lists the bodies, runs _Simulate_, shows the operating point and an rpm chart, and replays
the motion in the 3D view (play / scrub / slow motion down to 1/100).

Engine layout: `packages/core/src/dynamics/physicsEngine.ts` (the injected port), `packages/domain-dynamics/src/{sim,commands}/` (plugin `dynamics`: doc → model, force laws, report, commands; alias `@dynamics/*`),
`packages/physics-mujoco/` (MJCF generation + stepping), `packages/physics-reference/` (independent reference engine for `check_motion_truth` `engines: ["reference"]`: minimal coordinates, hard loop and transmission constraints, end stops, dry friction, reactions, free 6-DOF root bodies (world linear + body angular velocity as MuJoCo, orientation chart re-centred each accepted step; spec 23 section 13.46; also `run_flight` / `flight_report` `engine: "reference"` and `llull sitl --integrator engine --engine reference`), Dormand-Prince 5(4); alias `@physics-reference/*`), `packages/core/src/geometry/{massProperties,entityMassProperties}.ts`.

### Datasheet motors and drives (PHY-23, [spec](physics/23-drives-physical-truth/TECHNICAL_SPEC.md) section 13)

`add_motor kind "dc"` stores a catalogue motor (R, L, kt = ke, rotor inertia, no-load current, optional gearhead and thermal data) with its source and grade;
the redundant sheet numbers are checked first (`check_motor_data`: stall current and torque, back-EMF constant, no-load speed, mechanical time constant,
speed/torque gradient, each within 2 %; `DRV_MOTOR_DATA_INCONSISTENT` unless `acceptInconsistent`). `add_motion_profile` stores a time profile (dwell, cam laws,
trapezoid, 7-segment S-curve, sine, tables; `evaluate_motion_profile` reads value / velocity / acceleration and the peaks), and `set_motor_drive` commands the
motor: `voltage` (exact winding law per step, current limit), `torque` (ideal current loop), `velocity` / `position` (discrete PI cascade with anti-windup,
tuned from a bandwidth and the reflected inertia, zero-order hold at `sampleHz`) or `prescribed` (high-gain servo along a profile: the effort is the inverse dynamics).
The law runs in the per-step `ActuatorBlock` of the physics port, so any engine integrates it; MuJoCo carries the rotor as joint `armature` (eta N^2 J) and the
no-load friction as a friction level. A lossy gearhead loses power in the direction the power flows through the mesh (motor torque less what the rotor itself takes): while the
load drives the motor the rotor weighs N^2 J / eta_b, and the braking current is (J_o alpha eta_b / N + N J alpha) / kt. `simulate_motion detail "drives"` returns per motor the voltage, current, shaft / joint torque, speed and powers, and the
energy ledger (electrical input, copper, magnetic, gearhead loss, friction, kinetic, closure). A speed motor with no sourced torque bound is flagged
`DRV_EFFORT_UNBOUNDED` by `check_dynamics`.

Three more kinds go through the same pipeline (add_motor, check_motor_data, set_motor_drive, ledger, size_drive, thermal, check_motion_truth, plots; spec section 13.25):
`pmsm` (amplitude-invariant dq model with ideal field-oriented control: T = 1.5 p lambda i_q, constant torque to the base speed then field weakening inside V_bus/sqrt(3) and the
current limit; modes torque, velocity, position, prescribed), `stepper` (hybrid: T = T_h(w) sin(N_r (theta_cmd - theta)) - detent - damping, pull-out from the datasheet curve or L/R;
open-loop modes position and velocity with full / half / micro steps; lost steps are counted in whole electrical periods and reported as `DRV_STEPS_LOST` with their time, never
silently passed) and `induction` (per-phase steady-state equivalent circuit, torque at the instantaneous slip, breakdown torque from the circuit; modes voltage = direct on line
with `frequencyHz`, frequency = V/f profile; rotor, stator and iron losses in the ledger). A mode a kind does not take is refused by name (`DRV_MODE_UNSUPPORTED`).

### Transmissions, joint physics and loads (PHY-23 DRV-M2, [spec](physics/23-drives-physical-truth/TECHNICAL_SPEC.md) section 13.14)

`add_transmission` replaces the old gear coupling (no compatibility kept): `gear` (ratio or tooth counts, η_f / η_b, `backlashDeg` with a mesh stiffness), `belt` (pulley diameters),
`lead_screw` (lead, mean diameter, μ, flank angle: η_f = tan λ / tan(λ + φ'), η_b = tan(λ - φ') / tan λ, a negative η_b locks the screw), `ball_screw` and `rack_pinion`.
The loss is a friction level on the driver joint, rewritten every step from the force the coupling transmits (forward |T|(1-η_f)/η_f, back-driven |T|(1-η_b)), so a joint at rest is held
exactly and there is no sign smoothing; backlash is a limited fixed tendon (free inside the gap, a one-sided spring-damper at each edge). `set_joint_physics` friction models
replace the joint's `friction` / `damping`: `stiction` (breakaway detected on the friction constraint, a Karnopp dead band holds the joint at rest), `stribeck`, `load_dependent`
(μ·r·(radial load + preload + moment / arm) read from the joint reaction). End stops are `range` rows with the acceleration-law `solreflimit` scaled by the inertia the joint pushes.
`simulate_motion` with `energy` lists every friction, transmission and stop loss in `data.ledger` (stops: minus the work of the stop minus the spring energy it still holds) and
`data.stops` gives the peak penetration and force. A given `timestep` with ω_n·Δt > 0.1 for a stop or backlash is refused (`DRV_STEP_TOO_COARSE`); the auto timestep is halved until it fits.

### Sizing, trusting and calibrating a drive (PHY-23 DRV-M3, [spec](physics/23-drives-physical-truth/TECHNICAL_SPEC.md) section 13.18)

`size_drive` runs the duty cycle of a driven datasheet motor (whole repeats of its profile) and reports peak and RMS current / shaft torque (trapezoid-weighted), speed, voltage, the winding
temperature from the 2-node thermal network (exact matrix exponential per step; steady value at the RMS current; runaway above the current where copper loss feeds itself), the margin of each
factor against the datasheet (capacity / demand - 1), the limiting factor and coded findings (`DRV_PEAK_OVER`, `DRV_RMS_OVER`, `DRV_SPEED_OVER`, `DRV_THERMAL_OVER`, `DRV_THERMAL_RUNAWAY`,
`DRV_VOLTAGE_LIMITED`, `DRV_MARGIN_LOW`, `DRV_PARAM_UNSOURCED`); `ratioSweep` re-runs copies of the model per gear reduction and names the best one beside the inertia match sqrt(J_load / J_motor).
`check_motion_truth` gives one verdict (`trusted` / `plausible` / `not_trusted`) from: the energy ledger closure (with the named cause of a servo jump start), a timestep study at dt, dt/2
(dt/4 with `level "full"`) with the observed order and the GCI of every output, stop / backlash penetration and the configuration-dependent stop inertia, effort bounds, provenance (the
lowest-grade input is named) and stored time-series references. `add_reference_data` takes a measured `series` (joint position / velocity, motor current / voltage / torque / speed, a ledger
energy), `compare_to_reference <id>` compares the model with it and `fit_drive_parameters` fits inertia, Coulomb and viscous friction (spin-down / spin-up) or resistance and torque constant
(step response) by linear least squares with 1-sigma values, refusing data that cannot separate the unknowns (`DRV_FIT_UNIDENTIFIABLE`). `check_prototype` adds `check_motion_truth` to its
dynamics check when the model has drive physics. `plot_simulation` draws `motor_current`, `motor_voltage`, `winding_temperature`, `operating_points` (torque against speed with the motor limits)
and `energy_ledger`.

### Springs, energy and unsettled-run warnings

`add_body_joint` takes `stiffness` (N·m/rad revolute, N/m prismatic; 1 N/mm = 1000 N/m) and `springReference` (rad or m from the modelled
pose, default 0) and maps them to MuJoCo `stiffness` / `springref`; a spring needs a tree joint (a loop-closing joint has no coordinate:
`simulate_motion` refuses it) and spherical joints take none. `simulate_motion energy: true` (automatic when a joint has a spring) adds
`data.energy` (kinetic, potential = gravity + springs relative to the start pose, total, energy dissipated by joint damping / friction,
largest departure of the total from its start value) and with `detail: "series"` `data.series.energy`; `plot_simulation` draws it as the
`energy` quantity. Checks: mass on a prismatic spring T = 2π√(m/k) to 5e-9; torsional oscillator and spring + gravity pendulum < 0.5 %;
undamped 30 deg pendulum total-energy drift 1e-13 of the peak; damped flywheel KE = ½I(ω0e^(-ct/I))² < 0.2 % and the loss equals the
dissipated energy (0.01 %). An unsettled joint is reported by direction: "still accelerating", "still decelerating", "oscillates with an
amplitude still decaying / growing", or neutrally "not yet steady".

`add_spring` joins two attachment points (world coordinates at the modelled pose, document units; each then rides on its body) with
F = k·(L - L0) + c·dL/dt along the line of the points (spatial tendon between two sites); L0 = `freeLengthMm`, else the distance minus
`preloadN`/k, else the distance. It works with any joint arrangement (rocker, four-bar link, free body). Its energy is in the potential
energy, its damper in `dissipatedJ`, and `data.springs` gives length range and force per spring. `delete_dynamics_item` removes it (also
when either body goes). `render_motion` draws each spring as a green zig-zag between the moving attachment points and lists them in
`data.frames[].springs`. Checks (`tests/unit/dynamicsSprings.test.ts`): mass on a spring to the ground T = 2π√(m/k) to 1e-9, static
deflection m·g/k exact, undamped energy drift 3e-9 (mass), < 0.5 % (rocker), 2e-5 (four-bar with a coupler spring).

Energy balance: `data.energy` also reports `inputWorkJ` (work of motors, speed governors and cylinder gas pressure, ∫τ·dθ per step from
the engine's applied forces and servo forces, plus the propellers' absorbed work), `propellerWorkJ` (∫Q|ω|dt, carried away by the air) and
`balanceErrorJ` = initial + input - dissipated - propellers - final (and `balanceErrorFraction`). Flywheel with a flat torque curve and
viscous damping to steady state: balance error 4e-10 relative; speed governor 3e-6; torque-curve motor + propeller < 1 %. Not counted:
the work of propeller thrust on a body that translates.

## Recipe (agent or CLI): engine → reduction gear → propeller

```jsonc
// llull --doc engine.llull.json run physics.json   then   llull --doc engine.llull.json simulate_motion duration=10
{
  "actions": [
    { "command": "add_rigid_body", "params": { "id": "crank", "entityIds": ["<crank / sun gear ids>"] } },
    { "command": "add_rigid_body", "params": { "id": "prop", "entityIds": ["<hub, spinner, blades>"], "density": 600 } },
    {
      "command": "add_body_joint",
      "params": { "id": "crank_j", "kind": "revolute", "child": "crank", "anchor": [0, 60, 800], "axis": [0, 1, 0], "initialRpm": 700 },
    },
    {
      "command": "add_body_joint",
      "params": { "id": "prop_j", "kind": "revolute", "child": "prop", "anchor": [0, 200, 800], "axis": [0, 1, 0] },
    },
    // planetary, ring fixed, sun 21 / ring 51: carrier = 21 / 72 of the sun speed
    {
      "command": "add_transmission",
      "params": { "kind": "gear", "driver": "crank_j", "driven": "prop_j", "ratio": 0.2917, "efficiency": 0.99 },
    },
    {
      "command": "add_motor",
      "params": {
        "joint": "crank_j",
        "kind": "torque_curve",
        "curve": [
          [600, 200],
          [2500, 285],
          [3675, 290.6],
          [4200, 0],
        ],
      },
    },
    // NACA TR-684, 3 blades, 15° at 0.75 R: Ct 0.132, Cp 0.061
    { "command": "add_propeller", "params": { "joint": "prop_j", "diameter": 1.4, "thrustCoefficient": 0.132, "powerCoefficient": 0.061 } },
  ],
}
```

Read the answer in the summary: the engine's settled rpm against its rated rpm says whether the propeller loads it
(below rated) or lets it over-rev (at the curve's fall-off); thrust, absorbed power and tip Mach follow. Planets: one
body + revolute joint per planet with `parent` = the carrier body, coupled to the carrier joint with ratio
`-ringTeeth / planetTeeth`.

## How it was verified (`tests/unit/{massProperties,mujocoPhysics,dynamics*}.test.ts`)

| Check                                                         | Source of truth                                           | Result                                                           |
| ------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- |
| Mass properties of box / cylinder / sphere, rotated, combined | closed-form formulas, parallel-axis theorem               | exact to 1e-9                                                    |
| Flywheel under constant torque: ω = τt/I                      | closed form                                               | 1e-8                                                             |
| Gear pair: driver feels I₁ + r²I₂                             | closed form                                               | < 0.2 %                                                          |
| Compound pendulum period                                      | closed form                                               | < 0.1 %                                                          |
| Propeller spin-up ω(t) = ω∞·tanh(kω∞t/I)                      | exact ODE solution                                        | 1.4e-6 relative at dt = 1 ms; **2nd-order convergence asserted** |
| Geared engine + propeller transient (8 s)                     | SciPy DOP853 on the reduced ODE (rtol 1e-11)              | final rpm identical; < 0.012 % during the start                  |
| Same model, native MuJoCo (C, Python) vs WASM                 | independent build of the engine                           | 7.8e-11 rad/s                                                    |
| Steady state and power balance                                | torque-balance root, P_engine = P_prop + P_bearing        | identical rpm; residual 3e-11 W                                  |
| Cessna 150 / O-200-A, 69" prop, static rpm                    | FAA TCDS 3A19 (2320–2470 rpm) + NACA TR-684 coefficients  | **2320 rpm**                                                     |
| Rotec R3600 radial, 3:2 PSRU, 84"×55" prop                    | Rotec data (2300–2400 prop rpm at take-off) + NACA TR-684 | 2033 rpm static (below take-off, as expected)                    |

Self-checks in every result: gear-ratio deviation (with when it happened), unsettled runs, propeller tip Mach > 0.85,
propeller figure of merit > 0.8 (no real propeller exceeds ~0.75).

## Closed loops, engines and reactions (PHY-21)

A joint graph may contain loops (slider-crank, four-bar, multi-cylinder engine). `dynamics/topology.ts` picks a spanning tree rooted at
the ground (prismatic joints first, then revolute, in creation order; the last-declared joint of a loop closes it) and
`inspect_dynamics` reports it with the mobility (Gruebler count, Jacobian rank, true degrees of freedom, redundant constraint rows and the
suggestion to make one planar loop joint `spherical`). Tree joints are MuJoCo coordinates; a loop closure is a `connect` equality (two
pins on the axis for a revolute joint, one for a spherical joint) with a stiff reference (`loopTimeConstantSteps` timesteps,
`loopImpedance` 0.9999). A prismatic joint cannot close a loop (`FPR_LOOP_PRISMATIC`); a loop open at the start pose is refused before
integrating (`FPR_LOOP_OPEN`, limit 1 µm). Loop joints have no coordinate: motors, gears, propellers and cylinder pressure sit on tree joints.

`simulate_motion` reports the largest loop-constraint violation (`data.loops.residualM`) against the physical pin clearance: pass up to
1 µm, warn up to 10 µm (`FPR_LOOP_DRIFT`, reactions approximate), fail above (reactions unreliable). The error scales with the
acceleration of the lightest body at the pin times the square of the constraint time constant: lower the timestep for light bodies under
large gas forces. `reactions` (`peaks` by default with loops) gives force and moment on the child of every joint and loop, in world axes
at the joint anchor, with peak, time and crank angle. For a driven joint the component along its axis includes the drive force itself.

`add_cylinder_pressure` applies the gas force as the generalised force of the piston joint; `data.engineReport` gives, over the last full
cycle, the torque against crank angle (1 deg), mean torque, indicated power, IMEP, the cycle-energy closure (gate 0.5 %), speed ripple
against the analytic ΔE/(I·ω²) and the peak wrist-pin, rod, side-thrust, crank-pin and main-bearing loads.

| Check (`tests/unit/{mujocoLoops,mujocoEngine,mujocoEngineStatic,engineAnalytic}.test.ts`) | Source of truth                      | Result       |
| ----------------------------------------------------------------------------------------- | ------------------------------------ | ------------ |
| Slider-crank r 49.2125 mm, l 150 mm at 2700 rpm: piston travel against crank angle        | exact kinematics x(θ)                | < 1e-6 m     |
| Crank held at 30..150 deg under 1000 N: crank torque, rod force, side thrust              | F·dx/dθ, F/cos β, F·tan β            | < 0.5 %      |
| Governed engine, pressure curve from a Wiebe model: cycle energy                          | ∮T dθ against Σ∮p dV                 | < 0.5 % gate |
| Flywheel engine: speed ripple                                                             | ΔE/(I·ω₀²) from the run torque curve | < 5 %        |
| Gear 51/21 behind the loop mechanism                                                      | tooth counts                         | < 0.1 %      |

## Limits (by design, for now)

- Propeller (`add_propeller`): a fixed world thrust direction and a constant airspeed; for free flight use `add_rotor` (body frame, J from the state). Coefficients supplied by the user (published data or a test); no blade-element model yet. Rotors: constant speed, no wind, no motor / battery chain, no ground effect yet (13 FLT M2..M7).
- Engine: a mean torque curve (`add_motor`) or, with `add_cylinder_pressure`, individual cylinder gas pulses on a slider-crank. No engine friction (FMEP), gear efficiency, tabulated propeller coefficients or calibration to a brake torque yet: indicated, not brake, values. The crank must turn in the positive sense of its joint axis.
- No contacts / collisions (pure multibody dynamics). Loop closures are soft constraints, gated against the pin clearance (see above); a spherical joint cannot carry a body on its own.
- Spin-up time depends on rotating inertia that is modelled: parts absent from the CAD (a crankshaft) are absent from it.
- Kinematic joint names on `add_body_joint` (SC-F4): `ball` is the `spherical` joint (MuJoCo ball); `revolute` / `prismatic` map to hinge / slide. `rigid`, `cylindrical`, `pin_slot`, `planar` and `cam` have no single MuJoCo joint and are refused with the composition to use (see [MECHANISMS.md](MECHANISMS.md)).
