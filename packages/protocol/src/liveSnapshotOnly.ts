/**
 * Which broadcast commands a renderer must NOT re-run (`LiveCommandEvent.snapshotOnly`): their result on the backend depends on a host-only
 * port the renderer does not have, so a re-run can only mismatch the `stateHash` and fall back to `/live/snapshot` after wasting the
 * renderer's CPU on the heaviest commands. Read from the registry annotations, never from a list of names:
 * - `requiresKernel` / `kernelOptional` while the host's kernel is not the renderer's in-process Manifold (the native OCCT sidecar, LC1 step 1,
 *   or none: a kernel-optional command then takes its mesh path where the renderer takes the kernel path);
 * - `readsMeshTriangles` when the params reach an asset-backed mesh: the full-resolution triangles live in the backend's mesh asset store.
 * The same holds for the steps of a plan (`build_project` actions, loop bodies): one such step makes the whole plan snapshot-only.
 *
 * @invariant false is always safe (the client re-runs, a mismatch still resyncs); true only skips a re-run that cannot match
 * @invariant a command that needs a host port without one of these annotations (`attach_mesh_asset`, `import_mesh_file fileKey`, an
 *   `import_texture fileKey`) is not flagged: it keeps the re-run + mismatch + snapshot path
 */

import type { CadDocument } from '@core/model/types';
import type { CommandAnnotations, ResultProvenance } from '@core/commands/types';
import { getCommand } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { kernelProvenance } from '@core/commands/provenance';
import { reachedMeshes } from '@core/commands/meshReach';

/** Walk budget over a plan's params: a plan larger than this is flagged without reading the rest (a snapshot is always correct). */
const MAX_VISITED_VALUES = 200_000;

/** An annotation callback that throws on unvalidated (nested plan) params counts as "it reads": the conservative answer. */
function callbackSays(
  callback: ((doc: CadDocument, params: unknown) => boolean) | undefined,
  prior: CadDocument,
  params: unknown,
): boolean {
  if (callback === undefined) return false;
  try {
    return callback(prior, params);
  } catch {
    return true;
  }
}

/** `readsMeshTriangles` on these params reaches a mesh whose triangles only the backend's asset store holds (the rule of `execute`). */
function readsStoredTriangles(annotations: CommandAnnotations, prior: CadDocument, params: unknown): boolean {
  const reads = annotations.readsMeshTriangles;
  if (reads === undefined || reads === false) return false;
  if (annotations.readsMeshTrianglesWhen !== undefined && !callbackSays(annotations.readsMeshTrianglesWhen, prior, params)) return false;
  const whole = reads === 'document' || callbackSays(annotations.wholeDocumentWhen, prior, params);
  return reachedMeshes(prior, params, whole).length > 0;
}

/** The kernel that answers the host's commands; the renderer's is always the in-process Manifold (`src/main.tsx`). */
type HostKernel = ResultProvenance['kernel'];

function needsHostPort(prior: CadDocument, name: string, params: unknown, hostKernel: HostKernel): boolean {
  const annotations = getCommand(name)?.annotations;
  if (annotations === undefined) return false;
  if ((annotations.requiresKernel === true || annotations.kernelOptional === true) && hostKernel !== 'manifold') return true;
  return readsStoredTriangles(annotations, prior, params);
}

/** A plan action / loop step: `{ command, params? }` anywhere inside the params of a composing command. */
function nestedSteps(params: unknown): {
  readonly steps: { readonly name: string; readonly params: unknown }[];
  readonly truncated: boolean;
} {
  const steps: { name: string; params: unknown }[] = [];
  const pending: unknown[] = [params];
  let visited = 0;
  while (pending.length > 0) {
    if (++visited > MAX_VISITED_VALUES) return { steps, truncated: true };
    const value = pending.pop();
    if (typeof value !== 'object' || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'object' && item !== null) pending.push(item);
      continue;
    }
    const record = value as Record<string, unknown>;
    if (typeof record['command'] === 'string') steps.push({ name: record['command'], params: record['params'] });
    for (const child of Object.values(record)) if (typeof child === 'object' && child !== null) pending.push(child);
  }
  return { steps, truncated: false };
}

/**
 * True when the renderer should fetch `/live/snapshot` instead of re-running the command `name` the backend applied to `prior` (the
 * document the clients hold as their live base). `hostKernel` defaults to the kernel installed in this process (the backend's).
 */
export function isSnapshotOnlyCommand(
  prior: CadDocument,
  name: string,
  params: unknown,
  hostKernel: HostKernel = kernelProvenance(defaultContext()).kernel,
): boolean {
  if (needsHostPort(prior, name, params, hostKernel)) return true;
  if (getCommand(name) === undefined) return false;
  const { steps, truncated } = nestedSteps(params);
  return truncated || steps.some((step) => needsHostPort(prior, step.name, step.params, hostKernel));
}
