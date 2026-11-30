/** Software-in-the-loop set-up of a flight vehicle (13 FLT M6): sitl_bridge validates and reports the configuration the host bridge runs. */

import { defineCommand, z } from '@core/commands/schema';
import { codedRejection, failer, report } from '@core/commands/noop';
import { isCalm } from '../flight/wind';
import { DEFAULT_GROUND_FRICTION, DEFAULT_ROLLING_RESISTANCE } from '../flight/sitl/groundContact';
import { compileSitlVehicle, hoverPwm, type SitlVehicleOptions } from '../flight/sitl/sitlVehicle';

/** Default UDP port of ArduPilot's JSON physics backend (the SITL sends to it). */
const ARDUPILOT_JSON_PORT = 9002;

/**
 * @affects nothing — read-only; data { autopilot, port, command, body, massKg, rotors[], hoverPwm[], battery[], wind, ground }
 * @invariant deterministic; the vehicle is the one the host bridge (`llull sitl ardupilot`) flies: same compile (null kernel, as the host bridge: mesh mass properties), same hover trim; opens no socket
 * @failure unknown scenario / body / rotor, no rotors, no maximum rotor speed, singular inertia -> no-op with the reason; `px4` -> FLT_SITL_TOOL_MISSING (not built)
 */
export const sitlBridgeCommand = defineCommand({
  name: 'sitl_bridge',
  annotations: { readOnly: true },
  description:
    'Validate and report the software-in-the-loop set-up of the flight vehicle (13 FLT, FR-FLT-11): which body and rotors ArduPilot would drive as servo outputs 1..N, ' +
    'the maximum rotor speed behind PWM 2000, the hover PWM per output, whether the battery / powertrain sag, the scenario wind and the ground are modelled, and the CLI line that runs it. ' +
    'It opens no socket and records nothing (the transport is a host process, never a command side effect): run the printed `llull sitl ardupilot` line, then ' +
    'sim_vehicle.py -v ArduCopter --model JSON. Only `ardupilot_json` is built; `px4` is refused with FLT_SITL_TOOL_MISSING. ' +
    'data: autopilot, port, command, body, massKg, rotors[] { output, id, maxRpm, hoverPwm }, battery[] { powertrain, battery, rotorIds }, wind { calm, steadyWorld, gusts, turbulence }, ground { friction, rolling } (defaults of the bridge, flags override). Mass properties come from the mesh (no kernel), exactly as `llull sitl ardupilot` flies.',
  params: z.object({
    autopilot: z
      .enum(['ardupilot_json', 'px4'])
      .describe('Autopilot link: ArduPilot JSON backend (UDP, built) or PX4 lock-step (not built).'),
    port: z.number().int().min(1).max(65535).optional().describe(`UDP port the bridge listens on. Default ${ARDUPILOT_JSON_PORT}.`),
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
    if (params.autopilot === 'px4')
      return codedRejection(
        doc,
        'sitl_bridge',
        'FLT_SITL_TOOL_MISSING',
        'the PX4 SITL bridge is not built (only ardupilot_json is)',
        'Use autopilot ardupilot_json; PX4 lock-step is the second half of FLT-M6.',
      );
    const options: SitlVehicleOptions = {
      ...(params.scenario === undefined ? {} : { scenarioId: params.scenario }),
      ...(params.body === undefined ? {} : { bodyId: params.body }),
      ...(params.rotors === undefined ? {} : { rotorIds: params.rotors }),
      ...(params.maxRpm === undefined ? {} : { maxRpm: params.maxRpm }),
    };
    const vehicle = compileSitlVehicle(doc, options, null);
    if ('error' in vehicle) return failer(doc, 'sitl_bridge')(vehicle.error);
    const trim = hoverPwm(vehicle);
    const port = params.port ?? ARDUPILOT_JSON_PORT;
    const flags = [
      ...(params.scenario === undefined ? [] : [`--scenario ${params.scenario}`]),
      ...(params.body === undefined ? [] : [`--body ${params.body}`]),
      ...(params.rotors === undefined ? [] : [`--rotors ${params.rotors.join(',')}`]),
      ...(params.maxRpm === undefined ? [] : [`--max-rpm ${params.maxRpm}`]),
      `--port ${port}`,
    ];
    const command = `llull sitl ardupilot --doc <file> ${flags.join(' ')}`;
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
        `${data.wind.calm ? 'still air' : 'wind from the scenario'}. Run: ${command}`,
      data,
    );
  },
});
