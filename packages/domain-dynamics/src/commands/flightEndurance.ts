/** Steady-load endurance of a powertrain (13 FLT M3): estimate_endurance. */

import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { failer, report } from '@core/commands/noop';
import { constantLoadEndurance } from '../flight/endurance';
import { flightOf } from '../flight/model';
import { compilePower, powertrainDefaulted, withAuxiliary, type MotorLoad } from '../flight/powerBlock';
import { motorPoint } from '../flight/powerChain';
import { alongRatio, compileRotor, initialTiltDeg, rotorOutput, staticCoefficients, type RotorRuntime } from '../flight/rotorLaw';
import { meanAxis } from '../flight/flightBlock';
import { servoPowerW } from '../flight/rotorTilt';
import { pow } from '@lib/pow';
import { continuousCurrentAtLimit, steadyWindingC } from '../sim/actuators/thermal';

const format = (value: number): string => (Number.isFinite(value) ? value.toPrecision(4) : String(value));

const AT_REST = { position: [0, 0, 0], orientation: [1, 0, 0, 0], linearVelocity: [0, 0, 0], angularVelocity: [0, 0, 0] } as const;

/** Smallest share (cos 89°) of its thrust a tilted rotor may put along the vehicle axis under `totalThrustN`: 1 / share is the thrust multiplier. */
const MIN_ALONG_RATIO = Math.cos((89 * Math.PI) / 180);

/** Servo angle of each rotor (given, else initialDeg), or why a given one is not valid (%P stands for the powertrain id). */
function tiltAngles(
  flight: ReturnType<typeof flightOf>,
  powertrainRotorIds: readonly string[],
  rotors: readonly RotorRuntime[],
  given: Readonly<Record<string, number>>,
): number[] | string {
  for (const [id, angle] of Object.entries(given)) {
    const tilt = powertrainRotorIds.includes(id) && Object.hasOwn(flight.rotors, id) ? flight.rotors[id]?.tilt : undefined;
    if (tilt === undefined) return `tiltDeg names '${id}', which is not a rotor with a tilt servo in powertrain '%P'`;
    if (!(angle >= tilt.minDeg && angle <= tilt.maxDeg))
      return `tilt ${angle}° of '${id}' is outside its servo limits [${tilt.minDeg}, ${tilt.maxDeg}]°`;
  }
  return rotors.map((rotor) => (Object.hasOwn(given, rotor.rotor.id) ? (given[rotor.rotor.id] ?? 0) : initialTiltDeg(rotor)));
}

/**
 * @affects nothing — read-only; data { rotors[], bus, hover, endurance, capacityOverCurrentS, motorThermal? }
 * @invariant deterministic; the same pack and motor laws as run_flight (flight/powerChain); rotors at J = 0 (static / hover), speeds fixed over the discharge
 * @failure unknown powertrain, both `rpm` and `totalThrustN`, a rotor without static thrust under `totalThrustN`, a `tiltDeg` naming a rotor without a servo in the powertrain or outside its servo limits, a tilted rotor with less than cos 89° of its thrust along the vehicle axis under `totalThrustN` -> no-op with the reason
 */
