/**
 * Shared helpers for the exchange test suites: detect a CadQuery / build123d python once (import_code), a scripted STEP kernel (export_step /
 * import_step run on the exact kernel, LC2). Not a test file (no `.test.ts` suffix).
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type request from 'supertest';
import type { GeometryKernel } from '@core/geometry/kernel';
import { CENSUS, fakeExactKernel, importedSolid } from '../../tests/helpers/fakeExactKernel';

export const BRIDGE_SCRIPT = path.resolve(__dirname, '../python/llull_bridge.py');
const configuredPython = process.env['LLULL_TEST_CADQUERY_PYTHON'] ?? process.env['LLULL_PYTHON'] ?? 'python3';
export const CADQUERY_PYTHON = configuredPython === 'off' ? '/nonexistent/python' : configuredPython;
export const BUILD123D_PYTHON = process.env['LLULL_TEST_BUILD123D_PYTHON'];

/** First plain Python 3 that starts: `LLULL_TEST_PYTHON`, then `python3`, then `python` (Windows installs only `python`); null when none. */
export function findPlainPython(): string | null {
  const candidates = [process.env['LLULL_TEST_PYTHON'], 'python3', 'python'].filter(
    (name): name is string => name !== undefined && name !== '',
  );
  return (
    candidates.find((name) => {
      const run = spawnSync(name, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', timeout: 30_000 });
      return run.status === 0 && run.stdout.trim() === '3';
    }) ?? null
  );
}

interface ProbeResult {
  readonly cadquery: string | null;
  readonly build123d: string | null;
}

/** Ask the bridge which CAD libraries `python` has (synchronously, for describe.skipIf); never throws. */
export function probePython(python: string): ProbeResult {
  const none: ProbeResult = { cadquery: null, build123d: null };
  const run = spawnSync(python, [BRIDGE_SCRIPT], { input: JSON.stringify({ op: 'probe' }), encoding: 'utf8', timeout: 60_000 });
  if (run.error !== undefined || run.status !== 0) return none;
  try {
    const response = JSON.parse(run.stdout) as Record<string, unknown>;
    return {
      cadquery: typeof response['cadquery'] === 'string' ? response['cadquery'] : null,
      build123d: typeof response['build123d'] === 'string' ? response['build123d'] : null,
    };
  } catch {
    return none;
  }
}

/** supertest `.parse` handler that collects a binary response body into a Buffer. */
export const parseBuffer: Parameters<request.Test['parse']>[0] = (res, callback) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

/** STEP text the fake STEP kernel writes, and the solid it reads back from any text starting with `ISO-10303`. */
export const FAKE_STEP_TEXT = 'ISO-10303-21;';

/**
 * A scripted exact kernel for the STEP transports (no native binary): `exportStep` answers `FAKE_STEP_TEXT`, `importShapes` reads one solid named
 * `plate` (colour `#336699`) from Part 21 text and refuses anything else as unreadable ("not a STEP file").
 */
export function fakeStepKernel(): GeometryKernel {
  const fake = fakeExactKernel();
  return {
    ...fake.kernel,
    exportStep: () => FAKE_STEP_TEXT,
    importShapes: (_format, text) =>
      text.startsWith('ISO-10303')
        ? { solids: [importedSolid({ name: 'plate', color: '#336699' })], census: CENSUS, skipped: [] }
        : { error: 'unreadable', detail: 'not a STEP file' },
  };
}
