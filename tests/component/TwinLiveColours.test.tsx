import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { execute } from '@core/commands/registry';
import { useStore } from '@ui/store';
import { useTintStore } from '@ui/store/tintStore';
import { useTwinPlaybackStore } from '@ui/store/twinPlaybackStore';
import { DataPanel } from '@ui/panels/twin/DataPanel';
import { LiveColourSync } from '@ui/viewport/3d/twin/LiveColourSync';
import { resetStore } from '../helpers/componentEntities';
import { MINUTE, T0, colouredScenario } from '../helpers/twinScenario';
import { withSeries } from '../helpers/memoryTimeSeries';

const scenarioRef = vi.hoisted(() => ({ run: null as null | ((params: Record<string, unknown>) => unknown) }));
const hostQuery = vi.hoisted(() => vi.fn());

vi.mock('@ui/panels/analysis/useHostQuery', () => ({ runHostQuery: hostQuery }));

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('LiveColourSync: render-only live colours', () => {
  beforeEach(() => {
    resetStore();
    const { doc, ctx } = colouredScenario();
    useStore.setState({ document: doc, liveStatus: 'connected' });
    scenarioRef.run = (params) => execute(useStore.getState().document, 'sample_live_values', params, ctx);
    hostQuery.mockReset();
    hostQuery.mockImplementation((_command: string, params: Record<string, unknown>) => {
      const result = (scenarioRef.run as (p: Record<string, unknown>) => ReturnType<typeof execute>)(params);
      return Promise.resolve({ data: result.data, summary: result.summary, isError: result.rejected === true });
    });
  });
  afterEach(() => vi.useRealTimers());

  it('tints the bound entities from the latest samples and never touches the document', async () => {
    const before = useStore.getState().document;
    render(<LiveColourSync />);
    await flush();
    expect(hostQuery).toHaveBeenCalledWith('sample_live_values', {});
    const { tints } = useTintStore.getState();
    expect([...tints.keys()].sort()).toEqual(
      Object.values(before.twin!.bindings)
        .flatMap((b) => b.entityIds)
        .sort(),
    );
    expect([...tints.values()].every((colour) => /^#[0-9a-f]{6}$/.test(colour))).toBe(true);
    expect(useStore.getState().document).toBe(before);
  });

  it('polls at 1 Hz in live mode', async () => {
    vi.useFakeTimers();
    render(<LiveColourSync />);
    await flush();
    expect(hostQuery).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(hostQuery).toHaveBeenCalledTimes(4);
  });

  it('samples at the scrub head in replay mode: `at` follows the head, no polling timer, no dispatch', async () => {
    vi.useFakeTimers();
    const doc = useStore.getState().document;
    useStore.setState({
      document: { ...doc, twin: { ...doc.twin!, playback: { fromMs: T0, toMs: T0 + 2 * MINUTE, atMs: T0, speed: 1 } } },
    });
    const dispatch = vi.fn();
    useStore.setState({ dispatch } as unknown as Parameters<typeof useStore.setState>[0]);
    render(<LiveColourSync />);
    await flush();
    expect(hostQuery).toHaveBeenLastCalledWith('sample_live_values', { at: T0 });
    for (const ms of [T0 + 20_000, T0 + 60_000]) {
      act(() => useTwinPlaybackStore.getState().setHeadMs(ms));
      await flush();
      expect(hostQuery).toHaveBeenLastCalledWith('sample_live_values', { at: ms });
    }
    const calls = hostQuery.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(hostQuery.mock.calls.length).toBe(calls);
    expect(dispatch).not.toHaveBeenCalled();
    // at 10:01 temp_a = 20 -> a colour between the blue and red ends; the entity of temp_a is painted
    expect(useTintStore.getState().liveTints.size).toBeGreaterThan(0);
  });

  it('does not poll while disconnected', async () => {
    useStore.setState({ liveStatus: 'disconnected' });
    render(<LiveColourSync />);
    await flush();
    expect(hostQuery).not.toHaveBeenCalled();
  });

  it('shows the sample status in the panel and clears the tints once the map is removed', async () => {
    render(
      <>
        <LiveColourSync />
        <DataPanel />
      </>,
    );
    await flush();
    expect(screen.getByTestId('twin-sample-status').textContent).toMatch(/bound entit/);
    const doc = useStore.getState().document;
    const cleared = execute(doc, 'clear_live_colours', { deleteMaps: true }, withSeries(null)).document;
    act(() => useStore.setState({ document: cleared }));
    await flush();
    expect(useTintStore.getState().liveTints.size).toBe(0);
  });
});
