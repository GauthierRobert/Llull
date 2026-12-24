/**
 * Live events in arrival order, with one way to let the window paint first: `afterPaint` defers a handler until after the next frame (the
 * loading screen of a large snapshot is on screen before the parse and the scene build block the main thread) and holds every event that
 * arrives meanwhile, so a `command` or `document` event never overtakes the snapshot it follows.
 */

export interface LiveEventGate {
  /** Run now, or after the deferred handlers ahead of it. */
  run(handler: () => void): void;
  /** Run after the next paint; later events wait for it. */
  afterPaint(handler: () => void): void;
  /** Drop what is still queued (the stream closed). */
  dispose(): void;
}

/** A minimised or covered window presents no frame: never hold the live document back longer than this. */
const NO_PAINT_MS = 250;

/** After the next frame has been presented: a rAF callback runs before that paint, a task posted from it runs after. */
function nextPaint(task: () => void): void {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    task();
  };
  requestAnimationFrame(() => setTimeout(once, 0));
  setTimeout(once, NO_PAINT_MS);
}

export function createLiveEventGate(schedule: (task: () => void) => void = nextPaint): LiveEventGate {
  const queue: Array<{ readonly handler: () => void; readonly deferred: boolean }> = [];
  let waiting = false;
  let disposed = false;
  const drain = (): void => {
    while (!waiting && !disposed && queue.length > 0) {
      const next = queue.shift() as { readonly handler: () => void; readonly deferred: boolean };
      if (!next.deferred) {
        next.handler();
        continue;
      }
      waiting = true;
      schedule(() => {
        waiting = false;
        if (disposed) return;
        next.handler();
        drain();
      });
    }
  };
  return {
    run(handler) {
      queue.push({ handler, deferred: false });
      drain();
    },
    afterPaint(handler) {
      queue.push({ handler, deferred: true });
      drain();
    },
    dispose() {
      disposed = true;
      queue.length = 0;
    },
  };
}
