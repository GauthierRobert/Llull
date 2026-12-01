/** Software-in-the-loop set-up of a flight vehicle (13 FLT M6): sitl_bridge validates and reports the configuration the host bridge runs. */

import { defineCommand, z } from '@core/commands/schema';
import { failer, report } from '@core/commands/noop';
import { isCalm } from '../flight/wind';
import { DEFAULT_GROUND_FRICTION, DEFAULT_ROLLING_RESISTANCE } from '../flight/sitl/groundContact';
import { compileSitlVehicle, hoverPwm, type SitlVehicleOptions } from '../flight/sitl/sitlVehicle';

/** Default UDP port of ArduPilot's JSON physics backend (the SITL sends to it). */
const ARDUPILOT_JSON_PORT = 9002;
/** Default TCP port of PX4's simulator link (`simulator_mavlink -c 4560`: PX4 connects to it). */
const PX4_PORT = 4560;

/**
 * @affects nothing — read-only; data { autopilot, port, command, body, massKg, rotors[], hoverPwm[], battery[], wind, ground }
 * @invariant deterministic; the vehicle is the one the host bridge (`llull sitl ardupilot` / `llull sitl px4`) flies: same compile (null kernel, as the host bridge: mesh mass properties), same hover trim; opens no socket
 * @failure unknown scenario / body / rotor, no rotors, no maximum rotor speed, singular inertia -> no-op with the reason
 */
