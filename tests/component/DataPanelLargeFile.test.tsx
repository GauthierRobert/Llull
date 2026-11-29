// Data panel, files above 1 MiB (RV-M78-FU): the file is uploaded to the local asset store (POST /assets/file) and bound by `fileKey`;
// the text path stays for small files. Stubs fetch, so this suite is isolated.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MAX_ASSET_FILE_BYTES } from '@protocol/restProtocol';
import { DataPanel } from '@ui/panels/twin/DataPanel';
import { resetStore } from '../helpers/componentEntities';
import { spyDispatch } from '../helpers/storeTestHelpers';

const KEY = 'a'.repeat(64);

function choose(name: string, size: number): void {
  const input = screen.getByLabelText('Bind a data file');
  const file = new File([new Uint8Array(size)], name, { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
}

describe('DataPanel: large files', () => {
  beforeEach(resetStore);
  afterEach(() => vi.unstubAllGlobals());

  it('uploads a file over 1 MiB, then binds it by fileKey without sending its text', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ key: KEY, bytes: 2 * 1024 * 1024 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const dispatch = spyDispatch();
    render(<DataPanel />);
    choose('big.jsonl', 2 * 1024 * 1024);
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith('bind_data_source', {
        kind: 'file',
        name: 'big',
        format: 'jsonl',
        path: 'big.jsonl',
        fileKey: KEY,
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/assets\/file$/);
    expect(init.method).toBe('POST');
  });

  it('shows the upload error and binds nothing when the upload fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'Request body too large.' }), { status: 413 })),
    );
    const dispatch = spyDispatch();
    render(<DataPanel />);
    choose('big.csv', 1024 * 1024 + 1);
    expect((await screen.findByRole('alert')).textContent).toContain('too large');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('refuses a file over the server asset limit (MAX_ASSET_FILE_BYTES) without uploading it', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const dispatch = spyDispatch();
    render(<DataPanel />);
    expect(screen.getByText(/larger ones \(up to 32 MiB\)/)).toBeTruthy();
    choose('huge.csv', MAX_ASSET_FILE_BYTES + 1);
    expect((await screen.findByRole('alert')).textContent).toContain(`${MAX_ASSET_FILE_BYTES / (1024 * 1024)} MiB`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
