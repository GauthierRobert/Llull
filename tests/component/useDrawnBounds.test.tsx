import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useScanViewStore, type CloudStream } from '@ui/store/scanViewStore';
import { clippingRange } from '@ui/viewport/3d/clippingRange';
import { useDrawnBounds } from '@ui/viewport/3d/useSceneBounds';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

const stream = (bounds: CloudStream['bounds']): CloudStream => ({
  status: 'ready',
  message: '',
  pointCount: 10,
  bounds,
  drawn: 10,
  tilesResident: 1,
  tilesVisible: 1,
  modes: [],
});
const CLOUD = { min: [-500, -1000, -5], max: [500, 500, 40] } as const;

describe('useDrawnBounds', () => {
  beforeEach(() => resetStore());

  it('is null for an empty scene and the cloud alone when only a cloud is drawn', () => {
    const { result } = renderHook(() => useDrawnBounds());
    expect(result.current).toBeNull();
    act(() => useScanViewStore.getState().reportStream('a', stream(null)));
    expect(result.current).toBeNull();
    act(() => useScanViewStore.getState().reportStream('a', stream({ min: [...CLOUD.min], max: [...CLOUD.max] })));
    expect(result.current).toEqual(CLOUD);
  });

  it('keeps a cloud that reaches up to the eye in front of the near plane, and follows the cloud away', () => {
    act(() => void localDispatch('add_box', { size: [10, 10, 10] }));
    const { result } = renderHook(() => useDrawnBounds());
    const eye = [0, -900, 0] as const;
    const modelOnly = clippingRange(900, eye, result.current);
    expect(modelOnly.near).toBeGreaterThan(40);
    act(() => useScanViewStore.getState().reportStream('a', stream({ min: [...CLOUD.min], max: [...CLOUD.max] })));
    // the eye stands inside the cloud: points a metre away must be drawn
    expect(clippingRange(900, eye, result.current).near).toBeLessThan(1);
    act(() => useScanViewStore.getState().dropStream('a'));
    expect(clippingRange(900, eye, result.current)).toEqual(modelOnly);
  });

  it('covers a terrain surface: the near plane stops short of the ground below the eye', () => {
    const points = [
      [-2000, -2000, 0],
      [2000, -2000, 0],
      [2000, 2000, 30],
      [-2000, 2000, 10],
    ];
    act(() => void localDispatch('create_surface', { points }));
    const { result } = renderHook(() => useDrawnBounds());
    expect(result.current?.min[0]).toBeCloseTo(-2000, 6);
    expect(result.current?.max[2]).toBeGreaterThanOrEqual(30);
    // 2 m above the ground at the edge of the site, looking across it
    expect(clippingRange(3000, [0, -2000, 2], result.current).near).toBeLessThan(2);
    expect(clippingRange(3000, [0, 0, 400], result.current).near).toBeLessThan(370);
  });
});
