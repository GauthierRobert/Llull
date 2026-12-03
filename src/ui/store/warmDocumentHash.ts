// Computes the live-sync hash of a freshly adopted document in idle slices (`documentHashSteps`), so the first edit after opening a big
// plant re-hashes only what it changed instead of the whole 70 MB document on the main thread (2.8 s). A newer document cancels the
// warm-up of the previous one.

import { documentHashSteps } from '@protocol/liveSync';
import type { CadDocument } from '@core/model/types';

/** Milliseconds of hashing per idle slice. */
const SLICE_MS = 8;

type Schedule = (task: () => void) => void;

const idle: Schedule = (task) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => task(), { timeout: 500 });
  else setTimeout(task, 16);
};

let current: object | null = null;

/** Hashes `doc` a slice at a time until done or until another document is warmed. */
export function warmDocumentHash(doc: CadDocument, schedule: Schedule = idle): void {
  const token = {};
  current = token;
  const steps = documentHashSteps(doc);
  const slice = (): void => {
    if (current !== token) return;
    const until = performance.now() + SLICE_MS;
    while (performance.now() < until) {
      if (steps.next().done === true) {
        if (current === token) current = null;
        return;
      }
    }
    schedule(slice);
  };
  schedule(slice);
}
