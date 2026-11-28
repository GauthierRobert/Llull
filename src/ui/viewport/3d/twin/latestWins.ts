// Runs an async job for the newest request only: while one is in flight, further requests keep just the latest argument and run once
// the job settles (scrubbing at 60 Hz therefore never queues requests). Pure, no React.

export interface LatestWins<Arg> {
  request(arg: Arg): void;
  /** Drops the pending request; the in-flight job's result is the caller's to ignore. */
  cancel(): void;
}

export function latestWins<Arg>(job: (arg: Arg) => Promise<void>): LatestWins<Arg> {
  let running = false;
  let pending: { readonly arg: Arg } | null = null;
  const drain = async (first: Arg): Promise<void> => {
    running = true;
    let next: { readonly arg: Arg } | null = { arg: first };
    while (next !== null) {
      pending = null;
      try {
        await job(next.arg);
      } catch {
        // a failed poll is reported by the job itself; the loop moves on to the newest request
      }
      next = pending;
    }
    running = false;
  };
  return {
    request(arg) {
      if (running) pending = { arg };
      else void drain(arg);
    },
    cancel() {
      pending = null;
    },
  };
}
