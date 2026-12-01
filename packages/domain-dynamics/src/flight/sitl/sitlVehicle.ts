/**
 * The vehicle a SITL session flies: one free rigid body of the document with its rotors compiled (`prepareVehicle`), the motor mapping from
 * servo PWM to rotor speed, the tilt servo channels, and the hover trim PWM. Document -> compiled data, no stepping (that is `sitlSession`).
 */

import type { GeometryKernel } from '@core/geometry/kernel';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { pseudoInverse, effectiveness } from '../mixer';
import { meanAxis } from '../flightBlock';
import { mixerRotors, prepareVehicle, thrustPerRpmSquared } from '../flightRun';
import { flightOf, type BodyDrag } from '../model';
import type { FlightScenario, FlightWind } from '../controlModel';
import type { Inertia3 } from '../controller';
import { initialTiltDeg, type RotorRuntime } from '../rotorLaw';
import { tiltedAxis } from '../rotorTilt';
import { inverseInertia } from './rigidBody';
import { nedFrame } from './sitlFrames';
import { compileFeeds, type SitlPowerFeed } from './sitlPower';

export interface SitlVehicleOptions {
  /** Flight scenario naming the body and its initial twist; absent = the body below, at rest. */
  readonly scenarioId?: string;
  /** Vehicle body; absent = the scenario's, else the only body carrying rotors. */
  readonly bodyId?: string;
  /** Rotor ids in servo output order (output 1 first); absent = rotor ids sorted. */
  readonly rotorIds?: readonly string[];
  /** rev/min at PWM 2000; absent = the controller's maxRpm, else the rotor's own rpm. */
  readonly maxRpm?: number;
  /** Steady air velocity (the way the wind blows), m/s NED; replaces the scenario's steady wind (its gusts and turbulence stay). */
  readonly windNedMps?: Vec3;
}

export interface SitlVehicle {
  readonly bodyId: string;
  readonly massKg: number;
  readonly inertia: Inertia3;
  readonly inverseInertia: Inertia3;
  readonly gravity: Vec3;
  /** Centre of mass at the modelled pose, world m. */
  readonly start: Vec3;
  readonly initialVelocity: Vec3;
  readonly initialAngularVelocity: Vec3;
  /** In servo output order. */
  readonly rotors: readonly RotorRuntime[];
  /** rev/min at PWM 2000, per rotor. */
  readonly maxRpm: readonly number[];
  readonly drags: readonly BodyDrag[];
  /** Degrees counter-clockwise from +Y to true north (the document's site context, 0 without one). */
  readonly northAngleDeg: number;
  /** Wind of the scenario (steady + gusts + seeded turbulence), world axes; calm without a scenario. */
  readonly wind: FlightWind;
  /** The powertrains of the document feeding these rotors (battery sag); empty = ideal supply. */
  readonly power: readonly SitlPowerFeed[];
}

const REST: FlightScenario['wind'] = { steady: [0, 0, 0], gusts: [] };

/** rev/min of a rotor at servo output `pwm` (µs): linear in throttle (pwm - 1000) / 1000; below 1000 the motor is stopped. */
export const rpmOfPwm = (pwm: number, maxRpm: number): number => maxRpm * Math.min(1, Math.max(0, (pwm - 1000) / 1000));

function scenarioOf(doc: CadDocument, options: SitlVehicleOptions): FlightScenario | string {
  const flight = flightOf(doc);
  if (options.scenarioId !== undefined) {
    const scenarios = flight.scenarios ?? {};
    return Object.hasOwn(scenarios, options.scenarioId)
      ? (scenarios[options.scenarioId] as FlightScenario)
      : `no flight scenario '${options.scenarioId}'`;
  }
  const carriers = [...new Set(Object.values(flight.rotors).map((rotor) => rotor.bodyId))];
  const bodyId = options.bodyId ?? (carriers.length === 1 ? carriers[0] : undefined);
  if (bodyId === undefined)
    return carriers.length === 0 ? 'the document has no rotors' : `rotors on several bodies (${carriers.join(', ')}): pass the body`;
  return {
    id: 'sitl',
    bodyId,
    controllerId: null,
    durationS: 1,
    setpoints: [],
    initialVelocity: [0, 0, 0],
    initialAngularVelocity: [0, 0, 0],
    wind: REST,
    settleBandM: 0.1,
    defaulted: [],
  };
}

