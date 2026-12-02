import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReconnectBackoff } from '@ui/hooks/reconnectBackoff';

describe('createReconnectBackoff (the /live and /viewport/stream reconnect delay)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('doubles from 1 s up to 30 s, one pending retry at a time, and restarts at 1 s after reset', () => {
    const connect = vi.fn();
    const backoff = createReconnectBackoff(connect);
    const delays: number[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      backoff.schedule();
      backoff.schedule(); // ignored: one already pending
      const before = connect.mock.calls.length;
      let waited = 0;
      while (connect.mock.calls.length === before) {
        vi.advanceTimersByTime(500);
        waited += 500;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    backoff.reset();
    backoff.schedule();
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(8);
  });

  it('dispose cancels the pending retry and ignores later schedules', () => {
    const connect = vi.fn();
    const backoff = createReconnectBackoff(connect);
    backoff.schedule();
    backoff.dispose();
    backoff.schedule();
    vi.advanceTimersByTime(60000);
    expect(connect).not.toHaveBeenCalled();
  });
});
