// SIG-UI: the human gates without a panel of their own are filled in the palette form and signed in the app; the panels that show the record
// (scan acceptance, thermal limits, verification) open the same flow. The command only ever receives the signature as `confirmation`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { CommandPalette } from '@ui/components/commandPalette/CommandPalette';
import { SignedActHost } from '@ui/components/SignedActHost';
import { SERVER_SIGNED_ACTS } from '@ui/services/signing';
import { ScanAcceptance } from '@ui/panels/scan/ScanAcceptance';
import { AnalysisActions } from '@ui/panels/analysis/AnalysisActions';
import { usePaletteStore, useStore } from '@ui/store';
import { getCommand } from '@core/commands/registry';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const dispatch = vi.fn();
let signBodies: Array<Record<string, unknown>> = [];

function stubBackend(): void {
  signBodies = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/signing/keys'))
      return Promise.resolve(new Response(JSON.stringify({ keys: [{ keyId: 'k-1', userId: 'u-1', name: 'J. Example', trusted: true }] })));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    signBodies.push(body);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          signature: { alg: 'Ed25519', keyId: 'k-1', publicKey: 'a'.repeat(64), signature: 'b'.repeat(128), nonce: body['nonce'] },
        }),
      ),
    );
  });
}

async function signInDialog(): Promise<void> {
  await screen.findByText(/J. Example/);
  fireEvent.change(screen.getByTestId('sign-passphrase'), { target: { value: 'a long passphrase' } });
  fireEvent.click(screen.getByTestId('sign-confirm'));
}

beforeEach(() => {
  vi.clearAllMocks();
  usePaletteStore.setState({ open: false, pendingCommand: null, pendingParams: null, signing: null, result: null });
  useStore.setState({ document: createEmptyDocument(), dispatch });
});

