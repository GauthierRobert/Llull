import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useStore } from '@ui/store';
import { useLiveDocument } from '@ui/hooks/useLiveDocument';
import { useHostStatusStore } from '@ui/store/hostStatusStore';
import { useRecoveryStore } from '@ui/store/recoveryStore';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { documentHash } from '@protocol/liveSync';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  listeners = new Map<string, (e: Event) => void>();
  addEventListener(type: string, listener: (e: Event) => void): void {
    this.listeners.set(type, listener);
  }
  close(): void {
    this.closed = true;
  }
}

function Harness(): null {
  useLiveDocument();
  return null;
}

describe('useLiveDocument', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('reconnects with exponential backoff and marks disconnected', () => {
    render(<Harness />);
    expect(FakeEventSource.instances).toHaveLength(1);
    FakeEventSource.instances[0]?.onerror?.();
    expect(useStore.getState().liveStatus).toBe('disconnected');
    expect(FakeEventSource.instances[0]?.closed).toBe(true);
    vi.advanceTimersByTime(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    FakeEventSource.instances[1]?.onerror?.();
    vi.advanceTimersByTime(1999);
    expect(FakeEventSource.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(3);
  });
  it('with a token: opens the stream with a fresh ?ticket= (never the token) on each reconnect', async () => {
    window.localStorage.setItem('llull.apiToken', 'secret-tok');
    let issued = 0;
    const fetchSpy = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ticket: `tk${++issued}` }) }));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      render(<Harness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(FakeEventSource.instances).toHaveLength(1);
      expect(FakeEventSource.instances[0]?.url).toMatch(/\/live\?ticket=tk1$/);
      expect(FakeEventSource.instances[0]?.url).not.toContain('secret-tok');
      const [, init] = fetchSpy.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
      expect(init.headers).toEqual({ Authorization: 'Bearer secret-tok' });
      FakeEventSource.instances[0]?.onerror?.();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(FakeEventSource.instances[1]?.url).toMatch(/\/live\?ticket=tk2$/);
    } finally {
      window.localStorage.clear();
    }
  });
  it('with a token: a failed ticket request marks disconnected and retries', async () => {
    window.localStorage.setItem('llull.apiToken', 'secret-tok');
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }));
    try {
      render(<Harness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(FakeEventSource.instances).toHaveLength(0);
      expect(useStore.getState().liveStatus).toBe('disconnected');
    } finally {
      window.localStorage.clear();
    }
  });
  it('stops retrying after unmount', () => {
    const { unmount } = render(<Harness />);
    FakeEventSource.instances[0]?.onerror?.();
    unmount();
    vi.advanceTimersByTime(60000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
  it('coalesces resyncs: one snapshot fetch in flight, one follow-up for failures meanwhile', async () => {
    vi.useRealTimers();
    const resolvers: (() => void)[] = [];
    const snapshot = { epoch: 'e', seq: 1, stateHash: 'h', document: useStore.getState().document };
    const fetchSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve({ ok: true, json: () => Promise.resolve(snapshot) }));
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    render(<Harness />);
    const listener = FakeEventSource.instances[0]?.listeners.get('command');
    const gapEvent = { data: JSON.stringify({ epoch: 'e', seq: 9, name: 'x', params: {}, stateHash: 'h' }) };
    act(() => {
      listener?.(gapEvent as MessageEvent);
      listener?.(gapEvent as MessageEvent);
      listener?.(gapEvent as MessageEvent);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolvers[0]?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
  it('after 3 consecutive failed resyncs the view is out of sync; a good resync clears it (TR-INT-16)', async () => {
    vi.useRealTimers();
    let failing = true;
    const snapshot = { epoch: 'e', seq: 1, stateHash: 'h', document: useStore.getState().document };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => (failing ? Promise.reject(new Error('offline')) : Promise.resolve({ ok: true, json: () => Promise.resolve(snapshot) }))),
    );
    render(<Harness />);
    const listener = FakeEventSource.instances[0]?.listeners.get('command');
    const gapEvent = { data: JSON.stringify({ epoch: 'e', seq: 9, name: 'x', params: {}, stateHash: 'h' }) };
    const settle = async (): Promise<void> => {
      await act(async () => {
        for (let i = 0; i < 8; i += 1) await Promise.resolve();
      });
    };
    for (let i = 0; i < 2; i += 1) {
      act(() => void listener?.(gapEvent as MessageEvent));
      await settle();
    }
    expect(useHostStatusStore.getState().outOfSync).toBe(false);
    act(() => void listener?.(gapEvent as MessageEvent));
    await settle();
    expect(useHostStatusStore.getState().outOfSync).toBe(true);
    failing = false;
    act(() => void listener?.(gapEvent as MessageEvent));
    await settle();
    expect(useHostStatusStore.getState().outOfSync).toBe(false);
  });
  it('a snapshotOnly command is not re-run: the hook fetches the snapshot the host produced (review P2-7)', async () => {
    vi.useRealTimers();
    const empty = createEmptyDocument();
    const boxed = execute(empty, 'add_box', { size: [1, 1, 1] }).document;
    const hostDocument = execute(empty, 'add_sphere', { radius: 1 }).document;
    const snapshot = { epoch: 'p27', seq: 1, stateHash: documentHash(hostDocument), document: hostDocument };
    const fetchSpy = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(snapshot) }));
    vi.stubGlobal('fetch', fetchSpy);
    render(<Harness />);
    const source = FakeEventSource.instances[0];
    act(() =>
      source?.listeners.get('snapshot')?.({
        data: JSON.stringify({ epoch: 'p27', seq: 0, stateHash: documentHash(empty), document: empty }),
      } as MessageEvent),
    );
    // The re-run would match this hash (and adopt the box) if the flag were ignored.
    const command = {
      epoch: 'p27',
      seq: 1,
      name: 'add_box',
      params: { size: [1, 1, 1] },
      stateHash: documentHash(boxed),
      snapshotOnly: true,
    };
    act(() => source?.listeners.get('command')?.({ data: JSON.stringify(command) } as MessageEvent));
    await act(async () => {
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(useStore.getState().liveSeq).toBe(1);
    expect(useStore.getState().document.order).toEqual(hostDocument.order);
  });
  it('shows an autosave failure announced by the backend and clears it on the next stream', () => {
    render(<Harness />);
    const status = FakeEventSource.instances[0]?.listeners.get('status');
    act(() => {
      status?.({ data: JSON.stringify({ epoch: 'e', autosave: { ok: false, code: 'DSF_SAVE_IO', message: 'x' } }) } as MessageEvent);
    });
    expect(useHostStatusStore.getState().autosave).toMatchObject({ ok: false, code: 'DSF_SAVE_IO' });
    act(() => FakeEventSource.instances[0]?.onopen?.());
    expect(useHostStatusStore.getState().autosave).toEqual({ ok: true });
  });
  it('keeps the file the backend says the document belongs to, and forgets it on a snapshot of a backend without one (review 7)', () => {
    render(<Harness />);
    const source = FakeEventSource.instances[0];
    act(() => source?.listeners.get('document')?.({ data: JSON.stringify({ epoch: 'e', path: 'C:/w/A.llull' }) } as MessageEvent));
    expect(useRecoveryStore.getState().documentPath).toBe('C:/w/A.llull');
    const snapshot = { epoch: 'e2', seq: 0, stateHash: 'h', document: useStore.getState().document };
    act(() => source?.listeners.get('snapshot')?.({ data: JSON.stringify(snapshot) } as MessageEvent));
    expect(useRecoveryStore.getState().documentPath).toBeNull();
    act(() => source?.listeners.get('document')?.({ data: 'not json' } as MessageEvent)); // ignored
    expect(useRecoveryStore.getState().documentPath).toBeNull();
  });
});
