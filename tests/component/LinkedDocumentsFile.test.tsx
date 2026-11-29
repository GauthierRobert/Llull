// Linked documents panel, file-key flow (RV-M56-FU): files above 1 MiB are uploaded to the asset store (POST /assets/file) and linked by
// `fileKey`; small files keep the text path. Stubs fetch, so this suite is isolated.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { execute } from '@core/commands/registry';
import { useStore } from '@ui/store';
import { AssemblyPanel } from '@ui/panels/AssemblyPanel';
import { resetStore } from '../helpers/componentEntities';
import { sourceDocument, sourceText } from '../helpers/linkSource';
import { spyDispatch } from '../helpers/storeTestHelpers';

const KEY = 'b'.repeat(64);
const MIB = 1024 * 1024;

function choose(label: string, name: string, size: number): void {
  const input = screen.getByLabelText(label);
  Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(size)], name)], configurable: true });
  fireEvent.change(input);
}

const reply = (status: number, body: unknown): ReturnType<typeof vi.fn> =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('LinkedDocumentsSection: file-key flow', () => {
  beforeEach(resetStore);
  afterEach(() => vi.unstubAllGlobals());

  it('uploads a file over 1 MiB, then links it by fileKey without text', async () => {
    const fetchMock = reply(200, { key: KEY, bytes: 2 * MIB });
    vi.stubGlobal('fetch', fetchMock);
    const dispatch = spyDispatch();
    render(<AssemblyPanel />);
    choose('Link a .llull document', 'plant.llull', 2 * MIB);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith('link_document', { name: 'plant', fileKey: KEY, path: 'plant.llull' }));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/assets\/file$/);
    expect(init.method).toBe('POST');
  });

  it('refreshes a link from a big file by fileKey', async () => {
    vi.stubGlobal('fetch', reply(200, { key: KEY, bytes: 2 * MIB }));
    const dispatch = spyDispatch();
    const made = execute({ ...useStore.getState().document, units: 'm' }, 'link_document', {
      name: 'Plant',
      text: sourceText(sourceDocument(1, 'm')),
    });
    useStore.setState({ document: made.document });
    render(<AssemblyPanel />);
    choose('Refresh Plant from a file', 'plant2.llull', 2 * MIB);
    const linkId = (made.data as { linkId: string }).linkId;
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith('refresh_link', { linkId, fileKey: KEY, path: 'plant2.llull' }));
  });

  it('keeps the text path for a small file without any upload', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const dispatch = spyDispatch();
    render(<AssemblyPanel />);
    choose('Link a .llull document', 'small.llull', 10);
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith('link_document', expect.objectContaining({ name: 'small', text: expect.any(String) })),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the 413 and 507 refusals and links nothing', async () => {
    const dispatch = spyDispatch();
    vi.stubGlobal('fetch', reply(413, { error: 'Request body too large.' }));
    render(<AssemblyPanel />);
    choose('Link a .llull document', 'big.llull', 2 * MIB);
    expect((await screen.findByRole('alert')).textContent).toContain('too large');
    vi.stubGlobal(
      'fetch',
      reply(507, { error: 'The local file store would exceed its budget (ASSET_BUDGET_EXCEEDED).', code: 'ASSET_BUDGET_EXCEEDED' }),
    );
    choose('Link a .llull document', 'big.llull', 2 * MIB);
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('budget'));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('names the missing backend when the upload cannot be reached (local mode)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const dispatch = spyDispatch();
    render(<AssemblyPanel />);
    choose('Link a .llull document', 'big.llull', 2 * MIB);
    expect((await screen.findByRole('alert')).textContent).toContain('needs the llull desktop app');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
