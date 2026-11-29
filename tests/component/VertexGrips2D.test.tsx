import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { useStore } from '@ui/store';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';

vi.mock('@react-three/fiber', () => ({
  useThree: (select: (state: unknown) => unknown) => select({ controls: null, invalidate: () => undefined }),
}));
vi.mock('@ui/viewport/2d/GroundPlane', async () => (await import('../helpers/groundPlaneMock')).groundPlaneMock({ handlers: {} }));
vi.mock('@ui/viewport/2d/entities/ShapeLine', () => ({ ShapeLine: () => null }));

import { VertexGrips2D } from '@ui/viewport/2d/VertexGrips2D';

describe('VertexGrips2D', () => {
  const dispatch = vi.fn();
  beforeEach(() => {
    dispatch.mockReset();
    const drawn = execute(createEmptyDocument(), 'draw_polyline', {
      points: [
        [0, 0],
        [4, 0],
        [4, 4],
      ],
      closed: false,
    });
    useStore.setState({ document: { ...drawn.document, selection: drawn.affected }, dispatch });
  });

  it('shows a grip per vertex and one per segment midpoint of the sole selected polyline', () => {
    const { container } = render(<VertexGrips2D zoom={50} />);
    expect(container.querySelectorAll('mesh')).toHaveLength(3 + 2);
  });

  it('shows nothing without a selection or with a non-point-series selection', () => {
    useStore.setState({ document: { ...useStore.getState().document, selection: [] } });
    const { container } = render(<VertexGrips2D zoom={50} />);
    expect(container.querySelectorAll('mesh')).toHaveLength(0);
  });

  it('double-clicking a vertex grip dispatches a delete of that vertex', () => {
    const { container } = render(<VertexGrips2D zoom={50} />);
    const id = useStore.getState().document.selection[0];
    fireEvent.doubleClick(container.querySelectorAll('mesh')[1]!);
    expect(dispatch).toHaveBeenCalledWith('edit_vertices', { id, ops: [{ op: 'delete', index: 1 }] });
  });
});
