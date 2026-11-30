import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useStore, useToolStore } from '@ui/store';
import { useModifyTool } from '../../src/ui/viewport/2d/useModifyTool';
import { resetStore } from '../helpers/componentEntities';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';

const enter = (): void => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const escape = (): void => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

describe('useModifyTool multi-pick', () => {
  const dispatch = vi.fn();
  beforeEach(() => {
    useToolStore.setState({ viewMode: '2d', drawTool: 'none', modifyTool: 'none' });
    resetStore();
    dispatch.mockReset();
    useStore.setState({ dispatch });
  });

  it('trim: Shift-click adds targets, a plain click ends the list, the boundary click dispatches ids', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('trim'));
    act(() => result.current.handleEntityPick('a', [0, 0], undefined, true));
    expect(result.current.phase).toBe('pick-entity');
    act(() => result.current.handleEntityPick('b', [0, 0], undefined, true));
    act(() => result.current.handleEntityPick('c', [0, 0]));
    expect(result.current.phase).toBe('pick-boundary');
    expect(result.current.pickedEntityIds).toEqual(['a', 'b', 'c']);
    act(() => result.current.handleEntityPick('b', [0, 0]));
    expect(dispatch).not.toHaveBeenCalled();
    act(() => result.current.handleEntityPick('wall', [0, 0]));
    expect(dispatch).toHaveBeenCalledWith('trim', { boundaryId: 'wall', ids: ['a', 'b', 'c'] });
    expect(result.current.phase).toBe('pick-entity');
    expect(result.current.pickedEntityIds).toEqual([]);
  });

  it('extend: a single plain pick still dispatches id; Enter ends a Shift-picked list', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('extend'));
    act(() => result.current.handleEntityPick('a', [0, 0]));
    act(() => result.current.handleEntityPick('wall', [0, 0]));
    expect(dispatch).toHaveBeenLastCalledWith('extend', { boundaryId: 'wall', id: 'a' });
    act(() => result.current.handleEntityPick('a', [0, 0], undefined, true));
    act(() => result.current.handleEntityPick('a', [0, 0], undefined, true));
    expect(result.current.pickedEntityIds).toEqual(['a']);
    act(enter);
    expect(result.current.phase).toBe('pick-boundary');
  });

  it('Enter with nothing picked changes nothing; Esc clears picks before disarming', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('trim'));
    act(enter);
    expect(result.current.phase).toBe('pick-entity');
    act(() => result.current.handleEntityPick('a', [0, 0], undefined, true));
    act(escape);
    expect(result.current.pickedEntityIds).toEqual([]);
    expect(result.current.activeTool).toBe('trim');
  });

  it('offset: antiparallel lines picked on the same physical side get opposite signed distances', () => {
    const a = execute(createEmptyDocument(), 'draw_polyline', {
      points: [
        [0, 0],
        [10, 0],
      ],
    });
    const b = execute(a.document, 'draw_polyline', {
      points: [
        [10, 2],
        [0, 2],
      ],
    });
    useStore.setState({ document: b.document });
    const [idA, idB] = [a.affected[0]!, b.affected[0]!];
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('offset'));
    act(() => result.current.handleEntityPick(idA, [5, 5], undefined, true));
    act(() => result.current.handleEntityPick(idB, [5, 5], undefined, true));
    act(() => result.current.handleEntityPick(idB, [5, 6], undefined, true));
    act(enter);
    act(() => result.current.setPendingValue(3));
    act(() => result.current.commitValue());
    expect(dispatch).toHaveBeenCalledWith('offset_2d', { ids: [idA, idB], distances: [3, -3], distance: 3 });
    const applied = execute(b.document, 'offset_2d', dispatch.mock.calls[0]![1]);
    const ys = applied.affected.map((id) => (applied.document.entities[id] as unknown as { start: number[] }).start[1]);
    expect(ys).toEqual([3, 5]);
  });

  it('offset: Shift-click collects entities, Enter asks for the distance, commit sends ids with one signed distance', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('offset'));
    act(() => result.current.handleEntityPick('a', [1, 1], undefined, true));
    act(() => result.current.handleEntityPick('b', [2, 2], undefined, true));
    act(enter);
    expect(result.current.phase).toBe('enter-value');
    act(() => result.current.setPendingValue(3));
    act(() => result.current.commitValue());
    expect(dispatch).toHaveBeenCalledWith('offset_2d', { distance: 3, distances: [3, 3], ids: ['a', 'b'] });
  });

  it('offset: a single plain pick dispatches id', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('offset'));
    act(() => result.current.handleEntityPick('a', [1, 1]));
    act(() => result.current.commitValue());
    expect(dispatch).toHaveBeenCalledWith('offset_2d', { distance: 1, id: 'a' });
  });
});
