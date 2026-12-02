import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const runQuery = vi.fn<(...args: unknown[]) => { summary: string; data?: unknown }>();
const downloadBytes = vi.fn();
const downloadText = vi.fn();
vi.mock('@ui/services/localQuery', () => ({ runQuery: (...args: unknown[]) => runQuery(...args) }));
vi.mock('@ui/download', () => ({
  downloadBytes: (...args: unknown[]) => downloadBytes(...args),
  downloadText: (...args: unknown[]) => downloadText(...args),
}));

const PNG_SVG = '<svg><image href="data:image/png;base64,AQID"/></svg>';

import { SaveImageDialog } from '@ui/components/SaveImageDialog';

describe('SaveImageDialog', () => {
  beforeEach(() => {
    runQuery.mockReset();
    downloadBytes.mockReset();
    downloadText.mockReset();
    runQuery.mockReturnValue({ summary: 'Rendered iso view.', data: { svg: PNG_SVG } });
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

  it('saves render_view with the exact params, the look switch changes them, and a single embedded PNG downloads as .png', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(runQuery).toHaveBeenLastCalledWith('render_view', { look: 'presentation', view: 'iso', width: 1280, height: 720 });
    expect(downloadBytes).toHaveBeenLastCalledWith(new Uint8Array([1, 2, 3]), 'llull-iso-presentation-1280x720.png', 'image/png');
    expect(downloadText).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Look'), { target: { value: 'engineering' } });
    fireEvent.change(screen.getByLabelText('View'), { target: { value: 'top' } });
    fireEvent.change(screen.getByLabelText('Size preset'), { target: { value: '800 × 600' } });
    fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#ffffff' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(runQuery).toHaveBeenLastCalledWith('render_view', {
      look: 'engineering',
      view: 'top',
      width: 800,
      height: 600,
      background: '#ffffff',
    });
    expect(screen.getByRole('status').textContent).toBe('Rendered iso view. Saved llull-top-engineering-800x600.png.');
  });

  it('a size field can be cleared and retyped (an empty field is not 0)', () => {
    open();
    const width = screen.getByLabelText('Width (px)') as HTMLInputElement;
    fireEvent.change(width, { target: { value: '' } });
    expect(width.value).toBe('');
    fireEvent.change(width, { target: { value: '960' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(runQuery).toHaveBeenLastCalledWith('render_view', { look: 'presentation', view: 'iso', width: 960, height: 720 });
  });

  it('falls back to the SVG when the picture has no single embedded PNG, and says so', () => {
    runQuery.mockReturnValue({ summary: 'Rendered.', data: { svg: '<svg><line/></svg>' } });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(downloadBytes).not.toHaveBeenCalled();
    expect(downloadText).toHaveBeenCalledWith('<svg><line/></svg>', 'llull-iso-presentation-1280x720.svg', 'image/svg+xml');
    expect(screen.getByRole('status').textContent).toContain('svg (vector picture, no embedded PNG)');
  });

  it('shows a refusal summary and downloads nothing', () => {
    runQuery.mockReturnValue({ summary: 'render_view rejected: NATIVE_TOOL_MISSING' });
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('status').textContent).toBe('render_view rejected: NATIVE_TOOL_MISSING');
    expect(downloadBytes).not.toHaveBeenCalled();
    expect(downloadText).not.toHaveBeenCalled();
  });
});
