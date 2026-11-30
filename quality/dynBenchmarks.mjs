/**
 * npm run quality:dyn (PHY-09 M4): the structural-dynamics validation pack without CalculiX. Runs the dynamics unit tests, the golden
 * validation plans and the pack's judged cases (tests/unit/cae/dynamics/validationPack.test.ts records measurements), then judges
 * docs/physics/09-structural-dynamics/validation/expected_results.json with `llull run_benchmarks`. Cases that need CalculiX (VC-DYN-15, 20,
 * 30, 32: integration gate) stay skipped with their reason. Exit 1 on any grade-A fail or error.
 * Report: .cache/quality-dyn/reports/benchmarks.{json,md} (never committed).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cache = path.join(root, '.cache', 'quality-dyn');
const measurements = path.join(cache, 'unit-measurements.jsonl');
mkdirSync(path.join(cache, 'reports'), { recursive: true });
rmSync(measurements, { force: true });

// shell: true joins the arguments with spaces; on win32 every argument is quoted (a .cmd cannot be spawned with shell: false).
const shellQuote = (arg) => {
  if (/["%]/.test(arg)) throw new Error('unsafe argument for the cmd shell: ' + arg);
  return '"' + arg + '"';
};
const run = (command, args, env = {}) =>
  spawnSync(command, process.platform === 'win32' ? args.map(shellQuote) : args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  }).status ?? 1;

const tests = run('npx', ['vitest', 'run', 'tests/unit/cae/dynamics', 'tests/golden/dynPlans.test.ts'], {
  LLULL_PHYSICS_MEASUREMENTS: measurements,
});
if (tests !== 0) process.exit(tests);
process.exit(
  run('node', [
    'server/bin/llull.cjs',
    'run_benchmarks',
    'packs=09-structural-dynamics',
    `measurements=${measurements}`,
    '--save',
    path.join(cache, 'reports', 'benchmarks.json'),
  ]),
);
