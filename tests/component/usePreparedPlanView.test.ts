import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity } from '@core/model/types';
import { useStore, useViewportStore } from '@ui/store';
import { technicalViewClient } from '@ui/viewport/2d/technicalViewClient';
import { usePreparedPlanView } from '@ui/viewport/2d/usePreparedPlanView';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

/** `count` boxes in the store (one real box, copied: only their number and identity matter here). */
function fill(count: number): void {
  localDispatch('add_box', { size: [1, 1, 1] });
  const document = useStore.getState().document;
  const box = document.entities[document.order[0] as string] as Entity;
  const copies = Array.from({ length: count }, (_, i) => ({ ...box, id: `copy-${i}` }) as Entity);
  useStore.setState({
    document: { ...document, order: copies.map((e) => e.id), entities: Object.fromEntries(copies.map((e) => [e.id, e])) },
  });
}

describe('usePreparedPlanView', () => {
  beforeEach(() => {
    resetStore();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('projects a large model once it has rested, with what the 2D view would draw', () => {
    const request = vi.spyOn(technicalViewClient, 'request').mockReturnValue(() => undefined);
    fill(500);
    renderHook(() => usePreparedPlanView(true));
    act(() => void vi.advanceTimersByTime(1000));
    act(() => useViewportStore.setState({ hiddenEntityIds: new Set(['copy-3']) })); // a change starts the rest again
    act(() => void vi.advanceTimersByTime(1000));
    expect(request).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(600));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0].solids).toHaveLength(499);
  });

  it('leaves a small model and the 2D view itself alone', () => {
    const request = vi.spyOn(technicalViewClient, 'request').mockReturnValue(() => undefined);
    fill(50);
    renderHook(() => usePreparedPlanView(true));
    act(() => void vi.advanceTimersByTime(5000));
    fill(500);
    renderHook(() => usePreparedPlanView(false));
    act(() => void vi.advanceTimersByTime(1000));
    expect(request).not.toHaveBeenCalled();
  });
});
