/**
 * Probes the external engines of this machine for `GET /capabilities`, with the same binary resolution the runs use (`native/nativeBinary.ts`,
 * the ccx runner): `available` means the executable was found AND started and printed its version. A successful probe is kept for the process and
 * re-checked only when the executable's path, size or time changes (a stat per request); a failed one is retried after `FAILED_PROBE_TTL_MS`, so
 * installing a missing library shows up without a restart. Nothing here throws: a probe that fails is an unavailable tool.
 */

import { statSync } from 'node:fs';
import path from 'node:path';
import type { Capabilities, EngineTool, EngineToolId, KernelCapability } from '@protocol/index';
import { ccxExecutable, createCcxRunner } from '../fea/ccxProcess';
import { INSTALL_HINT } from '../fea/feaCommon';
import { getActiveKernelName, getKernelStatus } from '../kernel/geometryKernel';
import { type NativeBinary, nativeBinaryPath, nativeInstallHint, nativeRuntimeEnv } from '../native/nativeBinary';
import { runProcess } from '../process/processRunner';

/** Named guard: a `--version` that has not answered by now does not start. */
const PROBE_TIMEOUT_MS = 10_000;
/** How long a failed probe is believed. */
export const FAILED_PROBE_TTL_MS = 30_000;

interface Probe {
  /** The executable a run would start (a path, or a bare command name), or null when it resolves to nothing. */
  readonly executable: string | null;
  /** Its version, or null when it cannot be started. */
  readonly version: () => Promise<string | null>;
}

interface Engine {
  readonly id: EngineToolId;
  readonly label: string;
  readonly hint: string;
  readonly probe: (env: NodeJS.ProcessEnv) => Probe;
}

/** A `llull-*` sidecar asked for `--version`; `pattern` picks the version out of its one output line. */
const nativeProbe =
  (binary: NativeBinary, pattern: RegExp) =>
  (env: NodeJS.ProcessEnv): Probe => {
    const executable = nativeBinaryPath(binary, env);
    return {
      executable,
      version: async () => {
        if (executable === null) return null;
        const run = await runProcess({
          executable,
          args: ['--version'],
          env: nativeRuntimeEnv(executable, env),
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        return run.exitCode === 0 ? (pattern.exec(run.stdout)?.[1] ?? null) : null;
      },
    };
  };

const ccxProbe = (env: NodeJS.ProcessEnv): Probe => ({
  executable: ccxExecutable(env),
  // the runner's own probe (`ccx -v` in the environment a solve gets); ccx exits non-zero for -v, so the printed version is the proof
  version: async () => {
    const version = await createCcxRunner(env).version();
    return version === 'unknown' ? null : version;
  },
});

const computeEngine = (id: EngineToolId, label: string): Engine => ({
  id,
  label,
  hint: `${nativeInstallHint('llull-compute')}.`,
  probe: nativeProbe('llull-compute', /^llull-compute (\S+)/),
});

const ENGINES: readonly Engine[] = [
  { id: 'fea-mesher', label: 'FE mesher (Netgen)', hint: INSTALL_HINT.mesher, probe: nativeProbe('llull-mesh', /\(Netgen ([^,)]+)/) },
  { id: 'fea-solver', label: 'FE solver (CalculiX)', hint: INSTALL_HINT.ccx, probe: ccxProbe },
  computeEngine('flow-solver', 'Flow solver (lattice Boltzmann)'),
  computeEngine('topology-solver', 'Topology optimizer'),
  computeEngine('explicit-solver', 'Explicit impact solver'),
];

/** Path + size + time of the file a bare name or a path resolves to; the name itself when nothing is found. */
function fingerprint(executable: string | null, env: NodeJS.ProcessEnv): string {
  if (executable === null) return '';
  const searched = executable.includes('/') || executable.includes(path.sep);
  const folders = searched ? [''] : (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter).filter((folder) => folder !== '');
  const suffixes = process.platform === 'win32' ? ['', '.exe'] : [''];
  for (const folder of folders)
    for (const suffix of suffixes) {
      const file = folder === '' ? `${executable}${suffix}` : path.join(folder, `${executable}${suffix}`);
      try {
        const info = statSync(file);
        if (info.isFile()) return `${file}|${info.size}|${info.mtimeMs}`;
      } catch {
        // not here
      }
    }
  return executable;
}

interface Cached {
  readonly version: Promise<string | null>;
  /** Set once the probe failed. */
  failedAt?: number;
}

export interface CapabilityProbeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
}

function kernelCapability(): KernelCapability {
  const active = getActiveKernelName() ?? 'none';
  if (active === 'occt') return { active, exact: true };
  const { fallbackReason, requested } = getKernelStatus();
  const reason =
    fallbackReason ??
    (requested === 'manifold' ? 'LLULL_KERNEL=manifold selects the mesh kernel.' : 'No geometry kernel is installed yet.');
  return { active, exact: false, reason };
}

/** One probe cache; the backend keeps one for the process. */
export function createCapabilityProbe(options: CapabilityProbeOptions = {}): () => Promise<Capabilities> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const cache = new Map<string, Cached>();

  /** One run per executable state, shared by concurrent requests and by the tools that use the same binary. */
  const versionOf = (probe: Probe): Promise<string | null> => {
    const key = fingerprint(probe.executable, env);
    const known = cache.get(key);
    if (known !== undefined && (known.failedAt === undefined || now() - known.failedAt < FAILED_PROBE_TTL_MS)) return known.version;
    const entry: Cached = {
      version: probe
        .version()
        .catch(() => null)
        .then((version) => {
          if (version === null) entry.failedAt = now();
          return version;
        }),
    };
    cache.set(key, entry);
    return entry.version;
  };

  const tool = async (engine: Engine): Promise<EngineTool> => {
    const { id, label, hint } = engine;
    let version: string | null = null;
    try {
      version = await versionOf(engine.probe(env));
    } catch {
      // unavailable
    }
    return version === null ? { id, label, available: false, hint } : { id, label, available: true, version };
  };

  return async () => ({ kernel: kernelCapability(), tools: await Promise.all(ENGINES.map(tool)) });
}
