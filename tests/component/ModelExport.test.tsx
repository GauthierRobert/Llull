import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ModelExport } from '@ui/components/ModelExport';
import { useStore } from '@ui/store';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';

describe('ModelExport', () => {
  let downloads: string[];

  beforeEach(() => {
    downloads = [];
    const doc = execute(createEmptyDocument(), 'add_box', { size: [10, 20, 30] }).document;
    useStore.setState({ document: doc });
    // jsdom has no object URLs.
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:model'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('offers 3MF only inside the desktop app, where the desktop owns the dialog and the path (no argument crosses the bridge)', async () => {
    const { unmount } = render(<ModelExport />);
    expect(screen.queryByRole('option', { name: /3MF/ })).toBeNull();
    unmount();
    const exportThreeMf = vi.fn().mockResolvedValue({ ok: true, message: 'C:/out/plate.3mf (1234 bytes)' });
    Object.defineProperty(window, 'llull', { value: { exportThreeMf }, configurable: true });
    try {
      render(<ModelExport />);
      fireEvent.change(screen.getByLabelText('Export format'), { target: { value: '3mf' } });
      fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe('C:/out/plate.3mf (1234 bytes)'));
      expect(exportThreeMf).toHaveBeenCalledTimes(1);
      expect(exportThreeMf).toHaveBeenCalledWith();
      expect(downloads).toEqual([]);
      exportThreeMf.mockResolvedValue({ ok: false, message: 'Export cancelled', cancelled: true });
      fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''));
    } finally {
      Reflect.deleteProperty(window, 'llull');
    }
  });
  it('shows a refused or crashed 3MF export as a failure, an answer of the wrong shape as such, and a cancelled dialog as nothing', async () => {
    const exportThreeMf = vi.fn();
    Object.defineProperty(window, 'llull', { value: { exportThreeMf }, configurable: true });
    try {
      render(<ModelExport />);
      fireEvent.change(screen.getByLabelText('Export format'), { target: { value: '3mf' } });
      const status = (): string => screen.getByRole('status').textContent ?? '';
      const click = (): boolean => fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
      exportThreeMf.mockRejectedValue(new Error('An object could not be cloned'));
      click();
      await waitFor(() => expect(status()).toBe('3MF export failed: An object could not be cloned'));
      exportThreeMf.mockResolvedValue({ ok: false, message: 'Refused: the caller is not the app window' });
      click();
      await waitFor(() => expect(status()).toBe('3MF export failed: Refused: the caller is not the app window'));
      exportThreeMf.mockResolvedValue('nonsense');
      click();
      await waitFor(() => expect(status()).toContain('unexpected shape'));
      exportThreeMf.mockResolvedValue({ ok: false, message: 'Export cancelled', cancelled: true });
      click();
      await waitFor(() => expect(status()).toBe(''));
    } finally {
      Reflect.deleteProperty(window, 'llull');
    }
  });
  it('downloads a binary STL mesh by default', () => {
    render(<ModelExport />);
    fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
    expect(downloads).toEqual(['model.stl']);
    expect(screen.getByRole('status').textContent).toMatch(/export_stl/);
  });
  it('downloads CadQuery code when that format is chosen', () => {
    render(<ModelExport />);
    fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'cadquery' } });
    fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
    expect(downloads).toEqual(['model.py']);
  });
  it('downloads an OpenSCAD file when that format is chosen', () => {
    render(<ModelExport />);
    fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'openscad' } });
    fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
    expect(downloads).toEqual(['model.scad']);
  });
  it('fetches STEP from the server and reports a failure without downloading', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: 'export_step requires the llull Python bridge.' }), { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<ModelExport />);
    fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'step' } });
    fireEvent.click(screen.getByRole('button', { name: /export the model/i }));
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Python bridge/));
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/export\/step\?name=model$/);
    expect(downloads).toEqual([]);
    vi.unstubAllGlobals();
  });
  describe('Selection only (EN12)', () => {
    const twoBoxes = (selection: string[]): void => {
      const doc = execute(useStore.getState().document, 'add_box', { size: [5, 5, 5], position: [40, 0, 0] }).document;
      useStore.setState({ document: { ...doc, selection } });
    };
    const checkbox = (): HTMLInputElement => screen.getByLabelText('Selection only');
    const run = (): boolean => fireEvent.click(screen.getByRole('button', { name: /export the model/i }));

    it('exports only the selected entities to STL', () => {
      const all = execute(useStore.getState().document, 'add_box', { size: [5, 5, 5], position: [40, 0, 0] }).document;
      twoBoxes([all.order[1] as string]);
      render(<ModelExport />);
      fireEvent.click(checkbox());
      run();
      expect(downloads).toEqual(['model.stl']);
      expect(screen.getByRole('status').textContent).toMatch(/12 triangles/);
    });

    it('refuses an empty selection instead of exporting everything', () => {
      twoBoxes([]);
      render(<ModelExport />);
      fireEvent.click(checkbox());
      run();
      expect(downloads).toEqual([]);
      expect(screen.getByRole('status').textContent).toMatch(/No 3D entity is selected/);
    });

    it('ignores selected 2D entities: only 3D ids count, and a 2D-only selection is the empty-selection message', () => {
      const withLine = execute(useStore.getState().document, 'draw_polyline', {
        points: [
          [0, 0],
          [5, 0],
        ],
      });
      useStore.setState({ document: { ...withLine.document, selection: [withLine.affected[0] as string] } });
      render(<ModelExport />);
      fireEvent.click(checkbox());
      run();
      expect(downloads).toEqual([]);
      expect(screen.getByRole('status').textContent).toMatch(/No 3D entity is selected/);
    });

    it('sends the selected ids to the exact export and is disabled for formats that cannot take a subset', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ summary: 'refused', isError: true }), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      twoBoxes(['box-2.1']);
      render(<ModelExport />);
      fireEvent.click(checkbox());
      fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'iges' } });
      run();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"entityIds":["box-2.1"]');
      fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'openscad' } });
      expect(checkbox().disabled).toBe(true);
      vi.unstubAllGlobals();
    });
  });
});
