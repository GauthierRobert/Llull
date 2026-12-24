/** The CalculiX in use (`ccx -v`, probed once: a benchmark report and `check_verification` compare it). Environment: LLULL_CCX. */

import { spawnSync } from 'node:child_process';
import type { SolverIdentity } from '@core/model/benchmarkReport';
import { runProcess } from '../process/processRunner';
import { ccxExecutable } from './ccxProcess';

const PROBE_TIMEOUT_MS = 2_000;
const probed = new Map<string, SolverIdentity | null>();

function identityIn(output: string): SolverIdentity | null {
  const version = /Version\s+([0-9][0-9.]*)/i.exec(output)?.[1];
  return version === undefined ? null : { id: 'calculix', version };
}

/** Fills the answer of `calculixIdentity` without blocking (the backend runs it once at start). */
export async function warmCalculixIdentity(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const executable = ccxExecutable(env);
  if (probed.has(executable)) return;
  const run = await runProcess({ executable, args: ['-v'], env, timeoutMs: PROBE_TIMEOUT_MS });
  if (!run.timedOut) probed.set(executable, identityIn(`${run.stdout}${run.stderr}`));
}

/** `{ id: 'calculix', version }`, or null when ccx is absent or prints no version. Blocks only when nothing has probed it yet (the CLI). */
export function calculixIdentity(env: NodeJS.ProcessEnv = process.env): SolverIdentity | null {
  const executable = ccxExecutable(env);
  const known = probed.get(executable);
  if (known !== undefined) return known;
  const run = spawnSync(executable, ['-v'], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, env });
  const identity = run.error === undefined ? identityIn(`${run.stdout}${run.stderr}`) : null;
  if (run.error === undefined || (run.error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') probed.set(executable, identity);
  return identity;
}
