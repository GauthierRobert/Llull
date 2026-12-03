import { describe, expect, it } from 'vitest';
import { type LoadingPage, pageLoaded } from '../src/pageLoaded';

function page(loading: boolean): LoadingPage & { fire(event: 'did-finish-load' | 'did-fail-load'): void } {
  const listeners = new Map<string, Array<() => void>>();
  return {
    isLoading: () => loading,
    once(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    fire(event) {
      for (const listener of listeners.get(event) ?? []) listener();
    },
  };
}

const settled = async (promise: Promise<void>): Promise<boolean> => {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

describe('pageLoaded', () => {
  it('resolves at once for a loaded page', async () => {
    expect(await settled(pageLoaded(page(false)))).toBe(true);
  });

  it('waits for the page to finish loading, or to fail', async () => {
    for (const event of ['did-finish-load', 'did-fail-load'] as const) {
      const loading = page(true);
      const promise = pageLoaded(loading);
      expect(await settled(promise)).toBe(false);
      loading.fire(event);
      expect(await settled(promise)).toBe(true);
    }
  });
});
