/**
 * `llull sitl ardupilot [--doc FILE] [--scenario ID] [--body ID] [--rotors a,b,c,d] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground]
 * [--ground-friction MU] [--rolling C] [--slope-deg D [--downhill-deg D | --downhill-bearing-deg B]] [--wind-ned N,E,D] [--integrator local_rk4|engine [--engine mujoco|reference] [--ground-contact inputs|plane]] [--quaternion] [--frames N] [--idle-s S] [--start-s S]`: run the flight model of a document as the physics side of ArduPilot's JSON SITL
 * backend (13 FLT M6). Blocks until ArduPilot stops sending (or the frame / timeout limits).
 */
import {
  compileSitlVehicle,
  createPx4Session,
  createSitlSession,
  DEFAULT_PX4_STEP_US,
  DEFAULT_GROUND_FRICTION,
  DEFAULT_ROLLING_RESISTANCE,
  hoverPwm,
  isCalm,
  worldAngleOfBearing,
  type HomePosition,
  type Px4SessionOptions,
  type SitlSessionOptions,
  type SitlVehicle,
  type SitlVehicleOptions,
} from '@dynamics/index';
import type { Vec3 } from '@core/model/vectors';
import { getPhysicsEngine, getReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
import { readDocumentFile } from '../persistence/documentFile';
import { installPhysicsEngine } from '../kernel/physicsEngine';
import { startPx4Bridge } from '../flight/px4Bridge';
import { startSitlBridge } from '../flight/sitlBridge';
import { booleanFlag, stringFlag, type ParsedArgv } from './argv';

interface SitlIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export class SitlUsageError extends Error {}

interface Range {
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
}

function numberFlag(args: ParsedArgv, name: string, range: Range = {}): number | undefined {
  const text = stringFlag(args, name);
  if (text === undefined) return undefined;
  const value = text.trim() === '' ? Number.NaN : Number(text);
  const { min = -Infinity, max = Infinity, integer = false } = range;
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value)))
    throw new SitlUsageError(`--${name} needs ${integer ? 'an integer' : 'a number'} in [${min}, ${max}], got '${text}'.`);
  return value;
}

function vectorFlag(args: ParsedArgv, name: string): Vec3 | undefined {
  const text = stringFlag(args, name);
  if (text === undefined) return undefined;
  const parts = text.split(',').map((part) => (part.trim() === '' ? Number.NaN : Number(part)));
  const [x, y, z] = parts;
  if (parts.length !== 3 || x === undefined || y === undefined || z === undefined || !parts.every(Number.isFinite))
    throw new SitlUsageError(`--${name} needs three comma-separated numbers (north,east,down m/s), got '${text}'.`);
  return [x, y, z];
}

/** `--integrator engine`: the vehicle is a free body in a stepped session of the installed physics engine (`--engine mujoco`, default, or `reference`; `--ground-contact plane` uses the engine's own ground plane, MuJoCo only); default integrator `local_rk4`. */
async function integratorOptions(args: ParsedArgv): Promise<SitlSessionOptions> {
  const integrator = stringFlag(args, 'integrator');
  const which = stringFlag(args, 'engine');
  if (which !== undefined && which !== 'mujoco' && which !== 'reference')
    throw new SitlUsageError(`--engine needs mujoco or reference, got '${which}'.`);
  if (integrator !== undefined && integrator !== 'local_rk4' && integrator !== 'engine')
    throw new SitlUsageError(`--integrator needs local_rk4 or engine, got '${integrator}'.`);
  if (which !== undefined && integrator !== 'engine') throw new SitlUsageError('--engine needs --integrator engine.');
  const contact = stringFlag(args, 'ground-contact');
  if (contact !== undefined && contact !== 'inputs' && contact !== 'plane')
    throw new SitlUsageError(`--ground-contact needs inputs or plane, got '${contact}'.`);
  if (contact !== undefined && integrator !== 'engine') throw new SitlUsageError('--ground-contact needs --integrator engine.');
  if (contact === 'plane' && (numberFlag(args, 'rolling', { min: 0 }) ?? 0) !== 0)
    throw new SitlUsageError("--ground-contact plane has no rolling resistance: drop --rolling or use '--ground-contact inputs'.");
  if (contact === 'plane' && booleanFlag(args, 'no-ground'))
    throw new SitlUsageError('--ground-contact plane needs a ground: drop --no-ground.');
  if (integrator !== 'engine') return {};
  await installPhysicsEngine();
  const engine = which === 'reference' ? getReferencePhysicsEngine() : getPhysicsEngine();
  const name = which === 'reference' ? 'reference engine' : 'physics engine (MuJoCo)';
  if (engine?.session === undefined) throw new SitlUsageError(`--integrator engine needs the ${name}, which is not available here.`);
  return { integrator: 'engine', engine, ...(contact === undefined ? {} : { engineGroundContact: contact }) };
}

