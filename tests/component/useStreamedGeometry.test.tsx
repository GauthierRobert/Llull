import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity } from '@core/model/types';
import { useStreamedGeometry } from '@ui/viewport/3d/meshStream/useStreamedGeometry';

const mesh = (): Extract<Entity, { kind: 'mesh' }> => {
  const result = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 1, level: 1, position: [0, 0, 0] });
  return result.document.entities[result.affected[0] ?? ''] as Extract<Entity, { kind: 'mesh' }>;
};

describe('useStreamedGeometry', () => {
  afterEach(() => vi.useRealTimers());

  it('is null until the geometry arrives, keeps it for a moved entity with the same mesh, and streams nothing when disabled', async () => {
    vi.useFakeTimers();
    const solid = mesh();
    const { result, rerender } = renderHook(
      ({ entity }: { entity: Extract<Entity, { kind: 'mesh' }> }) => useStreamedGeometry(entity, entity.mesh, 'mesh'),
      { initialProps: { entity: solid } },
    );
    expect(result.current).toBeNull();
    await act(async () => void vi.runAllTimers());
    const geometry = result.current;
    expect(geometry?.getAttribute('position').count).toBeGreaterThan(0);
    rerender({ entity: { ...solid, position: [5, 0, 0] } });
    expect(result.current).toBe(geometry);
    const other = mesh();
    rerender({ entity: { ...other, mesh: { ...other.mesh } } });
    expect(result.current).toBeNull();

    const disabled = renderHook(() => useStreamedGeometry(null, null, 'mesh'));
    await act(async () => void vi.runAllTimers());
    expect(disabled.result.current).toBeNull();
  });
});
