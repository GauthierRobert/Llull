# FLT-M6a: lock-step SITL integrates with a local RK4, not the physics port

Status: accepted (2026-11). Scope: `packages/domain-dynamics/src/flight/sitl/`, `server/src/flight/sitlBridge.ts` (L2, L6, L9, C7).

## Problem

ArduPilot's JSON SITL backend is lock-step: one servo packet per frame, one state reply per frame, with the PWM of the next frame unknown until
the reply is sent. `PhysicsEngine.simulate(model, options)` (`@core/dynamics/physicsEngine`) runs a whole trace for a model whose loads are
callbacks fixed up front. It cannot be advanced one frame, paused, fed new inputs and resumed. Re-simulating from t = 0 every frame is O(n²) and the
engine state (MuJoCo data) is not exposed.

## Decision

The session integrates the free body itself (`sitl/rigidBody.ts`: RK4 on position, velocity, attitude quaternion and body rate, substeps of at most 1 ms)
and reuses the flight laws unchanged (`rotorOutput`, `bodyDragForce`, `prepareVehicle` for mass, inertia and rotors). A vehicle is one free rigid body
(`FLT_VEHICLE_MULTIBODY` already enforces this for `run_flight`), so no joints or contacts are needed; the ground is a plane. Pure code stays in
`domain-dynamics` (no sockets); the UDP loop is a host transport in `server/`. No new tool was added to the registry (cardinal rule).

## Consequences

- The bridge physics and `run_flight` share the force laws but not the integrator; a vehicle differs only by integration error (RK4 at 1 kHz vs MuJoCo RK4).
- Modelled since FLT-M6b: battery sag, wind, ground friction (see SITL.md). Not modelled: tilt servos (no tilting rotors in the vehicle model).

## As built: incremental engine port

`PhysicsEngine.session?(model, timestep): PhysicsSession` (`@core/dynamics/physicsEngine`): `advance(durationS, inputs?)`, `state()`, `dispose()`. `inputs` (`SessionInputs`: `jointForces`, `bodyForces`, `bodyMoments`) are added to what
`model.loads` returns at every step and held for the call; the duration must be a whole number of timesteps (1e-9 of a step); NaN / unknown ids / a bad step / a spent session throw a `PhysicsSessionError` with a code
(`INPUT_NOT_FINITE`, `INPUT_UNKNOWN_ID`, `STEP_NOT_MULTIPLE`, `SESSION_DISPOSED`, `SESSION_FAILED`). Both engines turned their `simulate` loop into a generator that yields a state reader after every step;
`simulate` drives it to the end, a session step by step (`createSteppedSession`), so N steps with constant inputs equal `simulate` bit for bit (tested on MuJoCo and the reference engine) and `dispose` runs the loop's `finally`
(frees `mjModel` / `mjData`). The reference session steps one physics step per chunk (`simulate` with `sampleInterval = timestep` chunks the same way). The reference engine still refuses free bodies, so SITL's `engine` integrator is MuJoCo only.

`sitlSession` gained `integrator: 'local_rk4' | 'engine'` (default `local_rk4`, output bit-identical to before) and `engine`; the vehicle is a free body, `rotorOutput` / drag forces and the ground (Coulomb plane contact expressed as per-step force
inputs, since the engine port has no plane) are inputs. Engine vs local RK4 numbers and limits (held-wrench accuracy; a new frame length restarts the session at the current state, 2026-12-02) are in `docs/aerospace/13-flight-dynamics/SITL.md`. The PX4 bridge uses it through `vehicle: { integrator, engine }`.
`rigidBody.ts` stays as the default integrator (it is more accurate for a rotating thrust axis: four wrench evaluations per step against one).

## As built: engine ground plane (follow-up)

`SimulationModel.ground` (`{ point, normal, friction, timeConstantS? }`, spec 23 section 13.50) is a plane the free bodies touch at their centre of mass: normal contact plus Coulomb friction, compiled by MuJoCo to a native plane geom and a 1 um point geom per free body. Choices:

- **Port shape**: one plane in the model, not per-body contact points or collision geometry. SITL's vehicle is already a point of contact at its centre of mass (no tipping, no wheel geometry), so the port stays minimal; a body-shaped contact is a later widening (`contactPoints` per body) and would not change this field.
- **Reference engine refuses it** (`ReferenceRefusal`, named): it has no contact law for free bodies (stops are rows on a joint coordinate, friction levels are fixed before the step), and Coulomb friction needs a limit that follows the support force of the same solve. SITL on the reference engine keeps the per-step force inputs.
- **Option, not default**: `SitlSessionOptions.engineGroundContact: 'inputs' | 'plane'` (CLI `--ground-contact`, with `--integrator engine`); default `inputs`, so `integrator: 'engine'` output stays bit-identical on both engines and `local_rk4` is untouched (`engineGroundContact` is ignored there). Not the default because the reference engine cannot run `plane`, and the MuJoCo contact is soft (a few mm of dynamic sag on a 3 m/s landing, a stretched low-speed stop and a 16 um/s creep on a held slope) where the inputs path is exact against the local contact.
- Under `plane` the session still holds the vehicle level while it rests on the plane (a moment input that zeroes its angular rate and cancels the rotor moment (a tilted landing stays tilted), released when the net force leaves the plane), as the local integrator does; the engine's point contact has no rolling resistance, so `rollingResistance` other than 0 is refused when the session is made. A refusal by the engine (reference) is an error reply, not a crash.
- Contact time constants: the normal's is 4 physics steps (`PLANE_TIME_CONSTANT_STEPS`; 2 is the stiffest MuJoCo keeps stable); the friction rows get their own 0.1 s reference (an explicit `<pair>` with `solreffriction`). With the normal's 4 ms on the friction too, a slide hopped 0.34 / 3.2 / 8.8 mm at 1 / 3 / 5 m/s (nonlinear, nearly independent of dt; `impratio` and `noslip_iterations` did not change it), which lifted the vehicle past the rest height and made the accelerometer swing between 0 and hundreds of m/s2; at 0.1 s the hop is 1.7 / 12 / 28 um. The accelerometer reads dv / h - g, except that at rest on the plane it reads -g along the normal: the gate is a normal speed under `PLANE_REST_SPEED_MPS` = 0.05 m/s before AND after the step (above the hop's ~0.02 m/s, far below a landing) on top of the rest height, so a landing impact shows in full (300 m/s2 from 0.2 m) and the reading is back at -g once at rest. `engineGroundContact: 'plane'` with no ground (`groundAltitudeM: null`) is refused.
  Numbers (vehicle of the quad fixture, mu 0.6, 1 ms substeps): plane stop distance from 3 m/s 0.77224 m against 0.76479 m closed form, +0.97 % (inputs 0.76479, local 0.76603); at rest 1.1e-8 m after 10 s; speed at 0.25 s within 0.0006 m/s of 3 - mu g t (inputs and local 3e-14); a 0.2 m landing peaks 1.4 mm into the plane (IMU 300 m/s2 at the impact) and ends at rest within 1e-5 m.
