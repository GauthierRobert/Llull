import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MechanismsPanel } from '@ui/panels/MechanismsPanel';
import { AxisPickBar } from '@ui/panels/motion/AxisPickBar';
import { useStore } from '@ui/store';
import { useAxisPickStore } from '@ui/store/axisPickStore';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

const type = (testId: string, value: string): void => void fireEvent.change(screen.getByTestId(testId), { target: { value } });
const add = (): HTMLButtonElement => screen.getByTestId<HTMLButtonElement>('motion-add');

function twoParts(): void {
  localDispatch('add_box', { size: [200, 20, 20], position: [100, 0, 0] });
  localDispatch('add_box', { size: [20, 20, 20], position: [0, 200, 0] });
}

describe('motion set-up', () => {
  beforeEach(() => {
    resetStore();
    vi.spyOn(useStore.getState(), 'dispatch').mockImplementation((name, params) => void localDispatch(name, params));
    useAxisPickStore.setState({ picking: false, axis: null, refused: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('asks for a solid when there is none', () => {
    render(<MechanismsPanel />);
    expect(screen.getByTestId('motion-setup')).toHaveTextContent('Add a solid first');
  });

  it('goes from a part to a motor-driven joint in one undo step, without an id or a command form', () => {
    twoParts();
    render(<MechanismsPanel />);
    expect(add()).toBeDisabled();
    expect(screen.getByTestId('motion-setup')).toHaveTextContent('Choose the part that moves.');
    type('motion-part', useStore.getState().document.order[0] ?? '');
    fireEvent.click(screen.getByRole('button', { name: 'Vertical (Z)' }));
    expect(screen.getByTestId('motion-axis')).toHaveTextContent('The axis is vertical.');
    fireEvent.click(screen.getByRole('button', { name: 'A motor' }));
    type('motion-speed', '30');
    expect(screen.getByTestId('motion-setup')).toHaveTextContent('Give the strength of the motor.');
    type('motion-strength', '2');
    fireEvent.click(add());
    expect(useStore.getState().dispatch).toHaveBeenCalledTimes(1);
    const { document } = useStore.getState();
    expect(Object.values(document.dynamics?.joints ?? {})[0]).toMatchObject({ kind: 'revolute', anchor: [100, 0, 0], axis: [0, 0, 1] });
    expect(Object.values(document.dynamics?.motors ?? {})[0]).toMatchObject({ rpm: 30, maxTorque: 2 });
    expect(useAxisPickStore.getState().axis).toBeNull();
    // The part that is left can be mounted on the one that moves.
    expect(screen.getByTestId('motion-setup')).toHaveTextContent('Make another part move');
    expect(screen.getByTestId('motion-mount')).toBeInTheDocument();
  });

  it('takes the axis clicked on the model, and says when a face has none', () => {
    twoParts();
    render(
      <>
        <MechanismsPanel />
        <AxisPickBar />
      </>,
    );
    type('motion-part', useStore.getState().document.order[1] ?? '');
    fireEvent.click(screen.getByTestId('motion-pick-axis'));
    act(() => useAxisPickStore.getState().pick(null));
    expect(screen.getByTestId('axis-pick-bar')).toHaveTextContent('That face has no axis.');
    act(() => useAxisPickStore.getState().pick({ kind: 'round', point: [1, 2, 3], direction: [1, 0, 0] }));
    expect(screen.queryByTestId('axis-pick-bar')).toBeNull();
    fireEvent.click(add());
    expect(Object.values(useStore.getState().document.dynamics?.joints ?? {})[0]).toMatchObject({ anchor: [1, 2, 3], axis: [1, 0, 0] });
  });

  it('forgets the axis when the panel closes', () => {
    twoParts();
    const { unmount } = render(<MechanismsPanel />);
    act(() => useAxisPickStore.getState().setAxis({ point: [0, 0, 0], direction: [0, 0, 1] }));
    unmount();
    expect(useAxisPickStore.getState()).toMatchObject({ axis: null, picking: false });
  });
});
