// Refusals and failures from ANY surface (toolbar, keys, gizmo, 2D tools, panels, palette) stay visible: the status line keeps a
// warning / error tone until the next result, and the result toast (`PaletteResultToast`) holds them until dismissed or superseded.

import { create } from 'zustand';
import { usePaletteStore } from './paletteStore';
import type { ResultOutcome } from './resultOutcome';
import type { DispatchOptions } from './storeTypes';

interface StatusOutcome {
  /** The summary this outcome belongs to (the status line tones only while it still shows it). */
  readonly summary: string;
  readonly outcome: ResultOutcome;
}

interface ResultFeedbackState {
  status: StatusOutcome | null;
}

export const useResultFeedbackStore = create<ResultFeedbackState>()(() => ({ status: null }));

/** `options` whose `onResult` also feeds the status tone and the toast; quiet (automatic) dispatches give no feedback. */
export function withResultFeedback(name: string, options: DispatchOptions): DispatchOptions {
  if (options.quiet === true) return options;
  return {
    ...options,
    onResult: (result) => {
      useResultFeedbackStore.setState({ status: { summary: result.summary, outcome: result.outcome } });
      const palette = usePaletteStore.getState();
      if (result.outcome !== 'ok') palette.showResult({ commandName: name, summary: result.summary, outcome: result.outcome });
      else if (palette.result !== null && palette.result.outcome !== 'ok') palette.dismissResult();
      options.onResult?.(result);
    },
  };
}
