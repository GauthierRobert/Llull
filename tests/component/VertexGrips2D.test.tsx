import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import { useStore } from '@ui/store';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';

const controls = vi.hoisted(() => ({ enabled: true }));
const preview = vi.hoisted(() => ({ onRelease: null as null | ((end: [number, number]) => void) }));
vi.mock('@react-three/fiber', () => ({
  useThree: (select: (state: unknown) => unknown) => select({ controls, invalidate: () => undefined }),
}));
vi.mock('@ui/viewport/2d/GroundPlane', () => ({ GroundPlane: () => null, toDocumentPoint: () => [0, 0] }));
vi.mock('@ui/viewport/2d/GripDragPreview', () => ({
  GripDragPreview: (props: { onRelease: (end: [number, number]) => void }) => {
    preview.onRelease = props.onRelease;
    return null;
  },
}));

import { VertexGrips2D } from '@ui/viewport/2d/VertexGrips2D';

describe('VertexGrips2D', () => {
  const dispatch = vi.fn();
  beforeEach(() => {
    dispatch.mockReset();
    controls.enabled = true;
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

  it.each(['pointerup', 'pointercancel', 'blur'])(
    'a %s outside the canvas abandons the drag: camera re-enabled, nothing dispatched',
    (type) => {
      const { container } = render(<VertexGrips2D zoom={50} />);
      fireEvent.pointerDown(container.querySelectorAll('mesh')[0]!);
      expect(controls.enabled).toBe(false);
      act(() => void window.dispatchEvent(new Event(type)));
      expect(controls.enabled).toBe(true);
      act(() => void window.dispatchEvent(new Event('pointerup')));
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it('Esc abandons the drag', () => {
    const { container } = render(<VertexGrips2D zoom={50} />);
    fireEvent.pointerDown(container.querySelectorAll('mesh')[0]!);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(controls.enabled).toBe(true);
  });

  it('shows no grips for a shape tilted out of the XY plane', () => {
    const { document: doc } = useStore.getState();
    const id = doc.selection[0]!;
    useStore.setState({ document: { ...doc, entities: { ...doc.entities, [id]: { ...doc.entities[id]!, rotation: [0.3, 0, 0] } } } });
    const { container } = render(<VertexGrips2D zoom={50} />);
    expect(container.querySelectorAll('mesh')).toHaveLength(0);
  });

  it('a release on the drag plane dispatches the move once; the window pointerup that follows does nothing more', () => {
    const { container } = render(<VertexGrips2D zoom={50} />);
    const id = useStore.getState().document.selection[0];
    fireEvent.pointerDown(container.querySelectorAll('mesh')[1]!);
    act(() => preview.onRelease?.([2, 2]));
    act(() => void window.dispatchEvent(new Event('pointerup')));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('edit_vertices', { id, ops: [{ op: 'move', index: 1, to: [2, 2] }] });
    expect(controls.enabled).toBe(true);
  });
});
