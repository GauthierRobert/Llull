import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { useStore, useToolStore } from '@ui/store';
import { useDrawTool } from '@ui/viewport/2d/useDrawTool';
import { chainReadout } from '@ui/viewport/2d/measureChain';
import { MeasureChainHud } from '@ui/viewport/2d/MeasureChainHud';
import { MeasurementsSection } from '@ui/panels/MeasurementsSection';
import { DRAW_TOOLS } from '@ui/components/toolbar/drawTools';

beforeEach(() => {
  useStore.setState({ document: createEmptyDocument() });
  useToolStore.setState({ drawTool: 'none' });
});

describe('continuous measure tool (2D)', () => {
  it('is offered with the draw tools and accumulates picks until Esc, dispatching nothing', () => {
    const dispatch = vi.fn();
    useStore.setState({ dispatch });
    expect(DRAW_TOOLS.some((spec) => spec.tool === 'measure')).toBe(true);
    const { result } = renderHook(() => useDrawTool());
    act(() => result.current.setActiveTool('measure'));
    act(() => result.current.handleClick([0, 0]));
    act(() => result.current.handleClick([3, 4]));
    act(() => result.current.handleClick([3, 8]));
    expect(result.current.collectedPoints).toHaveLength(3);
    act(() => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(result.current.collectedPoints).toHaveLength(0);
    expect(result.current.activeTool).toBe('measure');
    act(() => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(result.current.activeTool).toBe('none');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reads segments, running total and the vertex angle through the shared evaluator', () => {
    const readout = chainReadout(createEmptyDocument(), [
      [0, 0],
      [3, 4],
      [3, 4],
      [3, 8],
    ]);
    expect(readout.segments).toEqual([5, 4]);
    expect(readout.total).toBe(9);
    expect(readout.angle).toBeCloseTo((Math.acos(-0.8) * 180) / Math.PI, 9);
    expect(readout.keepDistance?.refs).toEqual([{ point: [3, 4, 0] }, { point: [3, 8, 0] }]);
    expect(chainReadout(createEmptyDocument(), [[1, 1]])).toMatchObject({
      segments: [],
      total: 0,
      angle: null,
      keepDistance: null,
      keepAngle: null,
    });
  });

  it('shows the live values and Keep dispatches add_measurement for the last segment and the angle', () => {
    const dispatch = vi.fn();
    useStore.setState({ dispatch });
    const { rerender } = render(<MeasureChainHud points={[]} />);
    expect(screen.getByText('Pick a first point.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Keep distance' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(
      <MeasureChainHud
        points={[
          [0, 0],
          [3, 4],
          [3, 8],
        ]}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Total: 9.000 mm');
    fireEvent.click(screen.getByRole('button', { name: 'Keep distance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep angle' }));
    expect(dispatch.mock.calls.map(([name, params]) => [name, (params as { kind: string }).kind])).toEqual([
      ['add_measurement', 'distance'],
      ['add_measurement', 'angle'],
    ]);
  });
});

describe('Measurements panel section', () => {
  it('renders nothing without measurements', () => {
    const { container } = render(<MeasurementsSection />);
    expect(container.textContent).toBe('');
  });

  it('lists stored measurements with live values, flags dangling ones and deletes by dispatch', () => {
    let doc = execute(createEmptyDocument(), 'add_box', { size: [2, 2, 2], position: [0, 0, 0] }).document;
    doc = execute(doc, 'add_box', { size: [2, 2, 2], position: [10, 0, 0] }).document;
    const [a, b] = doc.order as [string, string];
    const added = execute(doc, 'add_measurement', { kind: 'distance', refs: [{ entityId: a }, { entityId: b }], label: 'span' });
    const id = (added.data as { measurementId: string }).measurementId;
    const dispatch = vi.fn();
    useStore.setState({ dispatch, document: added.document });
    const view = render(<MeasurementsSection />);
    expect(screen.getByText('span')).toBeTruthy();
    expect(screen.getByText('10.000 mm')).toBeTruthy();
    const moved = execute(added.document, 'move_entities', { ids: [b], delta: [5, 0, 0] }).document;
    act(() => useStore.setState({ document: moved }));
    expect(screen.getByText('15.000 mm')).toBeTruthy();
    const gone = execute(moved, 'delete_entities', { ids: [b] }).document;
    act(() => useStore.setState({ document: gone }));
    expect(screen.getByText('dangling')).toBeTruthy();
    expect(view.container.querySelector('[data-status="dangling"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete measurement span' }));
    expect(dispatch).toHaveBeenCalledWith('delete_measurement', { ids: [id] });
  });
});
