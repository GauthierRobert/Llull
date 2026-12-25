/**
 * LOCAL MODE: while the backend is unreachable (not started yet, restarting) commands run through `execute` in the renderer
 * with a bounded snapshot stack for undo / redo. Nothing is queued: on reconnect the backend's snapshot is adopted (the
 * backend document is the truth) and the local work is kept as a recoverable copy (offlineEdits.ts, FR-DSF-23).
 */

import { announceIfReplacing } from './documentReplaced';
import { execute } from '@core/commands/registry';
import { currentContext } from '@core/commands/context';
import { isSelectableRef } from '@core/geometry/instanceArrays';
import { fillHostParams } from '@protocol/hostParams';
import { historySummary, recordChange, stepHistory } from '@protocol/history';
import { withMonotonicStepCounter } from '@core/model/stepCounter';
import type { EntityId } from '@core/model/types';
import { measureAfter, statusSummaryFor } from './feedback';
import { resultOutcome } from './resultOutcome';
import type { CadStoreState, DispatchOptions, StoreGet, StoreSet } from './storeTypes';

const OFFLINE_USER = 'local';
const LOCAL_SUFFIX = ' (ran locally — backend offline)';

/** Commands must run locally (never POST) in this state. */
export function isLocalMode(state: CadStoreState): boolean {
  return state.liveStatus === 'disconnected';
}

/** Larger results (a building template, a big array) are not auto-selected: noise, not a selection. */
export const MAX_AUTO_SELECT = 100;

/** Affected ids when requested, non-empty and ≤ MAX_AUTO_SELECT; else unchanged. */
export function selectionAfter(current: EntityId[], affected: readonly EntityId[], options: DispatchOptions | undefined): EntityId[] {
  return options?.selectAffected === true && affected.length > 0 && affected.length <= MAX_AUTO_SELECT ? [...affected] : current;
}

/** Pushes history only when the document changed. */
export function runLocally(set: StoreSet, get: StoreGet, name: string, params: unknown, options?: DispatchOptions): void {
  const state = get();
  // The renderer is the host while offline: plm `at` / `by` are filled like the backend does. These acts are NOT audited (the audit chain is
  // server-only) and the offline work is kept as a recoverable copy, not merged, on reconnect.
  const now = new Date();
  const result = execute(state.document, name, fillHostParams(name, params, { now, user: () => OFFLINE_USER }), {
    ...currentContext(),
    origin: { source: 'app', at: now.toISOString() },
  });
  const summary = `${result.summary}${LOCAL_SUFFIX}`;
  const lastMeasure = measureAfter(name, result.data, state.lastMeasure);
  const shown = statusSummaryFor(name, summary, options) ?? state.lastSummary;
  const changed = result.document !== state.document;
  const facts = {
    summary,
    changed,
    rejected: result.rejected === true,
    coded: result.error !== undefined,
    hasData: result.data !== undefined,
  };
  const outcome = resultOutcome(name, facts);
  if (!changed) {
    set({ lastSummary: shown, lastMeasure });
    options?.onResult?.({ summary, changed, outcome });
    return;
  }
  announceIfReplacing(name);
  const history = recordChange({ undo: state.localUndoStack, redo: state.localRedoStack }, state.document, options?.coalesce === true);
  set({
    document: { ...result.document, selection: selectionAfter(result.document.selection, result.affected, options) },
    lastSummary: shown,
    lastMeasure,
    localUndoStack: [...history.undo],
    localRedoStack: [],
    canUndo: true,
    canRedo: false,
  });
  options?.onResult?.({ summary, changed, outcome });
}

export function stepLocalHistory(set: StoreSet, get: StoreGet, direction: 'undo' | 'redo'): void {
  const state = get();
  const step = stepHistory({ undo: state.localUndoStack, redo: state.localRedoStack }, direction, state.document);
  if (step === null) {
    set({ lastSummary: `${historySummary(direction, false)}${LOCAL_SUFFIX}` });
    return;
  }
  const { target, history } = step;
  set({
    document: {
      ...withMonotonicStepCounter(target, state.document),
      selection: target.selection.filter((id) => isSelectableRef(target, id)),
    },
    localUndoStack: [...history.undo],
    localRedoStack: [...history.redo],
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    lastSummary: `${historySummary(direction, true)}${LOCAL_SUFFIX}`,
  });
}
