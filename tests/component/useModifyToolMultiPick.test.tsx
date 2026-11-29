import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useStore, useToolStore } from '@ui/store';
import { useModifyTool } from '../../src/ui/viewport/2d/useModifyTool';
import { resetStore } from '../helpers/componentEntities';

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

  it('offset: Shift-click collects entities, Enter asks for the distance, commit sends ids with one signed distance', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('offset'));
    act(() => result.current.handleEntityPick('a', [1, 1], undefined, true));
    act(() => result.current.handleEntityPick('b', [2, 2], undefined, true));
    act(enter);
    expect(result.current.phase).toBe('enter-value');
    act(() => result.current.setPendingValue(3));
    act(() => result.current.commitValue());
    expect(dispatch).toHaveBeenCalledWith('offset_2d', { distance: 3, ids: ['a', 'b'] });
  });

  it('offset: a single plain pick dispatches id', () => {
    const { result } = renderHook(() => useModifyTool());
    act(() => result.current.setActiveTool('offset'));
    act(() => result.current.handleEntityPick('a', [1, 1]));
    act(() => result.current.commitValue());
    expect(dispatch).toHaveBeenCalledWith('offset_2d', { distance: 1, id: 'a' });
  });
});
