/**
 * `llull sitl ardupilot [--doc FILE] [--scenario ID] [--body ID] [--rotors a,b,c,d] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground]
 * [--ground-friction MU] [--rolling C] [--slope-deg D [--downhill-deg D]] [--wind-ned N,E,D] [--quaternion] [--frames N] [--idle-s S] [--start-s S]`: run the flight model of a document as the physics side of ArduPilot's JSON SITL
 * backend (13 FLT M6). Blocks until ArduPilot stops sending (or the frame / timeout limits).
 */
import {
  compileSitlVehicle,
  createSitlSession,
  DEFAULT_GROUND_FRICTION,
  DEFAULT_ROLLING_RESISTANCE,
  hoverPwm,
  isCalm,
  type SitlVehicleOptions,
} from '@dynamics/index';
import type { Vec3 } from '@core/model/vectors';
import { readDocumentFile } from '../documentFile';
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

const USAGE =
  'usage: llull sitl ardupilot --doc FILE [--scenario ID] [--body ID] [--rotors r1,r2,..] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground] [--ground-friction MU] [--rolling C] [--slope-deg D] [--downhill-deg D] [--wind-ned N,E,D] [--quaternion] [--frames N] [--idle-s S] [--start-s S]';

/** Exit code: 0 ended, 1 refused (model or socket), 2 bad usage. */
export async function sitlCli(args: ParsedArgv, docPath: string, io: SitlIo): Promise<number> {
  if (args.positionals[1] !== 'ardupilot') {
    io.stderr(`llull: ${USAGE}`);
    return 2;
  }
  const port = numberFlag(args, 'port', { min: 0, max: 65535, integer: true }) ?? 9002;
  const frames = numberFlag(args, 'frames', { min: 1, integer: true });
  const idleS = numberFlag(args, 'idle-s', { min: 0 });
  const startS = numberFlag(args, 'start-s', { min: 0 });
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
    return 1;
  }
  const groundZ = numberFlag(args, 'ground-z');
  const friction = numberFlag(args, 'ground-friction', { min: 0 });
  const rolling = numberFlag(args, 'rolling', { min: 0 });
  const slopeDeg = numberFlag(args, 'slope-deg', { min: 0, max: 89 });
  const downhillDeg = numberFlag(args, 'downhill-deg');
  if (downhillDeg !== undefined && slopeDeg === undefined) throw new SitlUsageError('--downhill-deg needs --slope-deg.');
  const session = createSitlSession(vehicle, {
    ...(friction === undefined ? {} : { groundFriction: friction }),
    ...(rolling === undefined ? {} : { rollingResistance: rolling }),
    ...(slopeDeg === undefined ? {} : { groundSlope: { angleDeg: slopeDeg, downhillDeg: downhillDeg ?? 0 } }),
    attitude: booleanFlag(args, 'quaternion') ? 'quaternion' : 'euler',
    ...(booleanFlag(args, 'no-ground') ? { groundAltitudeM: null } : groundZ === undefined ? {} : { groundAltitudeM: groundZ }),
  });
  const bridge = await startSitlBridge(session, {
    port,
    idleTimeoutMs: (idleS ?? 5) * 1000,
    startTimeoutMs: (startS ?? 120) * 1000,
    ...(frames === undefined ? {} : { maxFrames: frames }),
  }).catch((error: unknown) => {
    io.stderr(`llull: sitl: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  if (bridge === null) return 1;
  const trim = hoverPwm(vehicle);
  io.stdout(
    `llull sitl: body '${vehicle.bodyId}', ${vehicle.rotors.length} rotors (${vehicle.rotors.map((r) => r.rotor.id).join(', ')} = servo outputs 1..${vehicle.rotors.length}), ` +
      `listening on 127.0.0.1:${bridge.port}; hover PWM ${trim === null ? 'n/a' : trim.map((p) => Math.round(p)).join(', ')}; ` +
      `ground mu ${friction ?? DEFAULT_GROUND_FRICTION}, rolling ${rolling ?? DEFAULT_ROLLING_RESISTANCE}, ` +
      `${slopeDeg === undefined ? 'flat' : `slope ${slopeDeg} deg downhill ${downhillDeg ?? 0} deg`}; ` +
      `wind ${windNedMps === undefined ? (isCalm(vehicle.wind) ? 'none' : 'scenario') : `NED ${windNedMps.join(',')} m/s`}; ` +
      `battery ${vehicle.power.length === 0 ? 'ideal' : vehicle.power.map((feed) => feed.runtime.battery.id).join(', ')}`,
  );
  const summary = await bridge.done;
  io.stdout(
    `llull sitl: ${summary.frames} frames, ${summary.refused} refused packets, ended by ${summary.stoppedBy}${summary.lastError === undefined ? '' : ` (${summary.lastError})`}`,
  );
  return 0;
}