export const estimateEnduranceCommand = defineCommand({
  name: 'estimate_endurance',
  annotations: { readOnly: true },
  description:
    'Endurance of a powertrain (add_flight_powertrain) holding its rotors at fixed speed in hover (advance ratio 0), without flying (13 FLT, FR-FLT-06): ' +
    'per rotor the rotor law gives thrust, shaft torque and power, the DC motor law the current and terminal voltage, then the pack is discharged along ' +
    'its OCV(SoC) curve with its internal resistance (voltage sag, current rising as the pack sags) until the low-voltage cut-off, an empty pack, a pack that ' +
    'cannot deliver the power, or a motor voltage above the pack voltage. Speeds: `rpm` for every rotor, or `totalThrustN` (e.g. the vehicle weight m·g in N) ' +
    "shared equally over the powertrain's rotors with their static thrust coefficient, else each rotor's own rpm. data: rotors[] { id, rpm, thrustN, " +
    'shaftPowerW, torqueNm, motorCurrentA, motorVoltageV }; bus { electricalPowerW, currentA, terminalV, throttle (motor V / pack V) }; hover { shaftPowerW, ' +
    'idealPowerW = Σ T^1.5/sqrt(2ρA) (momentum theory), figureOfMerit }; endurance { timeS, timeMin, limitedBy, usedMah, energyWh, finalSoc }; ' +
    'capacityOverCurrentS = initial charge / initial current (the constant-current endurance: the upper bound that ignores sag and the SoC floor; with a Peukert exponent the drain current I·(I/I_rated)^(k-1)). ' +
    'With a motor thermal datasheet, motorThermal { ambientC, maxWindingC, continuousCurrentA, motors[] { id, steadyWindingC (null = thermal runaway) } } ' +
    'gives the steady winding temperature at the hover current (FLT_MOTOR_OVERTEMP in the summary when above the limit). ' +
    'Tilt servos (set_rotor_tilt): `tiltDeg` per rotor sets the servo angle (default initialDeg) and, with totalThrustN, each tilted rotor puts out share / cos θ, so the thrust along the vehicle axis is still the total; a servo with holdPowerW adds that power to the bus (bus.servoHoldPowerW; hover, so no travel term). ' +
    'Read-only; flight_report / run_flight give the same chain in a real flight.',
  params: z.object({
    powertrain: z.string().describe('Id of the powertrain (add_flight_powertrain).'),
    rpm: z.number().min(0).max(200000).optional().describe('Hold every rotor of the powertrain at this speed, rev/min.'),
    totalThrustN: z
      .number()
      .positive()
      .optional()
      .describe(
        "Total thrust of the powertrain's rotors, N, shared equally (hover at weight: m·g); each rotor's speed follows from its static Ct.",
      ),
    tiltDeg: z
      .record(z.string(), z.number())
      .optional()
      .describe(
        "Tilt servo angle per rotor id (set_rotor_tilt servos of this powertrain, each inside its limits), deg; unnamed servo rotors sit at initialDeg. With `totalThrustN` the total is the thrust ALONG the powertrain's mean rotor axis at θ = 0 (the weight in a hover), shared equally, so a rotor tilted by θ puts out T = share · (a(0)·t) / (a(θ)·t) (T cos θ carries its share). Without `totalThrustN` the rotor speeds are as given and the tilt only changes the reported direction.",
      ),
    initialSoc: z.number().min(0).max(1).optional().describe("State of charge to start from. Default: the battery's initialSoc."),
  }),
  run: (doc, params): CommandResult => {
    const fail = failer(doc, 'estimate_endurance');
    const flight = flightOf(doc);
    const powertrain = Object.hasOwn(flight.powertrains ?? {}, params.powertrain) ? flight.powertrains?.[params.powertrain] : undefined;
    if (powertrain === undefined) return fail(`powertrain '${params.powertrain}' not found (add_flight_powertrain first)`);
    const battery = flight.batteries?.[powertrain.batteryId];
    if (battery === undefined) return fail(`powertrain '${powertrain.id}' names a missing battery '${powertrain.batteryId}'`);
    if (params.rpm !== undefined && params.totalThrustN !== undefined) return fail('give `rpm` or `totalThrustN`, not both');
    const rotors = powertrain.rotorIds.flatMap((id) => {
      const rotor = flight.rotors[id];
      return rotor === undefined ? [] : [compileRotor(rotor, [0, 0, 0], 1)];
    });
    if (rotors.length !== powertrain.rotorIds.length) return fail(`powertrain '${powertrain.id}' names a missing rotor`);
    const angles = tiltAngles(flight, powertrain.rotorIds, rotors, params.tiltDeg ?? {});
    if (typeof angles === 'string') return fail(angles.replace('%P', powertrain.id));
    const along = meanAxis(rotors);
    const servoHoldW = rotors.reduce((sum, rotor) => (rotor.rotor.tilt === undefined ? sum : sum + servoPowerW(rotor.rotor.tilt, 0)), 0);
    const baseFeed = compilePower(powertrain, battery, powertrain.rotorIds);
    const feed = servoHoldW > 0 ? { ...baseFeed, powertrain: withAuxiliary(baseFeed.powertrain, servoHoldW) } : baseFeed;
    const speeds: number[] = [];
    for (const [index, rotor] of rotors.entries()) {
      if (params.totalThrustN === undefined) {
        speeds.push(params.rpm ?? rotor.rotor.rpm);
        continue;
      }
      const { ct } = staticCoefficients(rotor);
      if (!(ct > 0)) return fail(`rotor '${rotor.rotor.id}' has no static thrust (Ct = 0 at J = 0): give \`rpm\``);
      const ratio = alongRatio(rotor, angles[index] ?? 0, along);
      if (!(ratio >= MIN_ALONG_RATIO))
        return fail(
          `rotor '${rotor.rotor.id}' tilted ${angles[index]}° puts less than cos 89° of its untilted thrust along the vehicle axis: totalThrustN cannot be shared`,
        );
      const n = Math.sqrt(params.totalThrustN / rotors.length / ratio / (ct * rotor.rotor.airDensity * pow(rotor.rotor.diameter, 4)));
      speeds.push(n * 60);
    }
    const rows = rotors.map((rotor, i) => {
      const rpm = speeds[i] ?? 0;
      const output = rotorOutput(rotor, AT_REST, rpm);
      return {
        rotor,
        rpm,
        output,
        tiltDeg: rotor.rotor.tilt === undefined ? undefined : angles[i],
        motor: motorPoint(feed.motor, output.torque, (rpm * 2 * Math.PI) / 60),
      };
    });
    const loads: MotorLoad[] = rows.map((row) => ({ torqueNm: row.output.torque, rpm: row.rpm }));
    const result = constantLoadEndurance(feed, loads, params.initialSoc ?? battery.initialSoc);
    const shaft = rows.reduce((sum, row) => sum + row.output.power, 0);
    const ideal = rows.reduce(
      (sum, { rotor, output }) =>
        sum + pow(output.thrust, 1.5) / Math.sqrt(2 * rotor.rotor.airDensity * Math.PI * (rotor.rotor.diameter / 2) ** 2),
      0,
    );
    const network = feed.thermal;
    const thermal =
      network === null
        ? null
        : {
            ambientC: feed.ambientC,
            maxWindingC: network.maxWindingC,
            continuousCurrentA: continuousCurrentAtLimit(network, feed.ambientC),
            motors: rows.map(({ rotor, motor }) => ({
              id: rotor.rotor.id,
              steadyWindingC: steadyWindingC(network, motor.currentA, feed.ambientC),
            })),
          };
    const overheated =
      thermal === null ? [] : thermal.motors.filter((motor) => motor.steadyWindingC === null || motor.steadyWindingC > thermal.maxWindingC);
    const data = {
      powertrain: powertrain.id,
      battery: battery.id,
      rotors: rows.map(({ rotor, rpm, output, motor, tiltDeg }) => ({
        id: rotor.rotor.id,
        ...(tiltDeg === undefined ? {} : { tiltDeg }),
        rpm,
        thrustN: output.thrust,
        shaftPowerW: output.power,
        torqueNm: output.torque,
        motorCurrentA: motor.currentA,
        motorVoltageV: motor.voltageV,
      })),
      bus: {
        electricalPowerW: result.initial.busPowerW,
        ...(servoHoldW > 0 ? { servoHoldPowerW: servoHoldW } : {}),
        currentA: result.initial.currentA,
        terminalV: result.initial.terminalV,
        throttle: result.initial.throttle,
      },
      hover: { shaftPowerW: shaft, idealPowerW: ideal, figureOfMerit: shaft > 0 ? ideal / shaft : null },
      endurance: {
        timeS: result.timeS,
        timeMin: result.timeS === null ? null : result.timeS / 60,
        limitedBy: result.limitedBy,
        usedMah: result.usedMah,
        energyWh: result.energyWh,
        finalSoc: result.finalSoc,
      },
      capacityOverCurrentS: result.capacityOverCurrentS,
      ...(thermal === null ? {} : { motorThermal: thermal }),
      unverified: [...battery.defaulted, ...powertrainDefaulted(powertrain)].length > 0,
      ...(result.escMapUnsolvedSteps === undefined ? {} : { escMapUnsolvedSteps: result.escMapUnsolvedSteps }),
      defaulted: [
        ...battery.defaulted.map((name) => `battery.${battery.id}.${name}`),
        ...powertrainDefaulted(powertrain).map((name) => `powertrain.${powertrain.id}.${name}`),
      ],
    };
    const warning =
      (result.limitedBy === 'motor_voltage' || result.limitedBy === 'pack_power'
        ? `; the pack cannot hold this load (${result.limitedBy})`
        : '') +
      (result.escMapUnsolvedSteps === undefined
        ? ''
        : `; FLT_ESC_MAP_NO_FIXED_POINT: the ESC map's fixed point was not met on ${result.escMapUnsolvedSteps} step(s)`) +
      (thermal === null || overheated.length === 0
        ? ''
        : `; FLT_MOTOR_OVERTEMP: the steady winding of ${overheated.map((motor) => `'${motor.id}'`).join(', ')} exceeds ${format(thermal.maxWindingC)} C at this current (continuous limit ${format(thermal.continuousCurrentA)} A)`);
    return report(
      doc,
      `estimate_endurance: '${powertrain.id}' on '${battery.id}' — ${rows.length} rotor(s), shaft ${format(shaft)} W (ideal ${format(ideal)} W), electrical ${format(result.initial.busPowerW)} W, ` +
        `${format(result.initial.currentA)} A at ${format(result.initial.terminalV)} V (throttle ${format(result.initial.throttle)}); endurance ${result.timeS === null ? 'unbounded (no load)' : `${format(result.timeS)} s (${format(result.timeS / 60)} min)`} ` +
        `limited by ${result.limitedBy}, ${format(result.usedMah)} mAh / ${format(result.energyWh)} Wh used, capacity / current ${result.capacityOverCurrentS === null ? 'n/a' : `${format(result.capacityOverCurrentS)} s`}${warning}` +
        `${data.unverified ? `; unverified (${data.defaulted.join(', ')})` : ''}.`,
      data,
    );
  },
});
