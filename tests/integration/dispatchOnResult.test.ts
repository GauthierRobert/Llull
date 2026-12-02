import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useStore } from '@ui/store';
import { flushPromises, resetOfflineStore } from '../helpers/storeTestHelpers';

function serverResponse(body: Record<string, unknown>, ok = true): ReturnType<typeof vi.fn> {
  return vi
    .fn()
    .mockResolvedValue({
      ok,
      status: ok ? 200 : 400,
      statusText: ok ? 'OK' : 'Bad Request',
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    });
}

describe('dispatch onResult', () => {
  beforeEach(resetOfflineStore);
  afterEach(() => vi.unstubAllGlobals());
  it('reports a local change, then a local no-op', () => {
    const onResult = vi.fn();
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0]?.[0]).toMatchObject({ changed: true, outcome: 'ok' });
    expect(onResult.mock.calls[0]?.[0].summary).toMatch(/box/i);
    onResult.mockClear();
    useStore.getState().dispatch('add_box', { size: [0, 1, 1] }, { onResult });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0]?.[0]).toMatchObject({ changed: false, outcome: 'refused' });
  });
  it('reports the server response, not a summary that landed in between', async () => {
    useStore.setState({ liveStatus: 'connected' });
    vi.stubGlobal(
      'fetch',
      serverResponse({ summary: 'Added box box-9.', affected: ['box-9'], isError: false, canUndo: true, canRedo: false }),
    );
    const onResult = vi.fn();
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    useStore.setState({ lastSummary: 'Undid last step.' });
    expect(onResult).not.toHaveBeenCalled();
    await flushPromises();
    expect(onResult).toHaveBeenCalledWith({ summary: 'Added box box-9.', changed: true, outcome: 'ok' });
  });
  it('uses the server changed flag when affected is empty (set_parameter)', async () => {
    useStore.setState({ liveStatus: 'connected' });
    vi.stubGlobal(
      'fetch',
      serverResponse({ summary: 'Set parameter width = 10.', affected: [], isError: false, changed: true, canUndo: true, canRedo: false }),
    );
    const onResult = vi.fn();
    useStore.getState().dispatch('set_parameter', { name: 'width', expression: '10' }, { onResult });
    await flushPromises();
    expect(onResult).toHaveBeenCalledWith({ summary: 'Set parameter width = 10.', changed: true, outcome: 'ok' });
  });
  it('falls back to affected ids when an older server omits changed', async () => {
    useStore.setState({ liveStatus: 'connected' });
    vi.stubGlobal('fetch', serverResponse({ summary: 'rejected', affected: ['box-1'], isError: true, canUndo: false, canRedo: false }));
    const onResult = vi.fn();
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    await flushPromises();
    expect(onResult).toHaveBeenCalledWith({ summary: 'rejected', changed: false, outcome: 'failed' });
  });
  it('reports a failed POST as unchanged', async () => {
    useStore.setState({ liveStatus: 'connected', sseEverConnected: true });
    vi.stubGlobal('fetch', serverResponse({ error: 'boom' }, false));
    const onResult = vi.fn();
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    await flushPromises();
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0]?.[0]).toMatchObject({ changed: false, outcome: 'failed' });
  });
  it('a refused query (no data) is refused, a query that answers is ok, a mutating no-op is refused', () => {
    const onResult = vi.fn();
    useStore.getState().dispatch('measure_bounding_box', { entityId: 'nope' }, { onResult });
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    const boxId = useStore.getState().document.order[0]!;
    useStore.getState().dispatch('measure_bounding_box', { entityId: boxId }, { onResult });
    useStore.getState().dispatch('delete_entities', { ids: ['nope'] }, { onResult });
    expect(onResult.mock.calls.map(([result]) => result.outcome)).toEqual(['refused', 'ok', 'ok', 'refused']);
  });
  it('a coded no-op from the backend is refused, isError is failed', async () => {
    useStore.setState({ liveStatus: 'connected' });
    vi.stubGlobal(
      'fetch',
      serverResponse({
        summary: 'nothing to do',
        affected: [],
        isError: false,
        changed: false,
        error: { code: 'X', message: 'nothing' },
        canUndo: false,
        canRedo: false,
      }),
    );
    const onResult = vi.fn();
    useStore.getState().dispatch('add_box', { size: [1, 1, 1] }, { onResult });
    await flushPromises();
    expect(onResult.mock.calls[0]?.[0]).toMatchObject({ changed: false, outcome: 'refused' });
  });
});
