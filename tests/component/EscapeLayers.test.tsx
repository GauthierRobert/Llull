import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { useStore, useToolStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { useKeyboardShortcuts } from '@ui/hooks/useKeyboardShortcuts';
import { useEscapeLayer } from '@ui/hooks/useEscapeLayer';
import { useToolKeys } from '@ui/hooks/useToolKeys';
import { Toolbar } from '@ui/components/toolbar/Toolbar';
import { MoreMenu } from '@ui/components/MoreMenu';

function Shortcuts(): null {
  useKeyboardShortcuts();
  return null;
}

function Layer({
  active,
  onEscape,
  withField = false,
}: {
  active: boolean;
  onEscape: () => void;
  withField?: boolean;
}): React.ReactElement {
  useEscapeLayer(active, onEscape, { ignoreWhileEditing: withField });
  return withField ? <input aria-label="value" /> : <span />;
}

function ArmedTool({ onDisarm }: { onDisarm: () => void }): null {
  useToolKeys({ armed: true, inProgress: false, onCancel: () => undefined, onDisarm, onEnter: null });
  return null;
}

const flyout = (name: string): HTMLElement | null => screen.queryByRole('group', { name: `${name} tools` });

describe('Escape layers (innermost first, consumed)', () => {
  const clearSelection = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useToolStore.setState({ viewMode: '3d', drawTool: 'none' });
    useStore.setState({ document: { ...createEmptyDocument(), selection: ['a'] }, clearSelection });
  });

  it('Escape closing a toolbar flyout keeps the selection; the next Escape clears it', () => {
    render(
      <>
        <Shortcuts />
        <Toolbar />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sketch' }));
    expect(flyout('Sketch')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(flyout('Sketch')).toBeNull();
    expect(clearSelection).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(clearSelection).toHaveBeenCalledTimes(1);
  });

  it('Escape closing the More menu keeps the selection', () => {
    render(
      <>
        <Shortcuts />
        <MoreMenu />
      </>,
    );
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(clearSelection).not.toHaveBeenCalled();
  });

  it('only the most recently activated layer handles one Escape', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const { rerender } = render(
      <>
        <Shortcuts />
        <Layer active onEscape={outer} />
        <Layer active={false} onEscape={inner} />
      </>,
    );
    rerender(
      <>
        <Shortcuts />
        <Layer active onEscape={outer} />
        <Layer active onEscape={inner} />
      </>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(clearSelection).not.toHaveBeenCalled();
  });

  it('a session layer (ignoreWhileEditing) leaves an Escape typed in a field to the field', () => {
    const cancel = vi.fn();
    render(<Layer active onEscape={cancel} withField />);
    fireEvent.keyDown(screen.getByLabelText('value'), { key: 'Escape' });
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('an open layer takes Escape before an armed 2D tool', () => {
    const close = vi.fn();
    const disarm = vi.fn();
    const { rerender } = render(<ArmedTool onDisarm={disarm} />);
    rerender(
      <>
        <ArmedTool onDisarm={disarm} />
        <Layer active onEscape={close} />
      </>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
    expect(disarm).not.toHaveBeenCalled();
  });
});
