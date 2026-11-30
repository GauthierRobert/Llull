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

## Planned: incremental engine port

Add `PhysicsEngine.step`-style API (create a session from a `SimulationModel`, `advance(dt, inputs)`, read `SimulationState`) as a core change owned by
the core lane, then replace `rigidBody.ts` by the engine session. `sitlSession.ts` keeps its wire and frame logic; only `advanceFrame` changes.
The PX4 lock-step bridge (FLT-M6c, MAVLink HIL over TCP) reuses the same session through `SitlSession.advance(dt, pwm)`.
