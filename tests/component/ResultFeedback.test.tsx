import { describe, it, expect, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { useStore } from '@ui/store';
import { StatusBar } from '@ui/components/StatusBar';
import { PaletteResultToast } from '@ui/components/commandPalette/PaletteResultToast';
import { resetOfflineStore } from '../helpers/storeTestHelpers';

function Shell(): React.ReactElement {
  return (
    <>
      <PaletteResultToast />
      <StatusBar />
    </>
  );
}

const dispatch = (name: string, params: unknown, options?: { quiet?: boolean }): void =>
  act(() => useStore.getState().dispatch(name, params, options));

const toast = (container: HTMLElement): Element | null => container.querySelector('.palette-toast');
const summary = (container: HTMLElement): Element | null => container.querySelector('[aria-label^="Last command"]');

describe('command feedback from any surface', () => {
  beforeEach(resetOfflineStore);

  it('a refusal (not from the palette) is toasted and keeps a warning tone in the status line', () => {
    const { container } = render(<Shell />);
    dispatch('delete_entities', { ids: ['missing'] });
    expect(toast(container)?.classList.contains('palette-toast--refused')).toBe(true);
    expect(toast(container)?.textContent).toMatch(/Delete entities — not applied/);
    expect(summary(container)?.classList.contains('status-summary--refused')).toBe(true);
    expect(summary(container)?.getAttribute('aria-label')).toMatch(/^Last command: Not applied: /);
  });

  it('a rejected call is a failure; the next done result clears the toast and the tone', () => {
    const { container } = render(<Shell />);
    dispatch('add_box', { size: 'not a size' });
    expect(toast(container)?.classList.contains('palette-toast--failed')).toBe(true);
    expect(summary(container)?.classList.contains('status-summary--failed')).toBe(true);
    dispatch('add_box', { size: [1, 1, 1] });
    expect(toast(container)).toBeNull();
    expect(summary(container)?.classList.contains('status-summary--ok')).toBe(true);
  });

  it('a done result from outside the palette is not toasted, and quiet dispatches give no feedback', () => {
    const { container } = render(<Shell />);
    dispatch('add_box', { size: [1, 1, 1] });
    expect(toast(container)).toBeNull();
    dispatch('delete_entities', { ids: ['missing'] }, { quiet: true });
    expect(toast(container)).toBeNull();
  });
});
