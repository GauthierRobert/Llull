import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { useStore } from '@ui/store';
import { useToolStore } from '@ui/store/toolStore';
import { useSheetViewStore } from '@ui/viewport/sheet/sheetViewStore';
import { useBoundsTree, useDisposable } from '@ui/viewport/useDisposable';
import { ViewActivity } from '@ui/viewport/ViewActivity';
import { reclaim, releaseOrPark, releaseParked } from '@ui/viewport/viewResources';

const disposed: string[] = [];

function Owner({ name }: { readonly name: string }): null {
  useDisposable(() => ({ dispose: (): void => void disposed.push(name) }), [name]);
  return null;
}

const setView = (viewMode: '3d' | '2d'): void => act(() => useToolStore.getState().setViewMode(viewMode));

describe('GPU resources of a kept-alive view', () => {
  it('frees at once outside a view and while the view is shown; parks while it is hidden; frees leftovers on the reveal', () => {
    disposed.length = 0;
    releaseOrPark(null, {}, () => disposed.push('outside'));
    setView('3d');
    releaseOrPark('3d', {}, () => disposed.push('shown'));
    const kept = {};
    setView('2d');
    releaseOrPark('3d', kept, () => disposed.push('kept'));
    releaseOrPark('3d', {}, () => disposed.push('replaced'));
    reclaim('3d', kept);
    releaseParked('3d');
    expect(disposed).toEqual(['outside', 'shown', 'replaced']);
  });

  it('keeps an owned resource across hide and show, frees the one replaced while hidden, and everything with the view', () => {
    disposed.length = 0;
    setView('3d');
    const tree = (name: string): React.ReactElement => (
      <ViewActivity view="3d">
        <Owner name="kept" />
        <Owner name={name} />
      </ViewActivity>
    );
    const { rerender, unmount } = render(tree('first'));
    setView('2d');
    expect(disposed).toEqual([]);
    act(() => rerender(tree('second')));
    vi.useFakeTimers();
    setView('3d');
    act(() => vi.advanceTimersByTime(0)); // revealed one task later
    expect(disposed).toEqual([]); // not before the view has drawn again
    act(() => vi.advanceTimersByTime(1000));
    vi.useRealTimers();
    expect(disposed).toEqual(['first']);
    setView('2d');
    unmount();
    expect(disposed.sort()).toEqual(['first', 'kept', 'second']);
  });

  it('counts a view under a drawing sheet as hidden', () => {
    disposed.length = 0;
    setView('3d');
    const sheets = { s1: {} } as never;
    act(() => {
      useStore.setState((state) => ({ document: { ...state.document, drawings: { ...state.document.drawings, sheets } as never } }));
      useSheetViewStore.setState({ openSheetId: 's1' });
    });
    releaseOrPark('3d', {}, () => disposed.push('under the sheet'));
    expect(disposed).toEqual([]);
    act(() => useSheetViewStore.setState({ openSheetId: null }));
    releaseParked('3d');
    expect(disposed).toEqual(['under the sheet']);
  });

  it('keeps the BVH across hide and show, and frees it with the owner', () => {
    setView('3d');
    const geometry = new THREE.BoxGeometry();
    geometry.computeBoundsTree = vi.fn(function (this: THREE.BufferGeometry) {
      this.boundsTree = {} as never;
    }) as never;
    geometry.disposeBoundsTree = vi.fn(function (this: THREE.BufferGeometry) {
      delete this.boundsTree;
    }) as never;
    const Tree = (): null => {
      useBoundsTree(geometry);
      return null;
    };
    const { unmount } = render(
      <ViewActivity view="3d">
        <Tree />
      </ViewActivity>,
    );
    vi.useFakeTimers();
    setView('2d');
    setView('3d');
    act(() => vi.advanceTimersByTime(2000));
    vi.useRealTimers();
    expect(geometry.computeBoundsTree).toHaveBeenCalledTimes(1);
    expect(geometry.disposeBoundsTree).not.toHaveBeenCalled();
    unmount();
    expect(geometry.disposeBoundsTree).toHaveBeenCalledTimes(1);
  });
});
