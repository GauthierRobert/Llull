/**
 * `llull sitl ardupilot [--doc FILE] [--scenario ID] [--body ID] [--rotors a,b,c,d] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground]
 * [--quaternion] [--frames N] [--idle-s S] [--start-s S]`: run the flight model of a document as the physics side of ArduPilot's JSON SITL
 * backend (13 FLT M6). Blocks until ArduPilot stops sending (or the frame / timeout limits).
 */
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlVehicleOptions } from '@dynamics/index';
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

const USAGE =
  'usage: llull sitl ardupilot --doc FILE [--scenario ID] [--body ID] [--rotors r1,r2,..] [--max-rpm N] [--port 9002] [--ground-z M | --no-ground] [--quaternion] [--frames N] [--idle-s S] [--start-s S]';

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
  const vehicleOptions: SitlVehicleOptions = {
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
  const session = createSitlSession(vehicle, {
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
      `listening on 127.0.0.1:${bridge.port}; hover PWM ${trim === null ? 'n/a' : trim.map((p) => Math.round(p)).join(', ')}`,
  );
  const summary = await bridge.done;
  io.stdout(
    `llull sitl: ${summary.frames} frames, ${summary.refused} refused packets, ended by ${summary.stoppedBy}${summary.lastError === undefined ? '' : ` (${summary.lastError})`}`,
  );
  return 0;
}
