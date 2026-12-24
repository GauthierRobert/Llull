import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ViewportStack } from '@ui/viewport/ViewportStack';

const mounts = vi.hoisted(() => ({ '3d': 0, '2d': 0 }));

function FakeViewport({ view }: { readonly view: '3d' | '2d' }): React.ReactElement {
  useEffect(() => void (mounts[view] += 1), [view]);
  return <div data-testid={`viewport-${view}`} />;
}

vi.mock('@ui/viewport/3d/Viewport3D', () => ({ Viewport3D: (): React.ReactElement => <FakeViewport view="3d" /> }));
vi.mock('@ui/viewport/2d/Viewport2D', () => ({ Viewport2D: (): React.ReactElement => <FakeViewport view="2d" /> }));

describe('ViewportStack', () => {
  it('mounts a view on its first visit only, then hides and shows it instead of building it again', () => {
    const { rerender } = render(<ViewportStack viewMode="3d" />);
    expect(screen.getByTestId('viewport-3d')).toBeVisible();
    expect(screen.queryByTestId('viewport-2d')).toBeNull();

    act(() => rerender(<ViewportStack viewMode="2d" />));
    expect(screen.getByTestId('viewport-2d')).toBeVisible();
    expect(screen.getByTestId('viewport-3d')).not.toBeVisible();

    act(() => rerender(<ViewportStack viewMode="3d" />));
    act(() => rerender(<ViewportStack viewMode="2d" />));
    act(() => rerender(<ViewportStack viewMode="3d" />));
    expect(screen.getByTestId('viewport-3d')).toBeVisible();
    // Effects reconnect on every reveal (Activity), but the components are the same instances: their state survived.
    expect(screen.getAllByTestId('viewport-3d')).toHaveLength(1);
    expect(screen.getAllByTestId('viewport-2d')).toHaveLength(1);
    expect(mounts['3d']).toBe(3);
    expect(mounts['2d']).toBe(2);
  });

  it('builds nothing under a drawing sheet, and hides what was built instead of dropping it', () => {
    const { rerender } = render(<ViewportStack viewMode="3d" covered />);
    expect(screen.queryByTestId('viewport-3d')).toBeNull();
    act(() => rerender(<ViewportStack viewMode="3d" />));
    act(() => rerender(<ViewportStack viewMode="3d" covered />));
    expect(screen.getByTestId('viewport-3d')).not.toBeVisible();
  });
});
