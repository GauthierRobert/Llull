/**
 * Live progress of a host tool run over `POST /exchange` (cfd_solve): each structured `JobEvent` of the native job becomes a `/live` `progress` event
 * (`@protocol/liveSync`), and `ended` follows when the tool settles. The same channel as a command waiting for a mesh job (`liveRoutes.ts`): the
 * Flow panel and the status bar read it; nothing here touches the document, the command log or the state hash.
 */

import type { LiveProgressReport } from '@protocol/liveSync';
import { publishLiveProgress } from './liveDocument';
import type { JobEvent } from '../native/jobEvent';

/** Named floor: the share of the step limit done before the time left is guessed (the first samples say nothing). */
const MIN_FRACTION_FOR_ETA = 0.02;
/** Named floor: the live channel carries at most one progress event per this many milliseconds per tool call. */
const MIN_INTERVAL_MS = 200;
let exchangeJobCounter = 0;

export interface ExchangeProgress {
  readonly onJobEvent: (event: JobEvent) => void;
  /** Tells the subscribers the tool settled (a no-op when the tool reported nothing). */
  readonly settle: () => void;
}

export function createExchangeProgress(
  command: string,
  publish: (report: LiveProgressReport) => void = publishLiveProgress,
  now: () => number = Date.now,
): ExchangeProgress {
  const who = { command, jobId: `exchange-${(exchangeJobCounter += 1)}` };
  const startedAt = now();
  let reported = false;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let pending: LiveProgressReport | null = null;
  const send = (report: LiveProgressReport): void => {
    pending = null;
    lastSentAt = now();
    publish(report);
  };
  return {
    onJobEvent(event) {
      reported = true;
      const elapsedMs = Math.max(0, now() - startedAt);
      const fraction = event.total > 0 ? Math.min(1, event.step / event.total) : null;
      const report: LiveProgressReport = {
        ...who,
        state: 'running',
        op: event.op,
        stage: event.stage,
        message: event.message,
        fraction,
        elapsedMs,
        // An upper bound: a solve usually settles before its step limit.
        etaMs:
          fraction !== null && fraction >= MIN_FRACTION_FOR_ETA && fraction < 1
            ? Math.round((elapsedMs * (1 - fraction)) / fraction)
            : null,
        heartbeat: false,
        subject: event.subject,
        step: event.step,
        total: event.total,
        values: event.values,
      };
      // At most one event per MIN_INTERVAL_MS; a sample inside the window replaces the pending one and goes out at the next window or at settle.
      if (now() - lastSentAt >= MIN_INTERVAL_MS) send(report);
      else pending = report;
    },
    settle() {
      if (pending !== null) send(pending);
      if (reported) publish({ ...who, state: 'ended' });
    },
  };
}
