# FLT-M6a: ArduPilot JSON SITL bridge

`llull sitl ardupilot` runs the flight model of a document as the physics backend of ArduPilot SITL (`--model JSON`, UDP, lock-step).
ArduPilot sends one servo packet per frame; llull advances the vehicle by one ArduPilot frame (1 / frame rate) and answers one JSON state.

## Where the code is

| Piece                                                        | File                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------- |
| Wire format (servo packet parse / encode, JSON reply)        | `packages/domain-dynamics/src/flight/sitl/ardupilotWire.ts` |
| Frame conversions (world / body <-> NED / FRD, Euler angles) | `.../sitl/sitlFrames.ts`                                    |
| Rigid-body RK4 stepper                                       | `.../sitl/rigidBody.ts`                                     |
| Vehicle from the document, PWM -> rpm, hover PWM             | `.../sitl/sitlVehicle.ts`                                   |
| Lock-step session (PWM in, JSON out)                         | `.../sitl/sitlSession.ts`                                   |
| UDP loopback loop (the only socket)                          | `server/src/flight/sitlBridge.ts`                           |
| CLI                                                          | `server/src/cli/sitl.ts` (`llull help sitl`)                |

The session uses the flight laws of `run_flight` (`rotorOutput`, `bodyDragForce`) but its own small RK4 integrator: `PhysicsEngine.simulate`
runs a whole trace and cannot be stepped one frame at a time (decision `docs/decisions/FLT-M6-sitl-lockstep.md`, which also plans the incremental engine port).

## Conventions (stated once, tested in `tests/unit/flight/sitlArdupilot.test.ts`)

- llull world: Z up, true north = +Y rotated `siteContext.northAngleDeg` counter-clockwise (default 0: +Y north, +X east); a vehicle modelled along +X faces east at north angle 0 (set the site north angle, or model it along +Y, to have it face north). llull body: FLU (x forward, y left, z up).
- ArduPilot: world NED, body FRD. Vector: `v -> (v . north, v . east, -v_z)` and body `(x, y, z) -> (x, -y, -z)`; attitude `q_ned = q_W q q_B*` (`q_W` the world map, `q_B` the half-turn about x).
- Positive roll = right wing down, positive pitch = nose up, positive yaw = clockwise from above. Rotors turning faster on the left side give positive roll,
  on the front side positive pitch, and counter-clockwise rotors faster give positive yaw (their reaction torque turns the body clockwise).
- `accel_body` is specific force: -g on z (FRD) at rest or in hover. `position` is NED from the start pose.

## Motors

Servo outputs 1..N drive the rotors in the order of `--rotors r1,r2,..` (default: rotor ids sorted). PWM 1000..2000 is 0..max rpm, linear in rpm
(thrust goes with throttle squared; ArduPilot's `MOT_THST_EXPO` compensates). Max rpm: `--max-rpm`, else the vehicle's flight controller, else the rotor's `rpm`.
Rotor speed follows the command through a first-order lag (20 ms). The hover PWM per output is printed at start (it is rounded to whole microseconds
on the wire: 1 us is 0.1 % of the range). Not modelled: rotor tilt servos (the vehicle model has no tilting rotors). PX4 is the second half of FLT-M6.

## Battery sag (FLT-M6b)

A document with `add_battery` + `add_flight_powertrain` for the flown rotors runs the flight block's own power chain (`flight/powerBlock.ts`, `sitl/sitlPower.ts`) each
physics substep: shaft torque -> DC motor current and voltage -> ESC -> pack current (OCV(SoC) - R_int I, Peukert drain) -> terminal voltage. The rotor speed is
capped at what the previous step's terminal voltage sustains (`packRpm`), so the thrust margin falls as the pack sags or empties; the low-voltage cut-off latches (motors
stop) until ArduPilot restarts (frame counter goes back). The reply carries `"battery":{"voltage":V,"current":A}` (lowest terminal voltage, summed current; JSON
backend readme, "Battery"). Without a powertrain the supply is ideal and no `battery` field is sent. A jump from idle to full throttle in one frame can collapse a pack that
cannot deliver the power (cut-off): ArduPilot's arming ramps the motors, and the 20 ms lag spreads the first step.

## Wind (FLT-M6b)

The scenario's wind (`--scenario ID`: steady + 1-cosine gusts + seeded Dryden / von Karman turbulence, realised once for 600 s, held after) moves the air; rotor inflow and
body drag read the velocity relative to it, exactly as `run_flight`. `--wind-ned N,E,D` replaces the steady part (m/s, the way the air moves, NED). Deterministic: the same seed gives the
same replies. With any wind the reply carries `"velocity_wind":[N,E,D]` (JSON backend readme, "Wind Vector").

## Ground friction (FLT-M6b)

The ground is a plane through the start point (flat, or `--slope-deg D --downhill-deg A`: descending towards the world direction A degrees counter-clockwise from +X). The
vehicle touches it at its centre of mass. One Coulomb coefficient mu (`--ground-friction`, default 0.6, static = kinetic) acts on the support force: a vehicle at rest is held
while the pull along the plane stays under mu times the support (tan slope < mu on a slope), above it slides with a = g (sin - mu cos); a landing at speed loses mu times its impact
speed off its slide. `--rolling C` (default 0, a skid vehicle) is an extra deceleration C_rr times the support while the vehicle moves; it never holds it. Rotation is stopped on contact.
No tipping or wheel geometry. `--downhill-deg` needs `--slope-deg`.

Turbulence is realised in 600 s segments: segment k uses seed + k, so a session of any length is deterministic and never repeats; the field restarts independently at each boundary.
The reply sends no `airspeed` (copter frames only; a fixed-wing frame would need it). `velocity` is written before `velocity_wind` because ArduPilot finds keys with a substring search.

## The `sitl_bridge` command

`sitl_bridge autopilot=ardupilot_json [port scenario body rotors maxRpm]` is a read-only registry command (the spec's host-transport rule: no socket, no side effect). It compiles the
same vehicle the bridge flies (null kernel, mesh mass properties, exactly as the CLI) and reports servo mapping, max rpm, hover PWM, battery feeds, wind, and the `llull sitl ardupilot` line to run. `px4` is refused with `FLT_SITL_TOOL_MISSING`.
The spec called it mutating ("records session"); no flight-run record exists yet (`record_flight_run` is unbuilt), so nothing is recorded: revisit with the PX4 half.

## Owner check against real ArduPilot (VIS-HUMAN style, not run in CI)

1. Build or install ArduPilot SITL (GPL, never bundled; FLT-D2). Start llull first: `llull sitl ardupilot --doc drone.llull.json --port 9002`
   (add `--rotors` in the SERVOn_FUNCTION order of the frame; for a quad X in ArduCopter motor order 1 front-right, 2 rear-left, 3 front-left, 4 rear-right).
2. In another shell: `sim_vehicle.py -v ArduCopter -f quad --model JSON --console --map` (JSON backend default is 127.0.0.1:9002).
3. Check that the console reports IMU / EKF ready, then `mode guided`, `arm throttle`, `takeoff 5`. Expect: a stable climb to 5 m and hover without
   oscillation; `mode stabilize` with no input holds level. Set `MOT_THST_HOVER` near the hover throttle printed by llull to speed convergence.
4. Verify signs: roll / pitch / yaw stick inputs in `mode stabilize` rotate the vehicle the expected way in the MAVProxy map and attitude graph (`graph ATTITUDE.roll`).
   A runaway on arm usually means a wrong motor order or spin direction (`--rotors`, rotor `spin` in the document).
5. The bridge ends when ArduPilot stops sending (`--idle-s`, default 5 s) and prints the frame count.
