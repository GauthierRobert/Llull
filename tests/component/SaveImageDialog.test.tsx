import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const downloadQuery = vi.fn<(...args: unknown[]) => string>();
vi.mock('@ui/services/localQuery', () => ({ downloadQuery: (...args: unknown[]) => downloadQuery(...args) }));

import { SaveImageDialog } from '@ui/components/SaveImageDialog';

describe('SaveImageDialog', () => {
  beforeEach(() => {
    downloadQuery.mockReset();
    downloadQuery.mockReturnValue('Rendered iso view.');
  });

  const open = (): void => {
    render(<SaveImageDialog />);
    fireEvent.click(screen.getByRole('button', { name: /save image/i }));
  };

  it('opens from the entry with the presentation look selected', () => {
    render(<SaveImageDialog />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /save image/i }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((screen.getByLabelText('Look') as HTMLSelectElement).value).toBe('presentation');
  });

  it('saves render_view with the exact params and the look switch changes them', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(downloadQuery).toHaveBeenLastCalledWith(
      'render_view',
      { look: 'presentation', view: 'iso', width: 1280, height: 720 },
      'svg',
      'llull-iso-presentation-1280x720.svg',
      'image/svg+xml',
    );
    fireEvent.change(screen.getByLabelText('Look'), { target: { value: 'engineering' } });
    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'top' } });
    fireEvent.change(screen.getByLabelText('Size preset'), { target: { value: '800 × 600' } });
    fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#ffffff' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(downloadQuery).toHaveBeenLastCalledWith(
      'render_view',
      { look: 'engineering', view: 'top', width: 800, height: 600, background: '#ffffff' },
      'svg',
      'llull-top-engineering-800x600.svg',
      'image/svg+xml',
    );
    expect(screen.getByRole('status').textContent).toBe('Rendered iso view.');
  });

  it('shows a refusal summary', () => {
    downloadQuery.mockReturnValue('render_view rejected: NATIVE_TOOL_MISSING');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('status').textContent).toBe('render_view rejected: NATIVE_TOOL_MISSING');
  });
});
