import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useStore } from '@ui/store';
import { useTwinPlaybackStore } from '@ui/store/twinPlaybackStore';
import { DataPanel } from '@ui/panels/twin/DataPanel';
import { resetStore } from '../helpers/componentEntities';
import { spyDispatch } from '../helpers/storeTestHelpers';
import { MINUTE, T0, WIDE_CSV, colouredScenario, scenario } from '../helpers/twinScenario';

function chooseFile(input: HTMLElement, name: string, text: string): void {
  Object.defineProperty(input, 'files', { value: [new File([text], name, { type: 'text/csv' })], configurable: true });
  fireEvent.change(input);
}

describe('DataPanel: sources', () => {
  beforeEach(resetStore);

  it('shows the empty state and the bind controls', () => {
    render(<DataPanel />);
    expect(screen.getByText('No data sources.')).toBeDefined();
    expect(screen.getByLabelText('Bind a data file')).toBeDefined();
    expect(screen.getByRole('form', { name: 'Bind a local broker' })).toBeDefined();
  });

  it('binds a chosen file with its text, stem name and format', async () => {
    const dispatch = spyDispatch();
    render(<DataPanel />);
    chooseFile(screen.getByLabelText('Bind a data file'), 'plant.csv', WIDE_CSV);
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith('bind_data_source', {
        kind: 'file',
        name: 'plant',
        format: 'csv',
        text: WIDE_CSV,
        path: 'plant.csv',
      }),
    );
  });

  it('binds a local broker with host, port and topics', () => {
    const dispatch = spyDispatch();
    render(<DataPanel />);
    const form = screen.getByRole('form', { name: 'Bind a local broker' });
    expect(within(form).getByRole('button', { name: 'Bind broker' })).toHaveProperty('disabled', true);
    fireEvent.change(within(form).getByLabelText('Topics'), { target: { value: 'plant/+/temp, plant/line1/#' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Bind broker' }));
    expect(dispatch).toHaveBeenCalledWith('bind_data_source', {
      kind: 'broker',
      broker: { host: 'localhost', port: 1883, topics: ['plant/+/temp', 'plant/line1/#'], payload: 'json' },
    });
  });

  it('lists a source with its tags and ranges, and a broker source offers Snapshot live data', () => {
    const { doc } = scenario();
    useStore.setState({ document: doc });
    const dispatch = spyDispatch();
    render(<DataPanel />);
    const row = screen.getByTestId('twin-source-src');
    expect(within(row).getByText(/temp_a \(10 \.\. 30, 3 samples\)/)).toBeDefined();
    expect(within(row).queryByText('Snapshot live data')).toBeNull();
    const withBroker = {
      ...doc,
      twin: {
        ...doc.twin!,
        sources: {
          ...doc.twin!.sources,
          live: {
            id: 'live',
            name: 'Line 1',
            kind: 'broker' as const,
            format: 'jsonl' as const,
            columns: { time: 'time' },
            broker: { host: 'localhost' as const, port: 1883, topics: ['a/#'], payload: 'json' as const },
            batches: [],
            tags: [],
          },
        },
      },
    };
    act(() => useStore.setState({ document: withBroker }));
    fireEvent.click(screen.getByLabelText('Snapshot live data of Line 1'));
    expect(dispatch).toHaveBeenCalledWith('snapshot_live_data', { id: 'live' });
    fireEvent.click(screen.getByLabelText('Remove data source Line 1'));
    expect(dispatch).toHaveBeenCalledWith('remove_data_source', { id: 'live' });
  });
});

describe('DataPanel: bindings and colours', () => {
  beforeEach(resetStore);

  it('binds the chosen tag to the selection, with scale and offset', () => {
    const { doc, boxes } = scenario();
    useStore.setState({ document: { ...doc, selection: [boxes[0]] } });
    const dispatch = spyDispatch();
    render(<DataPanel />);
    const form = screen.getByRole('form', { name: 'Bind a tag to the selection' });
    fireEvent.change(within(form).getByLabelText('Tag'), { target: { value: 'src\u0000temp_b' } });
    fireEvent.change(within(form).getByLabelText('Scale'), { target: { value: '2' } });
    fireEvent.click(within(form).getByRole('button', { name: /Bind to selected/ }));
    expect(dispatch).toHaveBeenCalledWith('set_tag_binding', { sourceId: 'src', tag: 'temp_b', entityIds: [boxes[0]], scale: 2 });
  });

  it('refuses to bind with an empty selection', () => {
    const { doc } = scenario();
    useStore.setState({ document: doc });
    render(<DataPanel />);
    expect(screen.getByRole('button', { name: /Bind to selected/ })).toHaveProperty('disabled', true);
  });

  it('applies a preset colour map over the suggested range and removes a binding', () => {
    const { doc } = colouredScenario();
    useStore.setState({ document: doc });
    const dispatch = spyDispatch();
    render(<DataPanel />);
    const form = screen.getByRole('form', { name: 'Live colour map' });
    fireEvent.change(within(form).getByLabelText('Colour preset'), { target: { value: 'thermal' } });
    fireEvent.change(within(form).getByLabelText('Stale after (s)'), { target: { value: '30' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Apply colours' }));
    expect(dispatch).toHaveBeenCalledWith('colour_by_live_value', { preset: 'thermal', min: 10, max: 200, staleAfterS: 30 });
    fireEvent.click(within(form).getByRole('button', { name: 'Clear colours' }));
    expect(dispatch).toHaveBeenCalledWith('clear_live_colours', {});
    fireEvent.click(screen.getByLabelText('Remove binding b_temp_a'));
    expect(dispatch).toHaveBeenCalledWith('remove_tag_binding', { id: 'b_temp_a' });
  });

  it('draws the legend of the active map: its range, name and stop colours', () => {
    const { doc } = colouredScenario();
    useStore.setState({ document: doc });
    render(<DataPanel />);
    const legend = screen.getByRole('figure', { name: 'Legend of map' });
    expect(within(legend).getByText('0')).toBeDefined();
    expect(within(legend).getByText('100')).toBeDefined();
    const bar = screen.getByTestId('twin-legend-bar');
    expect(bar.style.background).toContain('linear-gradient');
    expect(bar.style.background).toContain('rgb(0, 0, 255)');
    expect(bar.style.background).toContain('rgb(255, 0, 0)');
  });
});

describe('DataPanel: live / replay and the scrubber', () => {
  beforeEach(resetStore);

  it('enters replay over the data range and leaves it again', () => {
    const { doc } = colouredScenario();
    useStore.setState({ document: doc });
    const dispatch = spyDispatch();
    render(<DataPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
    expect(dispatch).toHaveBeenCalledWith('replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0, speed: 1 });
    expect(useTwinPlaybackStore.getState().headMs).toBe(T0);
    const playback = { fromMs: T0, toMs: T0 + 2 * MINUTE, atMs: T0, speed: 1 };
    act(() => useStore.setState({ document: { ...doc, twin: { ...doc.twin!, playback } } }));
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(dispatch).toHaveBeenCalledWith('clear_replay', {});
    expect(useTwinPlaybackStore.getState().headMs).toBeNull();
  });

  it('scrubbing moves the UI head without any command; releasing commits one replay_time_range', () => {
    const { doc } = colouredScenario();
    const replaying = { ...doc, twin: { ...doc.twin!, playback: { fromMs: T0, toMs: T0 + 2 * MINUTE, atMs: T0, speed: 1 } } };
    useStore.setState({ document: replaying });
    const dispatch = spyDispatch();
    render(<DataPanel />);
    const slider = screen.getByLabelText('Replay head');
    for (const ms of [T0 + 10_000, T0 + 40_000, T0 + 61_000]) fireEvent.change(slider, { target: { value: String(ms) } });
    expect(useTwinPlaybackStore.getState().headMs).toBe(T0 + 61_000);
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Replay time').textContent).toBe('2026-11-28T10:01:01.000Z');
    fireEvent.pointerUp(slider);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 + 61_000, speed: 1 });
  });
});

describe('DataPanel: set-up strip and readings', () => {
  beforeEach(resetStore);

  it('marks each set-up step and points at the first one left to do', () => {
    const { doc } = scenario();
    useStore.setState({ document: doc });
    render(<DataPanel />);
    expect(screen.getByTestId('workflow-step-sources').getAttribute('aria-label')).toBe('Step 1, Sources: 1 source');
    expect(screen.getByTestId('workflow-step-bindings').getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('workflow-step-colours').getAttribute('aria-label')).toContain('to do');
    expect(screen.getByTestId('workflow-step-time').getAttribute('aria-label')).toContain('Live');
    expect(screen.getByTestId('twin-mode-chip').textContent).toBe('Live');
    expect(screen.queryByTestId('twin-readings')).toBeNull();
  });

  it('lists the latest readings highest first on the colour scale, and a row selects its entity', () => {
    const { doc, boxes } = colouredScenario();
    useStore.setState({ document: doc });
    useTwinPlaybackStore.setState({
      sampleStatus: {
        summary: 'Sampled 2 bindings',
        isError: false,
        rows: [
          { entityId: boxes[0], tag: 'temp_a', value: 30, stale: false, colour: '#4c00b3' },
          { entityId: boxes[1], tag: 'temp_b', value: 150, stale: true, colour: '#808080' },
        ],
      },
    });
    render(<DataPanel />);
    expect(screen.queryByRole('button', { current: 'step' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Readings, highest first' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([`twin-reading-${boxes[1]}`, `twin-reading-${boxes[0]}`]);
    expect(screen.getByTestId(`twin-reading-value-${boxes[0]}`).textContent).toBe('30');
    expect(rows[0]?.textContent).toContain('stale');
    expect((rows[1]?.querySelector('.twin-reading__mark') as HTMLElement).style.left).toBe('30%');
    expect(screen.getByTestId('kpi-twin-max').textContent).toContain('150');
    expect(screen.getByTestId('kpi-twin-stale').textContent).toContain('1');
    fireEvent.click(rows[1] as HTMLElement);
    expect(useStore.getState().document.selection).toEqual([boxes[0]]);
  });

  it('says where readings come from before the first poll', () => {
    useStore.setState({ document: colouredScenario().doc });
    render(<DataPanel />);
    expect(within(screen.getByTestId('twin-readings')).getByText('No readings yet.')).toBeDefined();
  });
});
