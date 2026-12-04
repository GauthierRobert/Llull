import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { useLayoutStore, useStore, useToolStore, useViewportStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { useKeyboardShortcuts } from '@ui/hooks/useKeyboardShortcuts';
import { execute } from '@core/commands/registry';
import { xy } from '../helpers/xy';

function Harness(): React.ReactElement {
  useKeyboardShortcuts();
  return <input aria-label="field" />;
}

/** Renders the harness with a wall's generated body and the loose entity `a` selected. */
function renderWithSelectedWall(): void {
  const walled = execute(createEmptyDocument(), 'draw_walls', { points: xy(0, 0, 1000, 0) });
  useStore.setState({ document: { ...walled.document, selection: ['wall-1:body-0', 'a'] } });
  render(<Harness />);
}

describe('useKeyboardShortcuts', () => {
  const undo = vi.fn();
  const redo = vi.fn();
  const dispatch = vi.fn();
  const clearSelection = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useToolStore.setState({ viewMode: '3d', drawTool: 'none', gizmoMode: 'translate', shortcutsOpen: false });
    useStore.setState({ document: { ...createEmptyDocument(), selection: ['a', 'b'] }, undo, redo, dispatch, clearSelection });
  });
  it('Ctrl+Z undoes, Ctrl+Y and Ctrl+Shift+Z redo', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(2);
  });
  it('Delete dispatches one delete_entities call with all selected ids', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('delete_entities', { ids: ['a', 'b'] });
  });
  it('Delete routes generated building geometry to delete_building_element', () => {
    renderWithSelectedWall();
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(dispatch.mock.calls).toEqual([
      ['delete_building_element', { elementIds: ['wall-1'] }],
      // the second command of a mixed delete joins the first one's undo step
      ['delete_entities', { ids: ['a'] }, { coalesce: true }],
    ]);
  });
  it('ignores auto-repeat and already-handled key events', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'Delete', repeat: true });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, repeat: true });
    expect(dispatch).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
  });
  it('ignores shortcuts originating inside an open dialog', () => {
    const { getByTestId } = render(
      <>
        <Harness />
        <div role="dialog">
          <button data-testid="in-dialog" type="button" />
        </div>
      </>,
    );
    fireEvent.keyDown(getByTestId('in-dialog'), { key: 'Delete' });
    fireEvent.keyDown(getByTestId('in-dialog'), { key: 'z', ctrlKey: true });
    expect(dispatch).not.toHaveBeenCalled();
    expect(undo).not.toHaveBeenCalled();
  });
  it('Escape clears selection', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(clearSelection).toHaveBeenCalled();
  });
  it('ignores shortcuts while typing in an input', () => {
    const { getByLabelText } = render(<Harness />);
    const input = getByLabelText('field');
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'Delete' });
    expect(undo).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('Cmd+Z undoes and Cmd+Shift+Z redoes (macOS), but redo is ignored while typing in a field', () => {
    const { getByLabelText } = render(<Harness />);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    fireEvent.keyDown(window, { key: 'Z', metaKey: true, shiftKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(getByLabelText('field'), { key: 'y', ctrlKey: true });
    fireEvent.keyDown(getByLabelText('field'), { key: '?' });
    expect(redo).toHaveBeenCalledTimes(1);
    expect(useToolStore.getState().shortcutsOpen).toBe(false);
  });
  it('Escape leaves the selection alone when an armed tool already consumed it', () => {
    render(<Harness />);
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(clearSelection).not.toHaveBeenCalled();
  });
  it('Ctrl+D duplicates every selected entity in one command', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    expect(dispatch.mock.calls.map((call) => call[0])).toEqual(['duplicate_entities']);
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({ ids: ['a', 'b'] });
  });
  it('arrow keys nudge the whole selection in one command, by 1 or 10 with Shift, and repeat', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowUp', shiftKey: true, repeat: true });
    expect(dispatch.mock.calls).toEqual([
      ['move_entities', { ids: ['a', 'b'], delta: [-1, 0, 0] }],
      // a held key's repeat joins the first press's undo step
      ['move_entities', { ids: ['a', 'b'], delta: [0, 10, 0] }, { coalesce: true }],
    ]);
  });
  it('Ctrl+arrows nudge too (in 3D the plain arrows drive the camera), and an arrow the camera took is left alone', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true });
    const taken = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
    taken.preventDefault();
    window.dispatchEvent(taken);
    expect(dispatch.mock.calls).toEqual([['move_entities', { ids: ['a', 'b'], delta: [1, 0, 0] }]]);
  });
  it('arrow keys do nothing without a selection', () => {
    useStore.setState({ document: createEmptyDocument() });
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('tool keys arm draw tools, set the gizmo and switch views', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'r' });
    expect(useToolStore.getState().gizmoMode).toBe('rotate');
    fireEvent.keyDown(window, { key: 'l' });
    expect(useToolStore.getState()).toMatchObject({ drawTool: 'line', viewMode: '2d' });
    fireEvent.keyDown(window, { key: 'r' });
    expect(useToolStore.getState().drawTool).toBe('rectangle');
    fireEvent.keyDown(window, { key: '3' });
    expect(useToolStore.getState()).toMatchObject({ drawTool: 'none', viewMode: '3d' });
    fireEvent.keyDown(window, { key: 'q' });
    expect(useToolStore.getState().viewMode).toBe('3d');
  });
  it('tool keys are ignored with Ctrl/Alt held', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'l', altKey: true });
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });
    expect(useToolStore.getState().drawTool).toBe('none');
  });
  it('? opens the shortcut sheet', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: '?' });
    expect(useToolStore.getState().shortcutsOpen).toBe(true);
  });
  it('arrow nudge routes generated building geometry through its element', () => {
    renderWithSelectedWall();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(dispatch.mock.calls).toEqual([
      ['move_building_element', { elementIds: ['wall-1'], delta: [1, 0] }],
      ['move_entities', { ids: ['a'], delta: [1, 0, 0] }, { coalesce: true }],
    ]);
  });
  describe('visibility and layout', () => {
    beforeEach(() => {
      useViewportStore.setState({ hiddenEntityIds: new Set<string>() });
      useStore.setState({ document: { ...createEmptyDocument(), order: ['a', 'b', 'c'], selection: ['a'] } });
    });
    it('H hides the selection and clears it', () => {
      render(<Harness />);
      fireEvent.keyDown(window, { key: 'h' });
      expect([...useViewportStore.getState().hiddenEntityIds]).toEqual(['a']);
      expect(clearSelection).toHaveBeenCalled();
    });
    it('Shift+H isolates, Alt+H reveals all', () => {
      render(<Harness />);
      fireEvent.keyDown(window, { key: 'H', shiftKey: true });
      expect([...useViewportStore.getState().hiddenEntityIds]).toEqual(['b', 'c']);
      fireEvent.keyDown(window, { key: 'h', altKey: true });
      expect(useViewportStore.getState().hiddenEntityIds.size).toBe(0);
    });
    it('N toggles the inspector and Ctrl+B the sidebar', () => {
      const inspector = useLayoutStore.getState().inspectorOpen;
      const sidebar = useLayoutStore.getState().sidebarOpen;
      render(<Harness />);
      fireEvent.keyDown(window, { key: 'n' });
      fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
      expect(useLayoutStore.getState().inspectorOpen).toBe(!inspector);
      expect(useLayoutStore.getState().sidebarOpen).toBe(!sidebar);
    });
  });
  it('Ctrl+A selects every entity that is not hidden, instead of the page text', () => {
    const select = vi.fn();
    const doc = execute(execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document, 'add_sphere', { radius: 1 }).document;
    const [boxId, sphereId] = doc.order as [string, string];
    useStore.setState({ document: doc, select });
    useViewportStore.getState().hideEntities([sphereId]);
    render(<Harness />);
    const event = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true, bubbles: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(select).toHaveBeenCalledWith([boxId]);
    useViewportStore.getState().showAllEntities();
  });
  it('F frames the model in the 3D view only (in 2D the key belongs to the fillet tool)', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'f' });
    expect(dispatch).toHaveBeenCalledWith('fit_view', { direction: 'current', padding: 1.4 }, { quiet: true, coalesce: true });
    dispatch.mockClear();
    useToolStore.setState({ viewMode: '2d' });
    fireEvent.keyDown(window, { key: 'f' });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
