# FLT-M6a: ArduPilot JSON SITL bridge

`llull sitl ardupilot` runs the flight model of a document as the physics backend of ArduPilot SITL (`--model JSON`, UDP, lock-step).
ArduPilot sends one servo packet per frame; llull advances the vehicle by one ArduPilot frame (1 / frame rate) and answers one JSON state.

## Where the code is

| Piece | File |
| --- | --- |
| Wire format (servo packet parse / encode, JSON reply) | `packages/domain-dynamics/src/flight/sitl/ardupilotWire.ts` |
| Frame conversions (world / body <-> NED / FRD, Euler angles) | `.../sitl/sitlFrames.ts` |
| Rigid-body RK4 stepper | `.../sitl/rigidBody.ts` |
| Vehicle from the document, PWM -> rpm, hover PWM | `.../sitl/sitlVehicle.ts` |
| Lock-step session (PWM in, JSON out) | `.../sitl/sitlSession.ts` |
| UDP loopback loop (the only socket) | `server/src/flight/sitlBridge.ts` |
| CLI | `server/src/cli/sitl.ts` (`llull help sitl`) |

The session uses the flight laws of `run_flight` (`rotorOutput`, `bodyDragForce`) but its own small RK4 integrator: `PhysicsEngine.simulate`
runs a whole trace and cannot be stepped one frame at a time, so a MuJoCo-backed lock-step needs an incremental engine port (a core change, not done).

## Conventions (stated once, tested in `tests/unit/flight/sitlArdupilot.test.ts`)

- llull world: +X north, +Y west, +Z up; the vehicle at its modelled pose faces +X. llull body: FLU (x forward, y left, z up).
- ArduPilot: world NED, body FRD. Both maps are the half-turn about x: `(x, y, z) -> (x, -y, -z)`; a quaternion `(w, x, y, z) -> (w, x, -y, -z)`.
- Positive roll = right wing down, positive pitch = nose up, positive yaw = clockwise from above. Rotors turning faster on the left side give positive roll,
  on the front side positive pitch, and counter-clockwise rotors faster give positive yaw (their reaction torque turns the body clockwise).
- `accel_body` is specific force: -g on z (FRD) at rest or in hover. `position` is NED from the start pose.

## Motors

Servo outputs 1..N drive the rotors in the order of `--rotors r1,r2,..` (default: rotor ids sorted). PWM 1000..2000 is 0..max rpm, linear in rpm
(thrust goes with throttle squared; ArduPilot's `MOT_THST_EXPO` compensates). Max rpm: `--max-rpm`, else the vehicle's flight controller, else the rotor's `rpm`.
Rotor speed follows the command through a first-order lag (20 ms). The hover PWM per output is printed at start (it is rounded to whole microseconds
on the wire: 1 us is 0.1 % of the range). Not modelled yet: battery / powertrain sag, wind, rotor tilt servos, ground friction (the ground is a plane at the
start height, `--ground-z` / `--no-ground`). PX4 is the second half of FLT-M6.

## Owner check against real ArduPilot (VIS-HUMAN style, not run in CI)

1. Build or install ArduPilot SITL (GPL, never bundled; FLT-D2). Start llull first: `llull sitl ardupilot --doc drone.llull.json --port 9002`
   (add `--rotors` in the SERVOn_FUNCTION order of the frame; for a quad X in ArduCopter motor order 1 front-right, 2 rear-left, 3 front-left, 4 rear-right).
2. In another shell: `sim_vehicle.py -v ArduCopter -f quad --model JSON --console --map` (JSON backend default is 127.0.0.1:9002).
3. Check that the console reports IMU / EKF ready, then `mode guided`, `arm throttle`, `takeoff 5`. Expect: a stable climb to 5 m and hover without
   oscillation; `mode stabilize` with no input holds level. Set `MOT_THST_HOVER` near the hover throttle printed by llull to speed convergence.
4. Verify signs: roll / pitch / yaw stick inputs in `mode stabilize` rotate the vehicle the expected way in the MAVProxy map and attitude graph (`graph ATTITUDE.roll`).
   A runaway on arm usually means a wrong motor order or spin direction (`--rotors`, rotor `spin` in the document).
5. The bridge ends when ArduPilot stops sending (`--idle-s`, default 5 s) and prints the frame count.