const USAGE =
  'usage: llull sitl ardupilot|px4 --doc FILE [--scenario ID] [--body ID] [--rotors r1,r2,..] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground] [--ground-friction MU] [--rolling C] [--slope-deg D] [--downhill-deg D | --downhill-bearing-deg B] [--wind-ned N,E,D] [--integrator local_rk4|engine [--engine mujoco|reference] [--ground-contact inputs|plane]] [--quaternion] [--frames N] [--idle-s S] [--start-s S] (px4 only: [--step-us 4000] [--home LAT,LON,ALT_M] [--sensor-noise [--noise-seed N]]; default port 4560, --frames counts lock-steps)';

interface Compiled {
  readonly vehicle: SitlVehicle;
  readonly ground: SitlSessionOptions;
  /** Part of the start line: trim, ground, wind, battery. */
  readonly describe: string;
}

/** The vehicle of the document and the ground it stands on, from the flags both transports share; null (reason printed) when the model is refused. */
function compile(args: ParsedArgv, docPath: string, io: SitlIo): Compiled | null {
  const scenarioId = stringFlag(args, 'scenario');
  const bodyId = stringFlag(args, 'body');
  const rotors = stringFlag(args, 'rotors');
  const maxRpm = numberFlag(args, 'max-rpm', { min: 1 });
  const windNedMps = vectorFlag(args, 'wind-ned');
  const vehicleOptions: SitlVehicleOptions = {
    ...(windNedMps === undefined ? {} : { windNedMps }),
    ...(scenarioId === undefined ? {} : { scenarioId }),
    ...(bodyId === undefined ? {} : { bodyId }),
    ...(rotors === undefined ? {} : { rotorIds: rotors.split(',').filter((id) => id !== '') }),
    ...(maxRpm === undefined ? {} : { maxRpm }),
  };
  const vehicle = compileSitlVehicle(readDocumentFile(docPath), vehicleOptions, null);
  if ('error' in vehicle) {
    io.stderr(`llull: sitl: ${vehicle.error}`);
    return null;
  }
  const groundZ = numberFlag(args, 'ground-z');
  const friction = numberFlag(args, 'ground-friction', { min: 0 });
  const rolling = numberFlag(args, 'rolling', { min: 0 });
  const slopeDeg = numberFlag(args, 'slope-deg', { min: 0, max: 89 });
  const downhillFlag = numberFlag(args, 'downhill-deg');
  const bearingDeg = numberFlag(args, 'downhill-bearing-deg');
  if ((downhillFlag !== undefined || bearingDeg !== undefined) && slopeDeg === undefined)
    throw new SitlUsageError('--downhill-deg and --downhill-bearing-deg need --slope-deg.');
  if (downhillFlag !== undefined && bearingDeg !== undefined)
    throw new SitlUsageError('--downhill-deg and --downhill-bearing-deg are two ways to give one direction: use one.');
  const downhillDeg = bearingDeg === undefined ? downhillFlag : worldAngleOfBearing(vehicle.northAngleDeg, bearingDeg);
  const ground: SitlSessionOptions = {
    ...(friction === undefined ? {} : { groundFriction: friction }),
    ...(rolling === undefined ? {} : { rollingResistance: rolling }),
    ...(slopeDeg === undefined ? {} : { groundSlope: { angleDeg: slopeDeg, downhillDeg: downhillDeg ?? 0 } }),
    ...(booleanFlag(args, 'no-ground') ? { groundAltitudeM: null } : groundZ === undefined ? {} : { groundAltitudeM: groundZ }),
  };
  const trim = hoverPwm(vehicle);
  const describe =
    `hover PWM ${trim === null ? 'n/a' : trim.map((p) => Math.round(p)).join(', ')}; ` +
    `ground mu ${friction ?? DEFAULT_GROUND_FRICTION}, rolling ${rolling ?? DEFAULT_ROLLING_RESISTANCE}, ` +
    `${slopeDeg === undefined ? 'flat' : `slope ${slopeDeg} deg downhill ${downhillDeg ?? 0} deg`}; ` +
    `wind ${windNedMps === undefined ? (isCalm(vehicle.wind) ? 'none' : 'scenario') : `NED ${windNedMps.join(',')} m/s`}; ` +
    `battery ${vehicle.power.length === 0 ? 'ideal' : vehicle.power.map((feed) => feed.runtime.battery.id).join(', ')}`;
  return { vehicle, ground, describe };
}

const rotorList = (vehicle: SitlVehicle, what: string): string =>
  `${vehicle.rotors.length} rotors (${vehicle.rotors.map((r) => r.rotor.id).join(', ')} = ${what} 1..${vehicle.rotors.length})`;