describe('the desktop-signed acts', () => {
  it('every act of the list is a registered command that takes a confirmation', () => {
    expect(SERVER_SIGNED_ACTS.size).toBe(10);
    for (const name of SERVER_SIGNED_ACTS) expect(getCommand(name)?.paramsSchema.properties, name).toHaveProperty('confirmation');
  });

  it('a gated command run from the palette form is signed first: nothing is dispatched until the signature exists, and the command gets it as confirmation', async () => {
    stubBackend();
    render(
      <>
        <CommandPalette />
        <SignedActHost />
      </>,
    );
    const params = { itemKey: 'galvanic:a|b', decision: 'accepted', justification: 'sealed per note 4' };
    act(() => usePaletteStore.getState().openCommand('accept_corrosion_item', params));
    fireEvent.click(screen.getByRole('button', { name: /^Run/ }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(usePaletteStore.getState().signing).toMatchObject({ command: 'accept_corrosion_item', params });
    await signInDialog();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(signBodies[0]).toMatchObject({ kind: 'act', keyId: 'k-1', command: 'accept_corrosion_item', params });
    expect(String(signBodies[0]?.['nonce']).length).toBeGreaterThanOrEqual(8);
    expect(dispatch).toHaveBeenCalledWith(
      'accept_corrosion_item',
      { ...params, confirmation: expect.objectContaining({ alg: 'Ed25519', nonce: signBodies[0]?.['nonce'] }) },
      expect.anything(),
    );
    expect(usePaletteStore.getState().signing).toBeNull();
  });

  it('a refused signature (wrong passphrase) shows the reason and never dispatches', async () => {
    vi.stubGlobal('fetch', (url: string) =>
      Promise.resolve(
        String(url).endsWith('/signing/keys')
          ? new Response(JSON.stringify({ keys: [{ keyId: 'k-1', userId: 'u-1', name: 'J. Example', trusted: true }] }))
          : new Response(JSON.stringify({ error: 'The key could not sign: wrong passphrase, or the key is revoked.' }), { status: 403 }),
      ),
    );
    render(<SignedActHost />);
    act(() => usePaletteStore.getState().requestSigning({ command: 'dispose_bond_check', params: { pathId: 'p1' } }));
    await signInDialog();
    expect((await screen.findByTestId('sign-error')).textContent).toMatch(/wrong passphrase/);
    expect(dispatch).not.toHaveBeenCalled();
    expect(usePaletteStore.getState().signing).not.toBeNull();
  });

  it('a host-stamped act (issue_pid_sheet) is dispatched with the `at` the backend stamped and signed', async () => {
    vi.stubGlobal('fetch', (url: string) =>
      Promise.resolve(
        String(url).endsWith('/signing/keys')
          ? new Response(JSON.stringify({ keys: [{ keyId: 'k-1', userId: 'u-1', name: 'J. Example', trusted: true }] }))
          : new Response(
              JSON.stringify({ signature: { alg: 'Ed25519', keyId: 'k-1', signature: 'b'.repeat(128) }, at: '2026-11-29T10:00:00.000Z' }),
            ),
      ),
    );
    render(<SignedActHost />);
    const params = { sheet: 'PID-001', status: 'issued_for_construction', revision: 'A' };
    act(() => usePaletteStore.getState().requestSigning({ command: 'issue_pid_sheet', params }));
    await signInDialog();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({ ...params, at: '2026-11-29T10:00:00.000Z' });
  });
});

describe('ScanAcceptance', () => {
  const scanDoc = (): CadDocument =>
    ({
      ...createEmptyDocument(),
      scan: {
        clouds: {},
        cloudOrder: [],
        crops: {},
        registrations: {
          'reg-1.1': { id: 'reg-1.1', status: 'computed' },
          'reg-1.2': { id: 'reg-1.2', status: 'accepted', acceptedBy: { signer: 'u-1', signatureId: 'sig-1' } },
        },
        extractions: { 'ext-2.1': { id: 'ext-2.1', kind: 'pipe', status: 'computed' } },
      },
    }) as unknown as CadDocument;

  it('lists registrations and extractions; only a not yet accepted record offers Accept, which signs the record id and dispatches with the signature', async () => {
    stubBackend();
    useStore.setState({ document: scanDoc() });
    render(<ScanAcceptance />);
    expect(screen.getByTestId('scan-acceptance-status-reg-1.2').textContent).toBe('accepted');
    expect(screen.queryByTestId('scan-accept-reg-1.2')).toBeNull();
    fireEvent.click(screen.getByTestId('scan-accept-ext-2.1'));
    await signInDialog();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalled());
    expect(signBodies[0]).toMatchObject({ kind: 'act', command: 'accept_asbuilt_extraction', params: { extractionId: 'ext-2.1' } });
    expect(dispatch).toHaveBeenCalledWith('accept_asbuilt_extraction', {
      extractionId: 'ext-2.1',
      confirmation: expect.objectContaining({ keyId: 'k-1' }),
    });
  });

  it('renders nothing without a record', () => {
    render(<ScanAcceptance />);
    expect(screen.queryByText('Acceptance')).toBeNull();
  });
});

describe('thermal limit disposition', () => {
  const analysisCase = (thermal: boolean): Parameters<typeof AnalysisActions>[0]['analysisCase'] =>
    ({ id: 'an-1.1', ...(thermal ? { thermal: { limits: {}, dispositions: {} } } : {}) }) as unknown as Parameters<
      typeof AnalysisActions
    >[0]['analysisCase'];

  it('a thermal case opens the dispose_thermal_limit form preset with the case; another case has no such button', () => {
    const { unmount } = render(<AnalysisActions analysisCase={analysisCase(false)} />);
    expect(screen.queryByTestId('analysis-thermal-disposition')).toBeNull();
    unmount();
    render(<AnalysisActions analysisCase={analysisCase(true)} />);
    fireEvent.click(screen.getByTestId('analysis-thermal-disposition'));
    expect(usePaletteStore.getState()).toMatchObject({
      open: true,
      pendingCommand: 'dispose_thermal_limit',
      pendingParams: { analysisId: 'an-1.1' },
    });
  });
});
