import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { useStore } from '@ui/store';
import { useTintStore } from '@ui/store/tintStore';
import { ProfileTintSync } from '@ui/viewport/3d/review/ProfileTintSync';

function profiledDocument(): CadDocument {
  let doc = execute(createEmptyDocument(), 'add_box', { position: [0, 0, 0], size: [1, 1, 1] }).document;
  doc = execute(doc, 'define_colour_profile', {
    id: 'boxes',
    name: 'Boxes',
    rules: [{ id: 'r1', when: { property: 'kind', equals: 'box' }, colour: '#ff0000', legend: 'Boxes' }],
  }).document;
  return execute(doc, 'set_active_colour_profile', { profileId: 'boxes' }).document;
}

function manualSchedule(): { schedule: (task: () => void) => () => void; flush: () => void } {
  let pending: Array<() => void> = [];
  return {
    schedule: (task) => {
      pending.push(task);
      return () => void (pending = pending.filter((other) => other !== task));
    },
    flush: () => {
      const tasks = pending;
      pending = [];
      tasks.forEach((task) => task());
    },
  };
}

describe('ProfileTintSync', () => {
  it('colours in an idle slice after an edit, keeps the old tints meanwhile, and reuses them at once on a remount', () => {
    const document = profiledDocument();
    act(() => useStore.setState({ document }));
    const { schedule, flush } = manualSchedule();
    const first = render(<ProfileTintSync schedule={schedule} />);
    expect(useTintStore.getState().profileTints.size).toBe(0);
    act(flush);
    expect([...useTintStore.getState().profileTints.values()]).toEqual(['#ff0000']);

    act(() => useStore.setState({ document: execute(document, 'add_box', { position: [5, 0, 0], size: [1, 1, 1] }).document }));
    expect(useTintStore.getState().profileTints.size).toBe(1);
    act(flush);
    expect(useTintStore.getState().profileTints.size).toBe(2);

    first.unmount();
    expect(useTintStore.getState().profileTints.size).toBe(0);
    render(<ProfileTintSync schedule={schedule} />);
    expect(useTintStore.getState().profileTints.size).toBe(2);
  });
});
