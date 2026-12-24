import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity, type MeshData } from '@core/model/types';
import { meshBoundsGeometry } from '@ui/viewport/3d/meshStream/meshBoundsGeometry';
import { streamedGeometrySettled, useStreamedGeometry } from '@ui/viewport/3d/meshStream/useStreamedGeometry';

const invalidate = vi.fn();
vi.mock('@react-three/fiber', () => ({ useThree: () => invalidate }));

const mesh = (): MeshData => {
  const result = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 1, level: 1, position: [0, 0, 0] });
  return (result.document.entities[result.affected[0] ?? ''] as Extract<Entity, { kind: 'mesh' }>).mesh;
};

describe('useStreamedGeometry', () => {
  afterEach(() => vi.useRealTimers());

  it('is null until the geometry arrives and holds captures back until then; streams nothing for null', async () => {
    vi.useFakeTimers();
    const first = mesh();
    const { result, rerender } = renderHook(({ data }: { data: MeshData }) => useStreamedGeometry(data), { initialProps: { data: first } });
    expect(result.current).toBeNull();
    let settled = false;
    void streamedGeometrySettled().then(() => (settled = true));
    expect(settled).toBe(false);
    await act(async () => void (await vi.runAllTimersAsync()));
    expect(settled).toBe(true);
    const geometry = result.current;
    expect(geometry?.getAttribute('position').count).toBeGreaterThan(0);
    expect(invalidate).toHaveBeenCalled();
    rerender({ data: first });
    expect(result.current).toBe(geometry);
    rerender({ data: { ...first } });
    expect(result.current).toBeNull();

    const disabled = renderHook(() => useStreamedGeometry(null));
    await act(async () => void (await vi.runAllTimersAsync()));
    expect(disabled.result.current).toBeNull();
  });

  it('stands in with the box around the vertices', () => {
    const geometry = meshBoundsGeometry({ positions: [1, 2, 3, 5, 2, 3, 1, 6, 9], indices: [0, 1, 2] });
    geometry.computeBoundingBox();
    expect(geometry.boundingBox?.min.toArray()).toEqual([1, 2, 3]);
    expect(geometry.boundingBox?.max.toArray()).toEqual([5, 6, 9]);
  });
});
