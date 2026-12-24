/**
 * `CadExchangePort` over one short-lived Python process per request (server/python/llull_bridge.py, CadQuery /
 * build123d): import_code only (STEP is native, LC2). No shared state, a hard timeout, script stdout kept out of the JSON response.
 * Also the env wiring of every exchange port (`exchangeOptionsFromEnv`). Environment:
 *   LLULL_PYTHON              python with CadQuery (default "python3"; "off" disables the bridge)
 *   LLULL_PYTHON_BUILD123D    python with build123d (default: LLULL_PYTHON)
 *   LLULL_PYTHON_TIMEOUT_MS   per-request timeout (default 120000)
 *   LLULL_PYTHON_QUEUE_MAX    requests allowed to wait for a free slot (default 16); more -> "busy" error (REST 503)
 *   LLULL_EXCHANGE_DIR        directory that tool `path` arguments resolve inside, export_step saves into (optional; no Python needed)
 *   LLULL_ALLOW_CODE_EXECUTION=1   enables import_code (arbitrary Python execution)
 */

import { endsWithRequest } from '../process/requestSignal';
import path from 'node:path';
import type {
  CadExchangePort,
  DwgConverterPort,
  ExchangeFilesPort,
  FeaToolsPort,
  MaterialLibraryStorePort,
  ProgramRun,
} from '@protocol/index';
import { exchangeDirOf, positiveInteger } from '../shared/env';
import { runProcess } from '../process/processRunner';
import { createExchangeFilesPort } from './exchangeFiles';
import { SERVER_ROOT } from '../serverPaths';

const MAX_OUTPUT_BYTES = 128 * 1024 * 1024; // JSON.parse'd in memory (a non-llull script's tessellated bodies)
const MAX_STDERR_BYTES = 64 * 1024; // tail kept for error messages
const MAX_CONCURRENT_RUNS = 2; // CadQuery processes are heavy; the rest queue
const DEFAULT_QUEUE_MAX = 16;

/** Environment the Python child may see — never the server's secrets. Case-insensitive: Windows names them `Path`, `SystemRoot`, `ComSpec`. */
const ENV_ALLOWLIST =
  /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|SYSTEMROOT|COMSPEC|PYTHON\w*|VIRTUAL_ENV|CONDA_\w+|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH|CASROOT)$/i;

export function bridgeEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => ENV_ALLOWLIST.test(key)));
}

/** STEP / code exchange wiring injected into the exchange tools; `dwg` = DWG -> DXF converter. */
export interface ExchangeOptions {
  readonly port: CadExchangePort | null; // Python (import_code)
  readonly files?: ExchangeFilesPort | null; // LLULL_EXCHANGE_DIR
  readonly dwg?: DwgConverterPort | null;
  readonly fea?: FeaToolsPort | null; // fea_mesh / fea_solve / fea_export
  readonly libraries?: MaterialLibraryStorePort | null; // register_material_library
  readonly allowCodeExecution: boolean;
}

export interface PythonExchangeConfig {
  readonly python: string;
  readonly build123dPython: string;
  readonly timeoutMs: number;
  readonly bridgeScript: string;
}

export interface BridgeResponse {
  ok: boolean;
  error?: string;
  log?: string;
  [key: string]: unknown;
}

/** null when the bridge is disabled (`LLULL_PYTHON=off`). */
export function pythonExchangeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PythonExchangeConfig | null {
  const python = env['LLULL_PYTHON'] ?? 'python3';
  if (python === 'off') return null;
  return {
    python,
    build123dPython: env['LLULL_PYTHON_BUILD123D'] ?? python,
    timeoutMs: positiveInteger(env['LLULL_PYTHON_TIMEOUT_MS'], 120_000),
    bridgeScript: path.join(SERVER_ROOT, 'python', 'llull_bridge.py'),
  };
}

export function codeExecutionAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['LLULL_ALLOW_CODE_EXECUTION'] === '1';
}

export async function callBridge(
  python: string,
  bridgeScript: string,
  request: Record<string, unknown>,
  timeoutMs: number,
): Promise<BridgeResponse> {
  const stdout: Buffer[] = [];
  let size = 0;
  const run = await runProcess({
    executable: python,
    args: [bridgeScript],
    env: bridgeEnvironment(),
    timeoutMs,
    ...endsWithRequest(),
    input: JSON.stringify(request),
    tailBytes: MAX_STDERR_BYTES,
    onStdout: (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) return false;
      stdout.push(chunk);
    },
  });
  if (run.startError !== undefined)
    throw new Error(`cannot start Python "${python}": ${run.startError}. Set LLULL_PYTHON to a python with CadQuery.`);
  if (run.cancelled) throw new Error('Python bridge stopped: the caller cancelled the request');
  if (run.timedOut) throw new Error(`Python bridge timed out after ${timeoutMs} ms`);
  if (run.aborted) throw new Error(`Python bridge output exceeded ${MAX_OUTPUT_BYTES / 1024 / 1024} MB`);
  try {
    return JSON.parse(Buffer.concat(stdout).toString('utf8')) as BridgeResponse;
  } catch {
    throw new Error(`Python bridge exited with code ${String(run.exitCode)} without a response. ${run.stderr.trim().slice(-2000)}`);
  }
}

function bridgeError(response: BridgeResponse): Error {
  const error = response.error ?? 'unknown error';
  const hint = /No module named '?(cadquery|build123d|OCP)/.test(error)
    ? ' Install it with `pip install cadquery` (or build123d) for the configured LLULL_PYTHON.'
    : '';
  return new Error(`${error}${hint}`);
}

export const PYTHON_BUSY_MESSAGE = 'Python bridge is busy (queue full), retry later.';

/** Thrown by a bounded limiter when its queue is full; REST maps it to 503. */
export class BusyError extends Error {
  constructor(message: string = PYTHON_BUSY_MESSAGE) {
    super(message);
    this.name = 'BusyError';
  }
}

/** A FIFO limiter: at most `limit` tasks in flight, at most `maxQueue` waiting (default unbounded; more -> `BusyError`). */
export function concurrencyLimiter(limit: number, maxQueue: number = Infinity): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      if (waiting.length >= maxQueue) throw new BusyError();
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export function createPythonExchangePort(config: PythonExchangeConfig): CadExchangePort {
  const limit = concurrencyLimiter(MAX_CONCURRENT_RUNS, positiveInteger(process.env['LLULL_PYTHON_QUEUE_MAX'], DEFAULT_QUEUE_MAX));
  return {
    async runProgram({ language, source }): Promise<ProgramRun> {
      const python = language === 'build123d' ? config.build123dPython : config.python;
      const response = await limit(() => callBridge(python, config.bridgeScript, { op: 'run', language, source }, config.timeoutMs));
      if (!response.ok) throw bridgeError(response);
      return { trace: response['trace'], traced: response['traced'] === true, log: typeof response.log === 'string' ? response.log : '' };
    },
  };
}

export function exchangeOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ExchangeOptions {
  const config = pythonExchangeConfigFromEnv(env);
  return {
    port: config === null ? null : createPythonExchangePort(config),
    files: createExchangeFilesPort(exchangeDirOf(env)),
    allowCodeExecution: codeExecutionAllowed(env),
  };
}
