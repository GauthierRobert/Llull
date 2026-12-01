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
inputs, since the engine port has no plane) are inputs. Engine vs local RK4 numbers and limits (constant frame length, held-wrench accuracy) are in `docs/aerospace/13-flight-dynamics/SITL.md`. The PX4 bridge uses it through `vehicle: { integrator, engine }`.
`rigidBody.ts` stays as the default integrator (it is more accurate for a rotating thrust axis: four wrench evaluations per step against one).
