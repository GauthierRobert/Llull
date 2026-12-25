/** The engine: the single choke point every surface calls (architecture L1, L5, L8). */

import type { CadDocument, FeatureStep } from '../model/types';
import type { CommandResult, ExecutionContext, ProvenanceScope } from './types';
import { currentContext, runInContext } from './context';
import { getCommand } from './commandTable';
import { kernelUnavailable } from './kernelRefusal';
import { guardedContext, withKernelMeshGuard } from './kernelMeshGuard';
import { commandError, rejection, unknownCommandError } from './noop';
import { derivationViolation } from './derivation';
import { applyReconcile } from '../plugins/host';
import { activeGuards } from './derivationGuards';
import { stepIdSource } from '../lib/id';
import { withoutConfirmations } from '../lib/withoutConfirmations';
import type { GeometryKernel } from '../geometry/kernel';
import { blobText } from '../model/blobs';
import { sealDocumentUid } from '../model/documentUid';
import { isDegraded, withProvenance } from './provenance';
import { runCommand } from './runCommand';

const blobsGiven = new WeakMap<GeometryKernel, Set<string>>();
/** Blob tables (immutable objects) already scanned per kernel: an unchanged table is not re-walked on every execute. */
const blobTablesFed = new WeakMap<GeometryKernel, WeakSet<object>>();

/** Hand `kernel` every B-rep blob of `doc` it has not been given yet, so `brep` recipe leaves evaluate (TR-KRN-21). */
function feedBlobs(doc: CadDocument, kernel: GeometryKernel | null): void {
  if (kernel === null || kernel.loadBlob === undefined || doc.blobs === undefined) return;
  let given = blobsGiven.get(kernel);
  if (given === undefined) blobsGiven.set(kernel, (given = new Set()));
  let fed = blobTablesFed.get(kernel);
  if (fed === undefined) blobTablesFed.set(kernel, (fed = new WeakSet()));
  if (fed.has(doc.blobs)) return;
  for (const [sha256, blob] of Object.entries(doc.blobs)) {
    if (given.has(sha256) || blob.mediaType !== 'model/x-occt-brep') continue;
    const text = blobText(blob);
    if (text === null) continue;
    kernel.loadBlob(sha256, text);
    given.add(sha256);
  }
  fed.add(doc.blobs);
}

/**
 * @invariant a mutating command (not `readOnly` / `metaHistory` / `session`) that changes the document appends FeatureStep `step-<n>` (n =
 *   doc.nextStepNumber) and mints ids `<prefix>-<n>.<k>`, so replay re-mints identical ids; an execute nested inside a running step joins
 *   it (no extra step)
 * @invariant a result of a `requiresKernel` / `kernelOptional` command carries `provenance` (kernel, exactRequested, fallbackReason); never stored in the document
 * @invariant before any command runs, the kernel is given every document B-rep blob it has not seen (`GeometryKernel.loadBlob`)
 * @invariant commands see the exact kernel through `kernelMeshGuard`: a recipe over more than KERNEL_MESH_LEAF_CAP imported-mesh triangles is refused (null) and the summary says so
 * @invariant a `readOnly` command returns the input document: a different one is discarded and refused CMD_READONLY_MUTATED (it would be
 *   committed without a FeatureStep)
 * @failure nextStepNumber not a safe integer >= 1 (a mutating command would re-mint ids), unknown command, or `requiresKernel` while ctx.kernel is null -> no-op, affected:[], rejected:true
 */
export function execute(doc: CadDocument, commandName: string, params: unknown, ctx: ExecutionContext = currentContext()): CommandResult {
  return withKernelMeshGuard(() => executeGuarded(doc, commandName, params, guardedContext(ctx)));
}

function executeGuarded(doc: CadDocument, commandName: string, params: unknown, ctx: ExecutionContext): CommandResult {
  const scope: ProvenanceScope = { degraded: null };
  const result = executeCommand(doc, commandName, params, { ...ctx, provenanceScope: scope });
  const def = getCommand(commandName);
  const stamped = def === undefined || result.rejected === true ? result : withProvenance(def, ctx, result, scope.degraded);
  if (ctx.provenanceScope !== undefined && ctx.provenanceScope.degraded === null && isDegraded(stamped.provenance))
    ctx.provenanceScope.degraded = stamped.provenance;
  return stamped;
}

