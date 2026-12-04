// Render-only digital-twin playback state (RV-M7): the scrub head and play state live here, never in the document, so dragging the
// scrubber dispatches nothing. The document's `twin.playback` is only committed once, when a scrub ends.

import { create } from 'zustand';
import type { SampleRow } from '@ui/panels/twin/liveTints';

/** Outcome of the latest sample_live_values poll, for the Data panel status line. */
interface SampleStatus {
  readonly summary: string;
  readonly isError: boolean;
  /** The bound entities' readings of that poll (empty when it failed): the Data panel lists them. */
  readonly rows: readonly SampleRow[];
}

interface TwinPlaybackState {
  /** Replay head in epoch ms; null = follow `twin.playback.atMs`. */
  headMs: number | null;
  playing: boolean;
  sampleStatus: SampleStatus | null;
  setHeadMs(headMs: number | null): void;
  setPlaying(playing: boolean): void;
  setSampleStatus(status: SampleStatus | null): void;
}

export const useTwinPlaybackStore = create<TwinPlaybackState>()((set) => ({
  headMs: null,
  playing: false,
  sampleStatus: null,
  setHeadMs: (headMs) => set({ headMs }),
  setPlaying: (playing) => set({ playing }),
  setSampleStatus: (sampleStatus) => set({ sampleStatus }),
}));
