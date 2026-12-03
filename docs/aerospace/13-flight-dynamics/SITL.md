# FLT-M6: SITL bridges (ArduPilot JSON, PX4 lock-step)

`llull sitl ardupilot` runs the flight model of a document as the physics backend of ArduPilot SITL (`--model JSON`, UDP, lock-step).
ArduPilot sends one servo packet per frame; llull advances the vehicle by one ArduPilot frame (1 / frame rate) and answers one JSON state.

## Where the code is

| Piece                                                        | File                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------- |
| Wire format (servo packet parse / encode, JSON reply)        | `packages/domain-dynamics/src/flight/sitl/ardupilotWire.ts` |
| Frame conversions (world / body <-> NED / FRD, Euler angles) | `.../sitl/sitlFrames.ts`                                    |
| Rigid-body RK4 stepper (`local_rk4`)                         | `.../sitl/rigidBody.ts`                                     |
| Engine-session body + ground contact (`engine`)              | `.../sitl/sitlEngineBody.ts`                                |
| Vehicle from the document, PWM -> rpm, hover PWM             | `.../sitl/sitlVehicle.ts`                                   |
| Lock-step session (PWM in, JSON out)                         | `.../sitl/sitlSession.ts`                                   |
| UDP loopback loop (the only socket)                          | `server/src/flight/sitlBridge.ts`                           |
| CLI                                                          | `server/src/cli/sitl.ts` (`llull help sitl`)                |

The session uses the flight laws of `run_flight` (`rotorOutput`, `bodyDragForce`) and one of two integrators, chosen by `integrator` (CLI `--integrator local_rk4|engine`, default `local_rk4`; with `engine`, `--engine mujoco|reference` picks the physics engine, default `mujoco`; `--engine` without `--integrator engine` is a usage error):