export const sitlBridgeCommand = defineCommand({
  name: 'sitl_bridge',
  annotations: { readOnly: true },
  description:
    'Validate and report the software-in-the-loop set-up of the flight vehicle (13 FLT, FR-FLT-11): which body and rotors ArduPilot would drive as servo outputs 1..N, ' +
    'the maximum rotor speed behind PWM 2000, the hover PWM per output, whether the battery / powertrain sag, the scenario wind and the ground are modelled, and the CLI line that runs it. ' +
    'It opens no socket and records nothing (the transport is a host process, never a command side effect): run the printed `llull sitl ardupilot` line, then ' +
    'sim_vehicle.py -v ArduCopter --model JSON (ardupilot_json: UDP) or start PX4 SITL with its simulator link on that TCP port (px4: MAVLink HIL lock-step, motor outputs 0..1 = PWM 1000..2000; hover output = (hoverPwm - 1000) / 1000). ' +
    'data: autopilot, port, command, body, massKg, rotors[] { output, id, maxRpm, hoverPwm }, tilts[] { rotor, channel (servo output or null), minDeg, maxDeg, initialDeg } (set_rotor_tilt servos; hoverPwm is computed with each servo at its initialDeg), battery[] { powertrain, battery, rotorIds }, wind { calm, steadyWorld, gusts, turbulence }, ground { friction, rolling } (defaults of the bridge, flags override). Mass properties come from the mesh (no kernel), exactly as `llull sitl ardupilot` flies.',
  params: z.object({
    autopilot: z
      .enum(['ardupilot_json', 'px4'])
      .describe('Autopilot link: ArduPilot JSON backend (UDP) or PX4 MAVLink HIL lock-step (TCP; PX4 connects to the bridge).'),
    port: z
      .number()
      .int()
      .min(1)
      .max(65535)
      .optional()
      .describe(
        `Port the bridge listens on (UDP for ardupilot_json, TCP for px4). Default ${ARDUPILOT_JSON_PORT} (ardupilot_json) or ${PX4_PORT} (px4).`,
      ),
    scenario: z
      .string()
      .optional()
      .describe(
        'Flight scenario naming the vehicle body, its initial twist and the wind. Default: the only body carrying rotors, in still air.',
      ),
    body: z.string().optional().describe('Vehicle body. Default: the scenario body, else the only body carrying rotors.'),
    rotors: z.array(z.string()).min(1).optional().describe('Rotor ids in servo output order (output 1 first). Default: rotor ids sorted.'),
    maxRpm: z
      .number()
      .positive()
      .max(200000)
      .optional()
      .describe('rev/min at PWM 2000. Default: the flight controller maxRpm, else the rotor rpm.'),
  }),
  run: (doc, params): ReturnType<typeof report> => {
    const options: SitlVehicleOptions = {
      ...(params.scenario === undefined ? {} : { scenarioId: params.scenario }),
      ...(params.body === undefined ? {} : { bodyId: params.body }),
      ...(params.rotors === undefined ? {} : { rotorIds: params.rotors }),
      ...(params.maxRpm === undefined ? {} : { maxRpm: params.maxRpm }),
    };
    const vehicle = compileSitlVehicle(doc, options, null);
    if ('error' in vehicle) return failer(doc, 'sitl_bridge')(vehicle.error);
    const trim = hoverPwm(vehicle);
    const port = params.port ?? (params.autopilot === 'px4' ? PX4_PORT : ARDUPILOT_JSON_PORT);
    const flags = [
      ...(params.scenario === undefined ? [] : [`--scenario ${params.scenario}`]),
      ...(params.body === undefined ? [] : [`--body ${params.body}`]),
      ...(params.rotors === undefined ? [] : [`--rotors ${params.rotors.join(',')}`]),
      ...(params.maxRpm === undefined ? [] : [`--max-rpm ${params.maxRpm}`]),
      `--port ${port}`,
    ];
    const command = `llull sitl ${params.autopilot === 'px4' ? 'px4' : 'ardupilot'} --doc <file> ${flags.join(' ')}`;
    const { turbulence } = vehicle.wind;
    const data = {
      autopilot: params.autopilot,
      port,
      command,
      body: vehicle.bodyId,
      massKg: vehicle.massKg,
      rotors: vehicle.rotors.map((rotor, i) => ({
        output: i + 1,
        id: rotor.rotor.id,
        maxRpm: vehicle.maxRpm[i] ?? 0,
        hoverPwm: trim?.[i] ?? null,
      })),
      tilts: vehicle.rotors.flatMap((rotor) =>
        rotor.rotor.tilt === undefined
          ? []
          : [
              {
                rotor: rotor.rotor.id,
                channel: rotor.rotor.tilt.channel ?? null,
                minDeg: rotor.rotor.tilt.minDeg,
                maxDeg: rotor.rotor.tilt.maxDeg,
                initialDeg: rotor.rotor.tilt.initialDeg,
              },
            ],
      ),
      battery: vehicle.power.map((feed) => ({
        powertrain: feed.runtime.powertrain.id,
        battery: feed.runtime.battery.id,
        rotorIds: feed.servoIndexes.map((i) => vehicle.rotors[i]?.rotor.id ?? ''),
      })),
      wind: {
        calm: isCalm(vehicle.wind),
        steadyWorld: vehicle.wind.steady,
        gusts: vehicle.wind.gusts.length,
        turbulence: turbulence === undefined ? null : { model: turbulence.model ?? 'dryden', seed: turbulence.seed },
      },
      ground: { friction: DEFAULT_GROUND_FRICTION, rolling: DEFAULT_ROLLING_RESISTANCE },
    };
    return report(
      doc,
      `sitl_bridge: ${params.autopilot} on port ${port} — body '${vehicle.bodyId}' (${vehicle.massKg.toPrecision(4)} kg), ${vehicle.rotors.length} servo outputs (${data.rotors.map((r) => `${r.output}=${r.id}`).join(', ')}), ` +
        `hover PWM ${trim === null ? 'n/a (the mixer cannot carry the weight)' : trim.map((p) => Math.round(p)).join(', ')}; ` +
        `${vehicle.power.length === 0 ? 'ideal supply (no powertrain)' : `battery sag from ${data.battery.map((b) => b.battery).join(', ')}`}; ` +
        `${data.tilts.length === 0 ? '' : `tilt servos ${data.tilts.map((t) => `${t.rotor}=${t.channel === null ? 'held' : `output ${t.channel}`}`).join(', ')}; `}` +
        `${data.wind.calm ? 'still air' : 'wind from the scenario'}. Run: ${command}`,
      data,
    );
  },
});
