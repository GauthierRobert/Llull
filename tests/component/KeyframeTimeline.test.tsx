import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useStore, useViewportStore } from '@ui/store';
import { KeyframeTimeline } from '@ui/viewport/3d/keyframes/KeyframeTimeline';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch, spyDispatch } from '../helpers/storeTestHelpers';

function keyedBox(): string {
  const id = localDispatch('add_box', { size: [1, 1, 1] }).affected[0] as string;
  localDispatch('add_keyframe', { targetId: id, property: 'position', t: 0, value: [0, 0, 0] });
  localDispatch('add_keyframe', { targetId: id, property: 'position', t: 2, value: [4, 0, 0] });
  return id;
}

describe('KeyframeTimeline', () => {
  beforeEach(resetStore);

  it('is hidden with no selection and no keys', () => {
    render(<KeyframeTimeline />);
    expect(screen.queryByRole('group', { name: 'Keyframe timeline' })).toBeNull();
  });

  it('Key dispatches add_keyframe for position and rotation of the selection at the playhead', () => {
    const id = localDispatch('add_box', { size: [1, 1, 1] }).affected[0] as string;
    useStore.getState().select([id]);
    const dispatch = spyDispatch();
    useViewportStore.getState().setKeyframeTime(1.5);
    render(<KeyframeTimeline />);
    fireEvent.click(screen.getByRole('button', { name: /^Key$/ }));
    expect(dispatch.mock.calls).toEqual([
      ['add_keyframe', { targetId: id, property: 'position', t: 1.5 }],
      ['add_keyframe', { targetId: id, property: 'rotation', t: 1.5 }],
    ]);
  });

  it('shows the key times of the selection and a click on one moves the playhead there', () => {
    const id = keyedBox();
    useStore.getState().select([id]);
    render(<KeyframeTimeline />);
    expect(screen.getByLabelText('Key at 0.00 s')).toBeDefined();
    fireEvent.click(screen.getByLabelText('Key at 2.00 s'));
    expect(useViewportStore.getState().keyframeTime).toBe(2);
    expect(screen.getByLabelText('Playhead time').textContent).toBe('2.00 s');
  });

  it('scrubbing moves the playhead without a command; Delete key removes the keys at the playhead', () => {
    const id = keyedBox();
    useStore.getState().select([id]);
    const dispatch = spyDispatch();
    useViewportStore.getState().setKeyframeTime(1);
    render(<KeyframeTimeline />);
    const deleteKey = screen.getByRole('button', { name: /Delete key/ });
    expect(deleteKey).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Keyframe playhead'), { target: { value: '1.25' } });
    expect(useViewportStore.getState().keyframeTime).toBe(1.25);
    expect(dispatch).not.toHaveBeenCalled();
    act(() => useViewportStore.getState().setKeyframeTime(2));
    expect(deleteKey).toHaveProperty('disabled', false);
    fireEvent.click(deleteKey);
    expect(dispatch).toHaveBeenCalledWith('remove_keyframe', { targetId: id, property: 'position', t: 2 });
  });
});