/** A `readOnly` command that returned another document: its change would be committed with no FeatureStep (an L8 hole), so it is dropped. */
const readOnlyMutated = (doc: CadDocument, commandName: string): CommandResult =>
  rejection(
    doc,
    `${commandName} rejected: CMD_READONLY_MUTATED — a read-only command returned a changed document; the change was discarded.`,
    commandError('CMD_READONLY_MUTATED', 'This is a defect of the command: report it; the document is unchanged.'),
  );

function executeCommand(doc: CadDocument, commandName: string, params: unknown, ctx: ExecutionContext): CommandResult {
  const def = getCommand(commandName);
  if (!def) return rejection(doc, `Unknown command: ${commandName}`, unknownCommandError());
  const annotations = def.annotations;
  if (annotations?.requiresKernel === true && ctx.kernel === null)
    return rejection(
      doc,
      kernelUnavailable(commandName),
      commandError('CMD_KERNEL_UNAVAILABLE', 'Retry once the geometry kernel has loaded, or run with `--kernel occt-native`.'),
    );
  feedBlobs(doc, ctx.kernel);
  const recordsStep = annotations?.readOnly !== true && annotations?.metaHistory !== true && annotations?.session !== true;
  if (!recordsStep) {
    // queries, history meta-commands, session commands; a meta-history change (review data) also seals the document identity
    const ran = runInContext(ctx, () => runCommand(def, doc, params, ctx));
    if (annotations?.readOnly === true && ran.document !== doc) return readOnlyMutated(doc, commandName);
    if (annotations?.metaHistory !== true) return ran;
    return { ...ran, document: sealDocumentUid(doc, ran.document, { name: commandName, params: withoutConfirmations(params) }) };
  }
  // An execute nested inside a running step appends no step of its own but is reconciled like any mutating result.
  if (ctx.stepKey !== undefined)
    return applyReconcile(
      doc,
      runInContext(ctx, () => runCommand(def, doc, params, ctx)),
      ctx.kernel,
    );
  const stepNumber = doc.nextStepNumber ?? 1;
  if (!Number.isSafeInteger(stepNumber) || stepNumber < 1)
    return rejection(
      doc,
      `${commandName} rejected: document nextStepNumber ${String(stepNumber)} is not a safe integer >= 1 (ids would collide).`,
      commandError(
        'CMD_STEP_COUNTER_INVALID',
        'Reload the document from a valid file; its step counter is corrupt.',
        [],
        ['nextStepNumber'],
      ),
    );
  const stepKey = String(stepNumber);
  const stepContext: ExecutionContext = { ...ctx, ids: stepIdSource(stepKey), stepKey };
  const { recordExtras, ...ran } = runInContext(stepContext, () => runCommand(def, doc, params, stepContext));
  if (ran.document === doc) return ran;
  const result = applyReconcile(doc, ran, ctx.kernel);
  const recordedParams =
    recordExtras !== undefined && typeof params === 'object' && params !== null ? { ...params, ...recordExtras } : params;
  const step: FeatureStep = {
    id: `step-${stepKey}`,
    name: commandName,
    params: withoutConfirmations(recordedParams),
    suppressed: false,
    affected: result.affected,
    ...(ctx.origin === undefined ? {} : { origin: ctx.origin }),
  };
  const recorded: CadDocument = {
    ...sealDocumentUid(doc, result.document, { name: commandName, params: recordedParams }),
    featureHistory: [...result.document.featureHistory, step],
    nextStepNumber: Math.max(result.document.nextStepNumber ?? 1, stepNumber + 1),
  };
  // The recorded step is itself a change of the definition: guards see the final document (a release lock must not be bypassed by a
  // command whose own result equals its input).
  const violation = derivationViolation(activeGuards(), commandName, doc, recorded, { replaying: ctx?.replaying === true });
  if (violation !== null)
    return rejection(
      doc,
      violation.summary,
      violation.error ??
        commandError('CMD_DERIVED_GEOMETRY', 'Edit the domain object that derives this geometry instead of the derived entities.'),
    );
  return { ...result, document: recorded };
}