- `local_rk4` (default, unchanged output): the bridge's own RK4, four wrench evaluations per physics substep, Coulomb ground inside the step.
- `engine`: the vehicle is a free body of a stepped `PhysicsEngine.session` (MuJoCo, RK4 at the substep). Per substep the flight wrench (rotors, drag, evaluated at the start state) and the ground contact
  are held as per-step inputs (`SessionInputs.bodyForces / bodyMoments`). The ground is a one-step velocity-level contact expressed as a force (support removes the normal velocity and 20 % of any penetration per step (the recovery speed is capped at g h, so a landing does not rebound: from 0.2 m it stays under 1 mm and ends at rest),
  Coulomb friction sticks or slides, a supported body is held level), not an engine plane: an impact can sink up to |v| h / 2 for one step before it is pushed out. A lost engine session is an error reply (ArduPilot) or ends the PX4 run; the session then refuses frames until restart, and `dispose` is final. The engine timestep is fixed per engine session, so a packet that changes the frame length
  restarts the session at the current state with the new timestep (2026-12-02): position, velocity, attitude and rates carry over, the new session's t = 0 pose is the turned
  body (its inertia given in world axes, R I R^T, and its reported rotation composed with the attitude at the restart; no core change). Measured: a torque-free tumble of an asymmetric body
  (I = 0.03 / 0.05 / 0.07) restarted at 0.3 s matches the uninterrupted session to 1e-9 on both engines; frames 400 -> 1000 -> 250 -> 400 Hz agree with `local_rk4` as at a
  constant rate (hover / climb 1e-9, roll 1e-2). A restart the engine refuses mid-flight refuses every later frame until `restart` (the vehicle is never put back at its start). Each restart builds a new engine session (MuJoCo recompiles its model): a peer that alternates rates pays that per packet (real ArduPilot sends a constant SIM rate; PX4's step is fixed). Needs an engine with stepped sessions: MuJoCo (installed by the CLI) or the reference engine (`createReferencePhysics()`, free bodies since spec 23 section 13.46; same results to 1e-6 against MuJoCo, tested with the fake ArduPilot / PX4 peers).
  Measured against `local_rk4` on the reference quad over 1 s of 400 Hz frames: hover 4e-16 m / 6e-16 m/s, climb (+40 us) 0, roll (+-25 us differential for 0.25 s) 4.1e-3 m / 7.5e-3 m/s / 3e-13 rad
  (the held-wrench integration error under a rotating thrust axis); free fall with no thrust is z = g t^2 / 2 to 1e-9 relative.

- `--ground-contact plane` (option `engineGroundContact: 'plane'`, with `engine`, default `inputs`): the ground is the engine's own plane (`SimulationModel.ground`, spec 23 section 13.50) instead of per-step inputs: MuJoCo only (the reference engine refuses it by name; the frame is then an error reply),
  no `--rolling` (Coulomb only, refused up front), contact time constant 4 physics steps. While the vehicle rests on the plane its angular rate is zeroed and the rotor moment cancelled (a tilted landing stays tilted, it is not levelled), and the accelerometer reads -g along the plane normal only while the normal speed is under 0.05 m/s before and after the step (an impact reads in full: 300 m/s2 from 0.2 m; the engine's soft contact jitters the normal velocity by mm/s, which dv / h would turn into tens of m/s2); otherwise, and along the plane, it reads dv / h - g. `plane` with no ground is refused. Measured on the reference quad (mu 0.6, 1 ms substeps): the slide from 3 m/s stops at 0.77224 m against the closed form v0^2 / (2 mu g) = 0.76479 m (+0.97 %), at 0.25 s its speed is within 0.0006 m/s of 3 - mu g t,
  at rest 1.1e-8 m after 10 s (accelerometer -g), a 0.2 m landing peaks 1.4 mm into the plane and ends at rest (the soft contact; the inputs path stays on the plane), a slope holds below atan(mu) and slides above it. The friction rows have their own slow reference (0.1 s, `solreffriction`): a sliding body hops 1.7 / 12 / 28 um at 1 / 3 / 5 m/s (a 4 ms friction reference hopped 0.34 / 3.2 / 8.8 mm, past the 0.1 mm rest height of the IMU switch), and the quad's accelerometer stays within 1 m/s2 of -g on every frame of a 1, 3 or 6 m/s slide. The price: a low-speed stop is stretched (+9 % at 1 m/s, +1 % at 3 m/s, none at 6 m/s) and a vehicle held on a slope below the friction angle creeps about 16 um/s. Use `inputs` where an exact stop matters.

The stepped session itself is the core port `PhysicsEngine.session(model, timestep)` (`advance(dt, inputs)`, `state()`, `dispose()`): the same loop as `simulate` run as a generator, so N steps with constant inputs are bit-identical to `simulate` (decision `docs/decisions/FLT-M6-sitl-lockstep.md`).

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
on the wire: 1 us is 0.1 % of the range). Not modelled: rotor tilt servos (the vehicle model has no tilting rotors).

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
No tipping or wheel geometry. `--downhill-deg` needs `--slope-deg`. `--downhill-bearing-deg B` gives the same direction as a compass bearing (degrees clockwise from true north, so
0 = north, 90 = east; true north is the site's north angle, `worldAngleOfBearing` in `sitl/sitlFrames.ts`); it replaces `--downhill-deg` (giving both is a usage error).

Turbulence is realised in 600 s segments: segment k uses seed + k, so a session of any length is deterministic and never repeats; the field restarts independently at each boundary.
The reply sends no `airspeed` (copter frames only; a fixed-wing frame would need it). `velocity` is written before `velocity_wind` because ArduPilot finds keys with a substring search.

## The `sitl_bridge` command

`sitl_bridge autopilot=ardupilot_json [port scenario body rotors maxRpm]` is a read-only registry command (the spec's host-transport rule: no socket, no side effect). It compiles the
same vehicle the bridge flies (null kernel, mesh mass properties, exactly as the CLI) and reports servo mapping, max rpm, hover PWM, battery feeds, wind, and the `llull sitl ardupilot` line to run. `autopilot=px4` reports the same vehicle with the `llull sitl px4` line (default TCP port 4560); `FLT_SITL_TOOL_MISSING` is no longer raised.
The spec called it mutating ("records session"); no flight-run record exists yet (`record_flight_run` is unbuilt), so nothing is recorded.

## PX4 lock-step bridge (FLT-M6c): `llull sitl px4`

PX4's `simulator_mavlink` is the TCP client (`-c 4560`: it connects to the simulator and retries until it is accepted; read from PX4 `SimulatorMavlink.cpp`, main, 2026-11-30), so llull
listens (default `127.0.0.1:4560`), one PX4 at a time (a second connection is closed). Under lock-step PX4's clock moves only on `HIL_SENSOR` `time_usec`, and its start-up
and first actuator outputs need simulated time to pass before any `HIL_ACTUATOR_CONTROLS` exists (time 0 is the lock-step scheduler's "unset" value). So llull starts the clock at one step
and, until PX4's first controls message, free-runs: one step with the motors stopped and one batch per `--step-us` of wall time (`Px4Session.freeRun`, a timer in `px4Bridge.ts`, as Gazebo's
`mavlink_interface` does until `received_first_actuator_`). From the first `HIL_ACTUATOR_CONTROLS` on it is pure lock-step: one batch per received controls message, no timer. A batch is
`HIL_SENSOR` (every step), `HIL_GPS` (every 0.1 s, also at the first step) and the ground truth `HIL_STATE_QUATERNION` (every step).
Every step advances the same vehicle session as ArduPilot (`SitlSession.advance`, 4 ms by default, `--step-us`); a new TCP connection restarts the vehicle and its stream parser.
Before the first controls the start timeout (`--start-s`) applies, after it the idle timeout (`--idle-s`). `HIL_GPS` course over ground is 65535 (unknown) below 0.05 m/s.

| Piece                                                     | File                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------- |
| MAVLink v2 frame encode, v1 / v2 stream decode, CRC       | `packages/domain-dynamics/src/flight/sitl/px4/mavlink.ts`      |
| The five messages (field tables in wire order, CRC_EXTRA) | `.../sitl/px4/mavlinkMessages.ts`                              |
| Sensor values (IMU, mag, ISA baro, GPS, truth)            | `.../sitl/px4/px4Sensors.ts`                                   |
| Lock-step session (bytes in, frames out)                  | `.../sitl/px4/px4Session.ts`                                   |
| TCP server (the only socket)                              | `server/src/flight/px4Bridge.ts`; CLI `server/src/cli/sitl.ts` |

- Frames: NED world, FRD body (as ArduPilot). `HIL_SENSOR`: specific force `m/s^2` (-g on z at rest), `rad/s`, magnetic field in gauss (constant NED earth field 0.2112, 0.0043, 0.4298 rotated into the body),
  `abs_pressure` hPa and `pressure_alt` m from the ISA at the altitude (`--home LAT,LON,ALT_M`, default PX4's Zurich 47.397742, 8.545594, 488 m), `temperature` degC, no differential pressure (`fields_updated` = 0x1BFF).
  `HIL_GPS`: 3D fix, 10 satellites, HDOP / VDOP 1.0, NED velocity cm/s, course over ground; latitude / longitude from the NED offset on a 6371 km sphere (PX4's own geo model).
  `HIL_STATE_QUATERNION`: FRD -> NED attitude `w, x, y, z`, body rates, position, NED velocity cm/s, acceleration mG; no airspeed (copter).
- Sensors are ideal. `--sensor-noise [--noise-seed N]` adds seeded Gaussian noise (accelerometer 0.02 m/s^2, gyro 0.002 rad/s, magnetometer 0.003 gauss, barometer 0.05 hPa; the truth message stays clean).
- Motors: `controls[i]` of rotor `i` (`--rotors` order) in 0..1, linear in rpm (= PWM 1000..2000 of ArduPilot, same hover trim: output = (PWM - 1000) / 1000, printed at start). Outputs are 0 unless the message's
  `mode` has the armed flag (128): PX4 itself sends zeros disarmed. Output channels other than the rotors are ignored, except the tilt servo channels ("Tilt servos" below).
- MAVLink: `HEARTBEAT` (PX4 -> llull) is counted and ignored; other ids (e.g. `COMMAND_LONG` asking for `HIL_STATE_QUATERNION` at 200 Hz) are skipped by their length; llull sends no heartbeat or command ack (PX4 needs neither
  to run its lock-step; the truth message is sent every step regardless of the request).

Wire verification (status): the field tables, wire sizes and CRC_EXTRA (HEARTBEAT 50, HIL_ACTUATOR_CONTROLS 47, HIL_SENSOR 108, HIL_GPS 124, HIL_STATE_QUATERNION 4) were derived from the official
`common.xml` / `minimal.xml` (github.com/mavlink/mavlink, master, fetched 2026-11-30) with the generator's algorithm (CRC-16/MCRF4XX over `NAME `, then `type name ` per base field sorted by size, array length byte) and are
re-derived in `tests/unit/flight/px4Mavlink.test.ts`. The behaviour (TCP client side, first batch, `fields_updated` bits, armed-gated outputs, 0..1 motor outputs) is read from PX4's `SimulatorMavlink.cpp`.
Not run against a real PX4 (no PX4 binary in CI): the check below is the owner's (VIS-HUMAN).

Owner check against real PX4: 1. `llull sitl px4 --doc drone.llull.json` (add `--rotors` in PX4 motor order: for a quad X motor 1 front-right, 2 rear-left, 3 front-left, 4 rear-right). 2. Build PX4 SITL without a simulator
(`make px4_sitl none_iris` or `simulator_mavlink start -c 4560` in the PX4 shell; PX4 retries until llull listens). 3. In the PX4 shell `commander takeoff` (or QGroundControl), expect `sensors` / `ekf2` to start (the sim clock moves), the
EKF to converge, then a climb and a stable hover; check `listener vehicle_attitude` against the document's start pose and the motor order (a runaway on takeoff is a wrong order or spin direction).

## Tilt servos (FLT-M6d)

A rotor with a tilt servo (`set_rotor_tilt`, spec section 18) turns its thrust axis about the tilt axis by an angle `θ` in `[minDeg, maxDeg]`. In SITL the angle is commanded by the servo output `channel` (1-based; it must be above the motor outputs `1..N`,
else `compileSitlVehicle` refuses it) and moves as `θ += clamp(e (1 - exp(-Δt / τ)), ±rate Δt)` with `e = cmd - θ` per physics substep (`timeConstantS`, `rateDegS`; either may be absent).

- ArduPilot: `cmd = minDeg + clamp((pwm - 1000) / 1000, 0, 1) (maxDeg - minDeg)` from `pwm[channel - 1]` of the servo packet (1000 µs = `minDeg`, 1500 µs = mid, 2000 µs = `maxDeg`); a PWM below 500 µs (an unused channel reads 0) is no signal and holds the last command.
- PX4: control `controls[channel - 1]` of `HIL_ACTUATOR_CONTROLS`, bipolar `-1..1` (default) or unipolar `0..1` (`controlRange`), mapped linearly onto `minDeg..maxDeg` (the same as PWM `1000 + 1000 (c + 1) / 2`); read whether or not the vehicle is armed, a non-finite control is no signal (holds). Because controls are read while disarmed, the first disarmed message (PX4 sends the trim value, 0 = mid-range for a bipolar control, `minDeg` for a unipolar one) sets `θ` at once.
- The first command each servo receives after a start (a no-signal frame is not one) sets `θ` without slewing; until then (and with no `channel`) the servo holds `initialDeg`. A rotor with no `tilt`, or with a `tilt` at `initialDeg` 0 and no command, flies bit-identically to a fixed rotor (pinned in `tests/unit/flight/sitlTilt.test.ts`).
- `sitl_bridge` reports `tilts[] { rotor, channel, minDeg, maxDeg, initialDeg }`. The servo's gyroscopic torque `-(θ̇ k) × H` is included. The hover PWM is computed with every servo at `initialDeg` (FLT-D53; 0 = the untilted vehicle); the tilting nacelle's mass and inertia are not modelled, and servo power (`holdPowerW`, `energyPerDegJ`) is booked by run_flight only, not by the SITL session.

## Owner check against real ArduPilot (VIS-HUMAN style, not run in CI)

1. Build or install ArduPilot SITL (GPL, never bundled; FLT-D2). Start llull first: `llull sitl ardupilot --doc drone.llull.json --port 9002`
   (add `--rotors` in the SERVOn_FUNCTION order of the frame; for a quad X in ArduCopter motor order 1 front-right, 2 rear-left, 3 front-left, 4 rear-right).
2. In another shell: `sim_vehicle.py -v ArduCopter -f quad --model JSON --console --map` (JSON backend default is 127.0.0.1:9002).
3. Check that the console reports IMU / EKF ready, then `mode guided`, `arm throttle`, `takeoff 5`. Expect: a stable climb to 5 m and hover without
   oscillation; `mode stabilize` with no input holds level. Set `MOT_THST_HOVER` near the hover throttle printed by llull to speed convergence.
4. Verify signs: roll / pitch / yaw stick inputs in `mode stabilize` rotate the vehicle the expected way in the MAVProxy map and attitude graph (`graph ATTITUDE.roll`).
   A runaway on arm usually means a wrong motor order or spin direction (`--rotors`, rotor `spin` in the document).
5. The bridge ends when ArduPilot stops sending (`--idle-s`, default 5 s) and prints the frame count.
