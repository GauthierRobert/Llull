// What the Analysis panel shows on the model (UI-only, never a command): the open case, the "Show on model" toggle, the plotted result
// (field / load case / time / deformation / mode) and the painted-surface answer the 3D overlay and the legend read.

import { onDocumentReplaced } from '@ui/store/documentReplaced';
import { create } from 'zustand';
import type { ResultChoice } from './analysisFields';
import type { SurfaceView } from './surfaceData';

export type SurfaceFeed =
  | { readonly status: 'idle'; readonly reason: string }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly surface: SurfaceView }
  | { readonly status: 'refused'; readonly reason: string };

export type AnalysisTab = 'setup' | 'results' | 'checks' | 'studies';

interface AnalysisViewState extends ResultChoice {
  /** The open view of the case; null = follow the case (results once solved, else the set-up). */
  tab: AnalysisTab | null;
  setTab(tab: AnalysisTab): void;
  /** Case drawn on the model; null while the Analysis panel is closed. */
  analysisId: string | null;
  /** The case last open, so coming back to the panel opens it again. */
  lastAnalysisId: string | null;
  /** Cases that existed when a new one was asked for: the first case not among them opens as soon as the document holds it. */
  knownCaseIds: readonly string[] | null;
  openNewest(knownCaseIds: readonly string[]): void;
  showOnModel: boolean;
  surface: SurfaceFeed;
  /** False when the open case changed since its results: nothing of them is shown on the model. */
  resultsCurrent: boolean;
  setActive(analysisId: string | null): void;
  setShowOnModel(show: boolean): void;
  setField(field: string): void;
  setLoadCase(loadCase: string): void;
  setTime(time: string): void;
  setScale(scale: string): void;
  setMode(mode: number): void;
  setSurface(surface: SurfaceFeed): void;
}

const NO_FEED: SurfaceFeed = { status: 'idle', reason: '' };

export const useAnalysisViewStore = create<AnalysisViewState>()((set, get) => ({
  analysisId: null,
  lastAnalysisId: null,
  tab: null,
  knownCaseIds: null,
  openNewest: (knownCaseIds) => set({ knownCaseIds }),
  setTab: (tab) => set({ tab }),
  showOnModel: true,
  field: null,
  loadCase: '',
  time: '',
  scale: '',
  mode: 1,
  surface: NO_FEED,
  resultsCurrent: true,
  setActive: (analysisId) => {
    if (get().analysisId === analysisId) return;
    set({
      analysisId,
      lastAnalysisId: analysisId ?? get().lastAnalysisId,
      tab: null,
      field: null,
      loadCase: '',
      time: '',
      scale: '',
      mode: 1,
      surface: NO_FEED,
      resultsCurrent: true,
    });
  },
  setShowOnModel: (showOnModel) => set({ showOnModel }),
  setField: (field) => set({ field }),
  setLoadCase: (loadCase) => set({ loadCase }),
  setTime: (time) => set({ time }),
  setScale: (scale) => set({ scale }),
  setMode: (mode) => set({ mode }),
  setSurface: (surface) => set({ surface }),
}));

onDocumentReplaced(() => useAnalysisViewStore.setState({ lastAnalysisId: null, knownCaseIds: null }));