/** The vehicle of `doc` for a SITL session, or why it cannot fly. */
export function compileSitlVehicle(
  doc: CadDocument,
  options: SitlVehicleOptions,
  kernel: GeometryKernel | null,
): SitlVehicle | { readonly error: string } {
  const scenario = scenarioOf(doc, options);
  if (typeof scenario === 'string') return { error: scenario };
  const bodyId = options.bodyId ?? scenario.bodyId;
  const prepared = prepareVehicle(doc, { ...scenario, bodyId, controllerId: null }, null, kernel, 0.001);
  if ('code' in prepared) return { error: `${prepared.code}: ${prepared.message}` };
  const onBody = prepared.rotors.filter((rotor) => rotor.rotor.bodyId === bodyId);
  const wanted = options.rotorIds ?? onBody.map((rotor) => rotor.rotor.id).sort();
  const rotors = wanted.flatMap((id) => onBody.filter((rotor) => rotor.rotor.id === id));
  if (rotors.length === 0 || rotors.length !== wanted.length)
    return { error: `rotors ${wanted.join(', ')} are not all on body '${bodyId}'` };
  const clash = rotors.find((rotor) => rotor.rotor.tilt?.channel !== undefined && rotor.rotor.tilt.channel <= rotors.length);
  if (clash !== undefined)
    return {
      error: `the tilt channel of rotor '${clash.rotor.id}' is one of the ${rotors.length} motor outputs (1..${rotors.length}): set_rotor_tilt a channel above ${rotors.length}`,
    };
  const inverse = inverseInertia(prepared.inertia);
  if (inverse === null) return { error: `body '${bodyId}' has a singular inertia tensor` };
  const controllers = Object.values(flightOf(doc).controllers ?? {});
  const maxRpm = rotors.map((rotor) => {
    const own = controllers.find((controller) => controller.rotorIds.includes(rotor.rotor.id));
    return options.maxRpm ?? own?.maxRpm ?? rotor.rotor.rpm;
  });
  if (maxRpm.some((rpm) => !(rpm > 0)))
    return { error: 'no maximum rotor speed: pass maxRpm (the rotors have rpm 0 and no controller names them)' };
  const flight = flightOf(doc);
  const feeds = compileFeeds(
    Object.values(flight.powertrains ?? {}),
    flight.batteries ?? {},
    rotors.map((rotor) => rotor.rotor.id),
  );
  if ('error' in feeds) return feeds;
  const vehicle: SitlVehicle = {
    bodyId,
    massKg: prepared.massKg,
    inertia: prepared.inertia,
    inverseInertia: inverse,
    gravity: prepared.gravity,
    start: prepared.start,
    initialVelocity: scenario.initialVelocity,
    initialAngularVelocity: scenario.initialAngularVelocity,
    rotors,
    maxRpm,
    northAngleDeg: doc.siteContext?.northAngleDeg ?? 0,
    wind: scenario.wind,
    power: feeds,
    drags: (prepared.compiled?.drags ?? []).filter((drag) => drag.bodyId === bodyId),
  };
  return options.windNedMps === undefined
    ? vehicle
    : { ...vehicle, wind: { ...vehicle.wind, steady: nedFrame(vehicle.northAngleDeg).nedToWorld(options.windNedMps) } };
}

/** PWM per servo output (µs) at which the vehicle hovers: the rotor thrusts that carry the weight with no torque, through the rotor law at J = 0, with each tilt servo at its initialDeg. */
export function hoverPwm(vehicle: SitlVehicle): number[] | null {
  const thrustAxis = meanAxis(vehicle.rotors);
  const atInitialTilt = mixerRotors(vehicle.rotors).map((rotor, i) => {
    const runtime = vehicle.rotors[i];
    const about = runtime?.tiltAxis ?? null;
    return runtime === undefined || about === null || initialTiltDeg(runtime) === 0
      ? rotor
      : { ...rotor, axis: tiltedAxis(rotor.axis, about, initialTiltDeg(runtime)) };
  });
  const mixer = pseudoInverse(effectiveness(atInitialTilt, thrustAxis));
  if (mixer === null) return null;
  const weight = vehicle.massKg * Math.hypot(vehicle.gravity[0], vehicle.gravity[1], vehicle.gravity[2]);
  return vehicle.rotors.map((rotor, i) => {
    const thrust = (mixer[i]?.[0] ?? 0) * weight;
    const rpm = Math.sqrt(Math.max(0, thrust) / thrustPerRpmSquared(rotor));
    return 1000 + (1000 * rpm) / (vehicle.maxRpm[i] ?? 1);
  });
}
