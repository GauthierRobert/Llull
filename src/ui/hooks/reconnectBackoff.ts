// Exponential reconnect delay shared by the renderer's long-lived SSE connections (/live, /viewport/stream): 1 s doubling to 30 s,
// one pending retry at a time, back to 1 s once a connection opens.

import { pow } from '@lib/pow';

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30000;

export interface ReconnectBackoff {
  /** Calls `connect` after the next delay; does nothing while a retry is pending or after `dispose`. */
  schedule(): void;
  /** Connected: the next failure starts again from the base delay. */
  reset(): void;
  /** Cancels a pending retry; later `schedule` calls do nothing. */
  dispose(): void;
}

export function createReconnectBackoff(connect: () => void): ReconnectBackoff {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let disposed = false;
  return {
    schedule(): void {
      if (disposed || timer !== null) return;
      const delay = Math.min(RETRY_BASE_MS * pow(2, attempt), RETRY_MAX_MS);
      attempt += 1;
      timer = setTimeout(() => {
        timer = null;
        connect();
      }, delay);
    },
    reset(): void {
      attempt = 0;
    },
    dispose(): void {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
