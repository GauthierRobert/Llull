/** The CalculiX in use (`ccx -v`, probed once, synchronously: a benchmark report and `check_verification` compare it). Environment: LLULL_CCX. */

import { spawnSync } from 'node:child_process';
import type { SolverIdentity } from '@core/model/benchmarkReport';
import { ccxExecutable } from './ccxProcess';

const PROBE_TIMEOUT_MS = 2_000;
const probed = new Map<string, SolverIdentity | null>();

/** `{ id: 'calculix', version }`, or null when ccx is absent or prints no version. */
export function calculixIdentity(env: NodeJS.ProcessEnv = process.env): SolverIdentity | null {
  const executable = ccxExecutable(env);
  const known = probed.get(executable);
  if (known !== undefined) return known;
  const run = spawnSync(executable, ['-v'], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, env });
  const version = run.error === undefined ? /Version\s+([0-9][0-9.]*)/i.exec(`${run.stdout}${run.stderr}`)?.[1] : undefined;
  const identity: SolverIdentity | null = version === undefined ? null : { id: 'calculix', version };
  if (run.error === undefined || (run.error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') probed.set(executable, identity);
  return identity;
}
