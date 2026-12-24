/** A first-come limit on heavy runs whose waiting callers can leave at once: more solvers than cores make every one of them slower, or run out of memory. */

export interface RunSlots {
  /** Waits for a slot (`onWait` is called if none is free), then runs `task`; null when `signal` aborted while waiting: nothing ran. */
  run<T>(signal: AbortSignal | undefined, onWait: () => void, task: () => Promise<T>): Promise<T | null>;
}

export function runSlots(limit: number): RunSlots {
  let active = 0;
  const waiting: (() => void)[] = [];

  /** Resolves true with a slot held, false when the caller left. */
  const acquire = (signal: AbortSignal | undefined, onWait: () => void): Promise<boolean> => {
    if (signal?.aborted === true) return Promise.resolve(false);
    if (active < limit) {
      active++;
      return Promise.resolve(true);
    }
    onWait();
    return new Promise((resolve) => {
      const leave = (): void => {
        waiting.splice(waiting.indexOf(enter), 1);
        resolve(false);
      };
      const enter = (): void => {
        signal?.removeEventListener('abort', leave);
        resolve(true); // the slot passes from the run that ended: `active` is unchanged
      };
      waiting.push(enter);
      signal?.addEventListener('abort', leave, { once: true });
    });
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) active--;
    else next();
  };

  return {
    run: async (signal, onWait, task) => {
      if (!(await acquire(signal, onWait))) return null;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}
