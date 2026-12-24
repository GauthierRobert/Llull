/**
 * The single Zustand store; every change goes through `execute`. ONLINE (onlineMode): dispatch POSTs /command, /live
 * events re-run on `liveBase` or hydrate snapshots. LOCAL (localMode) while the backend is unreachable: run locally; the
 * next snapshot replaces the local document. Connectivity is set ONLY by the SSE hook (`setLiveStatus`).
 */

import { announceDocumentReplaced, announceIfReplacing } from './documentReplaced';
import { create } from 'zustand';
import { type CadDocument, type EntityId, createEmptyDocument } from '@core/model/types';
import { isLocalMode, runLocally, stepLocalHistory } from './localMode';
import { postDispatch, postHistoryStep } from './onlineMode';
import type { CadStoreState, DispatchOptions, LiveStatus } from './storeTypes';
import { type LiveCommandEvent, type LiveSnapshotEvent, applyLiveCommand, documentHash } from '@protocol/liveSync';
import { reuseUnchanged } from './reuseUnchanged';
import { execute } from '@core/commands/registry';
import { isSelectableRef } from '@core/geometry/instanceArrays';
import { withFailureTracking } from '@ui/report/failureStore';
import { withResultFeedback } from './resultFeedbackStore';
import { preserveOfflineEdits } from './offlineEdits';
import { warmDocumentHash } from './warmDocumentHash';
import { refreshBackendKernelStatus } from '@ui/services/backendKernel';

/** Selection survives a document replacement, minus ids that no longer exist. */
const withLocalSelection = (doc: CadDocument, selection: readonly EntityId[]): CadDocument => ({
  ...doc,
  selection: selection.filter((id) => isSelectableRef(doc, id)),
});

/** The backend's history flags carried by a live event (both optional on the wire: absent leaves the store's flags as they are). */
const historyFlagsOf = (event: { readonly canUndo?: boolean; readonly canRedo?: boolean }): { canUndo?: boolean; canRedo?: boolean } => ({
  ...(event.canUndo !== undefined ? { canUndo: event.canUndo } : {}),
  ...(event.canRedo !== undefined ? { canRedo: event.canRedo } : {}),
});

const SET_SELECTION = 'set_selection';
const KEPT_LOCAL_EDITS = 'Backend reconnected: the edits you made while it was offline were kept as a recoverable copy.';

export const useStore = create<CadStoreState>()((set, get) => {
  const stepHistory = (direction: 'undo' | 'redo'): void => {
    if (isLocalMode(get())) stepLocalHistory(set, get, direction);
    else postHistoryStep(set, get, direction);
  };
  /** Selection is per-client session state: always run locally (never POSTed), no undo entry, no network round trip. */
  const runSelection = (params: { ids: readonly EntityId[]; mode?: 'replace' | 'add' | 'remove' | 'toggle' }): void => {
    const result = execute(get().document, SET_SELECTION, params);
    if (result.document !== get().document) set({ document: result.document });
  };

  return {
    document: createEmptyDocument(),
    lastSummary: null,
    lastMeasure: null,
    canUndo: false,
    canRedo: false,
    renderOrigin: [0, 0, 0],
    liveStatus: 'connecting',
    sseEverConnected: false,
    localUndoStack: [],
    localRedoStack: [],
    liveBase: createEmptyDocument(),
    liveSeq: -1,
    liveEpoch: null,

    dispatch(name: string, params?: unknown, callerOptions?: DispatchOptions): void {
      if (name === SET_SELECTION) {
        runSelection(params as Parameters<typeof runSelection>[0]);
        return;
      }
      const options = withResultFeedback(name, withFailureTracking(name, params, callerOptions));
      if (isLocalMode(get())) runLocally(set, get, name, params, options);
      else postDispatch(set, get, name, params, options);
    },

    setDocument(doc: CadDocument): void {
      announceDocumentReplaced();
      set({ document: doc, lastSummary: null, canUndo: false, canRedo: false, localUndoStack: [], localRedoStack: [] });
    },

    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),

    select: (ids: EntityId[]): void => runSelection({ ids, mode: 'replace' }),

    toggleSelection(id: EntityId): void {
      runSelection({ ids: [id], mode: 'toggle' });
    },

    clearSelection: (): void => runSelection({ ids: [], mode: 'replace' }),

    setRenderOrigin(origin: [number, number, number]): void {
      set({ renderOrigin: origin });
    },

    clearLastMeasure(): void {
      set({ lastMeasure: null });
    },

    setStatusMessage(message: string): void {
      set({ lastSummary: message });
    },

    hydrateLiveDocument(snapshot: LiveSnapshotEvent): void {
      const { liveEpoch, liveSeq } = get();
      if (snapshot.epoch === liveEpoch && snapshot.seq < liveSeq) return; // stale resync response
      // Offline edits = the local document differs from the last live state (also when they left no entity: everything deleted, or only
      // parameters / layers / settings changed). The undo stack only counts them.
      const changedOffline = documentHash(get().document) !== documentHash(get().liveBase);
      const offlineEdits = changedOffline ? Math.max(1, get().localUndoStack.length) : 0;
      if (offlineEdits > 0) preserveOfflineEdits(get().document, offlineEdits); // never replaced silently (FR-DSF-23)
      const adopted = reuseUnchanged(get().liveBase, snapshot.document);
      set({
        liveBase: adopted,
        liveSeq: snapshot.seq,
        liveEpoch: snapshot.epoch,
        document: withLocalSelection(reuseUnchanged(get().document, adopted), get().document.selection),
        localUndoStack: [],
        localRedoStack: [],
        ...historyFlagsOf(snapshot),
        ...(offlineEdits > 0 ? { lastSummary: KEPT_LOCAL_EDITS } : {}),
      });
      warmDocumentHash(adopted);
    },

    applyLiveCommand(event: LiveCommandEvent): boolean {
      const state = get();
      if (event.epoch === state.liveEpoch && event.seq <= state.liveSeq) return true; // already applied
      if (event.epoch !== state.liveEpoch) return false; // server restarted (or no snapshot yet)
      announceIfReplacing(event.name); // also when this client then fetches a snapshot instead
      const applied = applyLiveCommand(state.liveBase, state.liveSeq, event);
      if (!applied.ok) return false;
      set({
        liveBase: applied.document,
        liveSeq: event.seq,
        document: withLocalSelection(applied.document, state.document.selection),
        ...historyFlagsOf(event),
      });
      return true;
    },

    setLiveStatus(status: LiveStatus): void {
      const reconnected = status === 'connected' && get().sseEverConnected;
      set(status === 'connected' ? { liveStatus: status, sseEverConnected: true } : { liveStatus: status });
      // the backend may have restarted with another kernel: re-read its state (the first connect is read by main.tsx)
      if (reconnected) void refreshBackendKernelStatus();
    },
  };
});
