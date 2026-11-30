/** The CalculiX in use (`ccx -v`, probed once, synchronously: a benchmark report and `check_verification` compare it). Environment: LLULL_CCX. */

import { spawnSync } from 'node:child_process';
import type { SolverIdentity } from '@core/model/benchmarkReport';
import { ccxExecutable } from './ccxProcess';

const PROBE_TIMEOUT_MS = 10_000;
let probed: SolverIdentity | null | undefined;

/** `{ id: 'calculix', version }`, or null when ccx is absent or prints no version. */
export function calculixIdentity(env: NodeJS.ProcessEnv = process.env): SolverIdentity | null {
  if (probed !== undefined) return probed;
  const run = spawnSync(ccxExecutable(env), ['-v'], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, env });
  const version = run.error === undefined ? /Version\s+([0-9][0-9.]*)/i.exec(`${run.stdout}${run.stderr}`)?.[1] : undefined;
  probed = version === undefined ? null : { id: 'calculix', version };
  return probed;
}