/** Flags of the PX4 link only: lock-step length, home point, seeded sensor noise (typical consumer MEMS values). */
function px4Options(args: ParsedArgv): Px4SessionOptions {
  const stepUs = numberFlag(args, 'step-us', { min: 100, max: 100000, integer: true });
  const home = homeFlag(args);
  const seed = numberFlag(args, 'noise-seed', { min: 0, integer: true });
  const noisy = booleanFlag(args, 'sensor-noise');
  if (seed !== undefined && !noisy) throw new SitlUsageError('--noise-seed needs --sensor-noise.');
  return {
    ...(stepUs === undefined ? {} : { stepUs }),
    ...(home === undefined ? {} : { home }),
    ...(noisy ? { noise: { seed: seed ?? 1, accelMps2: 0.02, gyroRadps: 0.002, magGauss: 0.003, baroHpa: 0.05 } } : {}),
  };
}

function homeFlag(args: ParsedArgv): HomePosition | undefined {
  const text = stringFlag(args, 'home');
  if (text === undefined) return undefined;
  const parts = text.split(',').map((part) => (part.trim() === '' ? Number.NaN : Number(part)));
  const [latDeg, lonDeg, altM] = parts;
  if (parts.length !== 3 || latDeg === undefined || lonDeg === undefined || altM === undefined || !parts.every(Number.isFinite))
    throw new SitlUsageError(`--home needs latitude,longitude,altitude (deg, deg, m MSL), got '${text}'.`);
  if (Math.abs(latDeg) > 89 || Math.abs(lonDeg) > 180)
    throw new SitlUsageError(`--home latitude must be within +-89 and longitude within +-180, got '${text}'.`);
  return { latDeg, lonDeg, altM };
}

const stopLine = (summary: { readonly stoppedBy: string; readonly lastError?: string }): string =>
  `ended by ${summary.stoppedBy}${summary.lastError === undefined ? '' : ` (${summary.lastError})`}`;

/** Exit code: 0 ended, 1 refused (model or socket), 2 bad usage. */
export async function sitlCli(args: ParsedArgv, docPath: string, io: SitlIo): Promise<number> {
  const autopilot = args.positionals[1];
  if (autopilot !== 'ardupilot' && autopilot !== 'px4') {
    io.stderr(`llull: ${USAGE}`);
    return 2;
  }
  const frames = numberFlag(args, 'frames', { min: 1, integer: true });
  const idleS = numberFlag(args, 'idle-s', { min: 0 });
  const startS = numberFlag(args, 'start-s', { min: 0 });
  const port = numberFlag(args, 'port', { min: 0, max: 65535, integer: true }) ?? (autopilot === 'px4' ? 4560 : 9002);
  const px4 = autopilot === 'px4' ? px4Options(args) : null;
  const compiled = compile(args, docPath, io);
  if (compiled === null) return 1;
  const { vehicle } = compiled;
  const ground: SitlSessionOptions = { ...compiled.ground, ...(await integratorOptions(args)) };
  const limits = { port, idleTimeoutMs: (idleS ?? 5) * 1000, startTimeoutMs: (startS ?? 120) * 1000 };
  const fail = (error: unknown): null => {
    io.stderr(`llull: sitl: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  };
  if (px4 !== null) {
    const session = createPx4Session(vehicle, { ...px4, vehicle: ground });
    const bridge = await startPx4Bridge(session, {
      ...limits,
      freeRunIntervalMs: (px4.stepUs ?? DEFAULT_PX4_STEP_US) / 1000,
      ...(frames === undefined ? {} : { maxSteps: frames }),
    }).catch(fail);
    if (bridge === null) return 1;
    io.stdout(
      `llull sitl px4: body '${vehicle.bodyId}', ${rotorList(vehicle, 'motor outputs')}, listening on 127.0.0.1:${bridge.port} for PX4 (simulator_mavlink -c ${bridge.port}); ` +
        `step ${px4.stepUs ?? DEFAULT_PX4_STEP_US} us, sensor noise ${px4.noise === undefined ? 'off' : `seed ${px4.noise.seed}`}; ${compiled.describe} (motor output = (PWM - 1000) / 1000)`,
    );
    const summary = await bridge.done.finally(() => session.dispose());
    io.stdout(`llull sitl px4: ${summary.steps} lock-steps, ${summary.connections} connections, ${stopLine(summary)}`);
    return 0;
  }
  const session = createSitlSession(vehicle, { ...ground, attitude: booleanFlag(args, 'quaternion') ? 'quaternion' : 'euler' });
  const bridge = await startSitlBridge(session, { ...limits, ...(frames === undefined ? {} : { maxFrames: frames }) }).catch(fail);
  if (bridge === null) return 1;
  io.stdout(
    `llull sitl: body '${vehicle.bodyId}', ${rotorList(vehicle, 'servo outputs')}, listening on 127.0.0.1:${bridge.port}; ${compiled.describe}`,
  );
  const summary = await bridge.done.finally(() => session.dispose());
  io.stdout(`llull sitl: ${summary.frames} frames, ${summary.refused} refused packets, ${stopLine(summary)}`);
  return 0;
}
