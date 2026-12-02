/**
 * `ctx.hiddenLines` host transport (gap 12 S3P-M7, crate `llull-hlr`): a `HiddenLinePort` that writes one job folder (job.json + positions.f64, the world triangles of every body),
 * runs `llull-compute hlr <folder>` and reads visible.f64 / hidden.f64 / result.json back. Commands are synchronous, so the caller blocks for the trace. Installed by the CLI and
 * the backend only when the binary exists; without it the drawings plugin traces in TypeScript (same lines after snapping). Environment: LLULL_COMPUTE / LLULL_NATIVE_DIR (binary),
 * LLULL_NATIVE_KEEP=1 (keep job folders).
 */

import type {
  HiddenLineBody,
  HiddenLineBodyLines,
  HiddenLineOutcome,
  HiddenLinePort,
  HiddenLineView,
} from '@core/geometry/drawingTracePort';
import { setHiddenLinePort } from '@core/geometry/drawingTracePort';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { f64Bytes, f64Values, readOutputSync, runComputeSync, withJobFolderSync } from './computeJob';
import { nativeBinaryPath } from './nativeBinary';

/** Wire version of the job and the result (`llull_hlr::ALGORITHM`): an answer of another version is a stale binary and is refused. */
export const HIDDEN_LINE_ALGORITHM = 'llull-hlr/2 weld-i64 grid-occluders snap-1000';

/** Named guard: a trace of a 2.5M-triangle sheet takes seconds; the process is stopped after this. */
const PROCESS_TIMEOUT_MS = 10 * 60_000;
const MAX_EVENT_BYTES = 4 * 1024 * 1024;

type Failure = Extract<HiddenLineOutcome, { ok: false }>;
const failure = (code: string, message: string): Failure => ({ ok: false, code, message });

/** The files of one job folder. */
export function hiddenLineJobFiles(view: HiddenLineView, bodies: readonly HiddenLineBody[]): Record<string, Buffer | string> {
  const total = bodies.reduce((sum, body) => sum + body.positions.length, 0);
  const positions = new Float64Array(total);
  let at = 0;
  for (const body of bodies) {
    positions.set(body.positions, at);
    at += body.positions.length;
  }
  return {
    'job.json': JSON.stringify({
      version: 1,
      algorithm: HIDDEN_LINE_ALGORITHM,
      view: { ...view, viewer: [...view.viewer], rect: [...view.rect] },
      bodies: bodies.map((body) => ({ triangles: body.positions.length / 9, wantHidden: body.wantHidden })),
    }),
    'positions.f64': f64Bytes(positions),
  };
}

/** `result.json` checked field by field; throws on a malformed file. */
export function parseHiddenLineCounts(text: string): Array<{ visible: number; hidden: number; produced: number }> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || !Array.isArray(value['bodies'])) throw new Error('result.json has no bodies');
  if (value['algorithm'] !== HIDDEN_LINE_ALGORITHM)
    throw new Error(`result.json is of algorithm ${String(value['algorithm'])}, expected ${HIDDEN_LINE_ALGORITHM}`);
  return value['bodies'].map((entry: unknown) => {
    if (!isRecord(entry)) throw new Error('result.json body is not an object');
    const count = (key: string): number => {
      const field = entry[key];
      if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) throw new Error(`result.json ${key} is not a count`);
      return field;
    };
    return { visible: count('visible'), hidden: count('hidden'), produced: count('produced') };
  });
}

/** A port running `binary hlr`. */
export function createHiddenLinePort(binary: string, env: NodeJS.ProcessEnv = process.env): HiddenLinePort {
  return {
    trace(view, bodies): HiddenLineOutcome {
      try {
        return withJobFolderSync(
          hiddenLineJobFiles(view, bodies),
          (folder) => {
            const run = runComputeSync(binary, ['hlr', folder], folder, PROCESS_TIMEOUT_MS, env, MAX_EVENT_BYTES);
            if (!run.ok) return failure(run.code ?? 'NATIVE_PROTOCOL', run.message ?? 'llull-compute hlr failed');
            const counts = parseHiddenLineCounts(readOutputSync(folder, run, 'result.json').toString('utf8'));
            const visible = f64Values(readOutputSync(folder, run, 'visible.f64'));
            const hidden = f64Values(readOutputSync(folder, run, 'hidden.f64'));
            if (counts.length !== bodies.length)
              return failure('NATIVE_PROTOCOL', 'llull-compute hlr answered for another number of bodies');
            let [vAt, hAt] = [0, 0];
            const lines: HiddenLineBodyLines[] = counts.map((count) => {
              const one = {
                visible: visible.slice(vAt, vAt + count.visible),
                hidden: hidden.slice(hAt, hAt + count.hidden),
                produced: count.produced,
              };
              vAt += count.visible;
              hAt += count.hidden;
              return one;
            });
            return vAt === visible.length && hAt === hidden.length
              ? { ok: true, bodies: lines }
              : failure('NATIVE_PROTOCOL', 'llull-compute hlr counts do not match its files');
          },
          env,
        );
      } catch (error) {
        return failure('NATIVE_PROTOCOL', errorMessage(error));
      }
    },
  };
}

/** Installs the native hidden-line tracer as the process `ctx.hiddenLines` when `llull-compute` exists; returns whether it did. */
export function installHiddenLinePort(env: NodeJS.ProcessEnv = process.env): boolean {
  const binary = nativeBinaryPath('llull-compute', env);
  setHiddenLinePort(binary === null ? null : createHiddenLinePort(binary, env));
  return binary !== null;
}
