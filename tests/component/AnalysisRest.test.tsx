import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react';
import { useStore, useLayoutStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { AnalysisPanel } from '@ui/panels/analysis/AnalysisPanel';
import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { localDispatch } from '../helpers/storeTestHelpers';

type Patch = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  state: null as string | null,
  casePatch: {} as Record<string, unknown>,
  idealization: null as Record<string, unknown> | null,
  margins: null as null | { isError: boolean; summary: string; data: unknown },
}));

const loadCases = [
  {
    name: 'LC1',
    category: 'limit',
    maxVonMises: { value: 250, at: [0, 0, 0], entityId: 'x' },
    maxDisplacement: { value: 0.125, at: [0, 0, 0] },
  },
];

vi.mock('@ui/services/localQuery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ui/services/localQuery')>();
  return {
    ...actual,
    runQuery: (command: string, params: Record<string, unknown> = {}): ReturnType<typeof actual.runQuery> => {
      if (command === 'compute_margins' && mocks.margins !== null) {
        const { summary, data, isError } = mocks.margins;
        return { document: useStore.getState().document, summary, affected: [], data, ...(isError ? { rejected: true } : {}) };
      }
      if (command === 'margin_disposition_payload' && mocks.margins !== null)
        return { document: useStore.getState().document, summary: 'ok', affected: [], data: { payloadSha256: 'c'.repeat(64) } };
      if (command === 'describe_analysis' && mocks.state !== null) {
        const real = actual.runQuery(command, params);
        const data = real.data as { analyses?: Patch[]; case?: { parts: Record<string, unknown> } };
        if (params['analysisId'] === undefined)
          return { ...real, data: { ...data, analyses: (data.analyses ?? []).map((entry) => ({ ...entry, state: mocks.state })) } };
        const parts = Object.fromEntries(Object.keys(data.case?.parts ?? {}).map((id) => [id, mocks.idealization ?? { kind: 'solid' }]));
        return { ...real, data: { ...data, state: mocks.state, case: { ...data.case, parts, ...mocks.casePatch } } };
      }
      return actual.runQuery(command, params);
    },
  };
});

const originalDispatch = useStore.getInitialState().dispatch;
let dispatched: Array<{ name: string; params: Record<string, unknown> }> = [];

function seedAnalysis(): string {
  const box = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
  const created = localDispatch('create_analysis', { name: 'Bracket under load', analysisType: 'static' }).affected[0]!;
  localDispatch('set_part_idealization', { analysisId: created, entityId: box });
  localDispatch('add_fea_constraint', {
    analysisId: created,
    name: 'base',
    kind: 'fixed',
    target: { entityId: box, facesNear: [[5, 10, 0]] },
  });
  localDispatch('add_fea_load', {
    analysisId: created,
    name: 'tip',
    kind: 'force',
    loadCase: 'LC1',
    vector: [0, 0, -500],
    target: { entityId: box, facesNear: [[5, 10, 30]] },
  });
  return created;
}

const solvedStatic = (extra: Patch = {}): void => {
  mocks.state = 'solved';
  mocks.casePatch = { type: 'static', results: { loadCases, units: 'N-mm-t-s' }, ...extra };
};

const marginRow = (extra: Patch): Patch => ({
  rowId: 'r1',
  part: 'wing_skin',
  region: 'part',
  loadCase: 'LC1',
  check: 'ultimate',
  criterion: 'von_mises',
  appliedMPa: 120,
  allowableMPa: 310,
  ms: 0.72,
  status: 'PASS',
  statusLabel: 'PASS',
  disposition: 'none',
  singular: false,
  ...extra,
});

describe('AnalysisPanel FEA-REST UI', () => {
  beforeEach(() => {
    cleanup();
    mocks.state = null;
    mocks.casePatch = {};
    mocks.idealization = null;
    mocks.margins = null;
    dispatched = [];
    useStore.setState({
      dispatch: (name, params) => {
        dispatched.push({ name, params: (params ?? {}) as Record<string, unknown> });
        localDispatch(name, params);
      },
    });
    useStore.getState().setDocument(createEmptyDocument());
    useAnalysisViewStore.getState().setActive(null);
    useLayoutStore.setState({ sidebarTab: 'objects', sidebarOpen: true });
  });

  afterEach(() => useStore.setState({ dispatch: originalDispatch }));

  it('shows "not meshed" for an unmeshed case', () => {
    seedAnalysis();
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-state-badge').textContent).toBe('not meshed');
  });

  it.each([
    ['stale', /set-up changed/],
    ['untrusted', /does not match its result files/],
    ['missing', /not on this machine/],
  ])('marks a %s case with warning styling and a one-line meaning', (state, meaning) => {
    seedAnalysis();
    mocks.state = state;
    render(<AnalysisPanel />);
    const badge = screen.getByTestId('analysis-state-badge');
    expect(badge.textContent).toBe(state);
    expect(badge.className).toContain('analysis__state-badge--warning');
    expect(screen.getByTestId('analysis-state-meaning').textContent).toMatch(meaning);
    expect(screen.getAllByTestId(/^analysis-state-/).some((el) => el.getAttribute('data-state') === state)).toBe(true);
  });

  it('describes a shell with thickness, offset and laminate, and mesh controls with bonding', () => {
    seedAnalysis();
    mocks.state = 'meshed';
    mocks.idealization = {
      kind: 'shell',
      thickness: 2,
      offset: 'top',
      midsurface: { maxThickness: 5, angularTolDeg: 5 },
      laminate: { compositePartId: 'layup_1' },
    };
    mocks.casePatch = {
      mesh: {
        mesher: 'netgen',
        elementFamily: 'shell_quad',
        order: 2,
        globalSize: 4,
        refinements: [],
        optimize: 'default',
        bonding: 'conformal',
      },
    };
    render(<AnalysisPanel />);
    const parts = screen.getByLabelText('Parts');
    expect(parts.textContent).toContain('shell · thickness 2 mm · offset top · laminate layup_1');
    expect(screen.getByText(/shell_quad · order 2 · size 4 · bonding conformal/)).toBeTruthy();
  });

  it('describes a plane stress part with its thickness', () => {
    seedAnalysis();
    mocks.state = 'meshed';
    mocks.idealization = { kind: 'plane_stress', thickness: 1.5, sourceFacesNear: [] };
    render(<AnalysisPanel />);
    expect(screen.getByLabelText('Parts').textContent).toContain('plane stress · thickness 1.5 mm');
  });

  it('summarises the peaks per load case of a solved case', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = { isError: true, summary: 'x', data: null };
    render(<AnalysisPanel />);
    const summary = screen.getByTestId('analysis-result-summary');
    expect(summary.textContent).toContain('LC1');
    expect(summary.textContent).toContain('max von Mises250 MPa');
    expect(summary.textContent).toContain('max displacement0.125');
    expect(screen.queryByTestId('analysis-load-case-row-LC1')).toBeNull();
  });

  it('compares load cases as bars, marks the governing one and plots the picked one', () => {
    const id = seedAnalysis();
    const lc2 = { ...loadCases[0], name: 'LC2', maxVonMises: { value: 400, at: [0, 0, 0], entityId: 'x' } };
    solvedStatic({ results: { loadCases: [...loadCases, lc2], units: 'N-mm-t-s' } });
    mocks.margins = { isError: true, summary: 'x', data: null };
    render(<AnalysisPanel />);
    const governing = screen.getByTestId('analysis-load-case-row-LC2');
    expect(governing.textContent).toContain('governs');
    expect(screen.getByTestId('analysis-load-case-row-LC1').textContent).not.toContain('governs');
    expect(screen.getByTestId('analysis-load-case-row-LC1').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(governing);
    expect(useAnalysisViewStore.getState().loadCase).toBe('LC2');
    expect(governing.getAttribute('aria-pressed')).toBe('true');
    expect(dispatched.at(-1)).toMatchObject({ name: 'set_result_view', params: { analysisId: id, loadCase: 'LC2' } });
  });

  it('switches the plot view with one click', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = { isError: true, summary: 'x', data: null };
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-view-iso').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('analysis-view-top'));
    expect(screen.getByTestId('analysis-view-top').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('analysis-view-iso').getAttribute('aria-pressed')).toBe('false');
  });

  it('reads the margins worst first and filters them by status', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = {
      isError: false,
      summary: 'compute_margins: ok',
      data: {
        minMs: -0.2,
        reviewRequired: true,
        warnings: [],
        rows: [
          marginRow({ rowId: 'pass-high', ms: 2 }),
          marginRow({ rowId: 'pass-low', ms: 0.3 }),
          marginRow({ rowId: 'fail', ms: -0.2, status: 'FAIL', statusLabel: 'FAIL', appliedMPa: 400 }),
          marginRow({ rowId: 'na', ms: null, appliedMPa: null, status: 'NOT_ASSESSED', statusLabel: 'NOT ASSESSED' }),
        ],
      },
    };
    render(<AnalysisPanel />);
    const order = within(screen.getByTestId('analysis-margins-regular'))
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('data-testid'));
    expect(order).toEqual(['analysis-margin-fail', 'analysis-margin-na', 'analysis-margin-pass-low', 'analysis-margin-pass-high']);
    expect(within(screen.getByTestId('analysis-margin-fail')).getByRole('img').getAttribute('aria-label')).toBe(
      '125 % of the allowable used, safety factor included',
    );
    expect(screen.getByTestId('analysis-margins-filter-pass').textContent).toBe('Pass 2');
    expect(screen.queryByTestId('analysis-margins-filter-marginal')).toBeNull();
    fireEvent.click(screen.getByTestId('analysis-margins-filter-fail'));
    expect(screen.getByTestId('analysis-margins-filter-fail').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('analysis-margin-fail')).toBeTruthy();
    expect(screen.queryByTestId('analysis-margin-pass-low')).toBeNull();
    fireEvent.click(screen.getByTestId('analysis-margins-filter-fail'));
    expect(screen.getByTestId('analysis-margins-filter-all').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('analysis-margin-pass-low')).toBeTruthy();
  });

  it('renders the margins table with an accepted FAIL, a pending row and a singular row apart', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = {
      isError: false,
      summary: 'compute_margins: ok',
      data: {
        minMs: -0.12,
        reviewRequired: true,
        warnings: ['FEA_MARGINAL_BAND_UNSET: no marginalBand given, so no row is MARGINAL'],
        rows: [
          marginRow({ rowId: 'r1' }),
          marginRow({ rowId: 'r2', ms: -0.12, status: 'FAIL', statusLabel: 'FAIL (accepted)', disposition: 'accepted', fibre: 'bottom' }),
          marginRow({
            rowId: 'r3',
            ms: -0.3,
            status: 'FAIL',
            statusLabel: 'FAIL (pending human disposition)',
            disposition: 'pending_human',
          }),
          marginRow({
            rowId: 'r4',
            part: 'bracket',
            singular: true,
            appliedMPa: 900,
            ms: -0.6,
            status: 'FAIL',
            statusLabel: 'FAIL',
            disposition: 'pending_human',
          }),
        ],
      },
    };
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-margins-min').textContent).toBe('Min MS -0.12');
    expect(screen.getByTestId('analysis-margins-review').textContent).toContain('not approved');
    expect(screen.getByTestId('analysis-margins-warnings').textContent).toContain('FEA_MARGINAL_BAND_UNSET');
    const first = screen.getByTestId('analysis-margin-r1');
    expect(first.textContent).toContain('120 MPa');
    expect(first.textContent).toContain('310 MPa');
    expect(first.textContent).toContain('0.72');
    const accepted = screen.getByTestId('analysis-margin-r2');
    expect(accepted.textContent).toContain('FAIL (accepted)');
    expect(accepted.textContent).toContain('bottom fibre');
    expect(accepted.textContent).toContain('accepted');
    expect(screen.getByTestId('analysis-margin-r3').textContent).toContain('pending human review');
    const singular = screen.getByTestId('analysis-margins-singular');
    expect(within(singular).getByTestId('analysis-margin-r4')).toBeTruthy();
    expect(singular.textContent).toContain('Singular zones');
    expect(within(screen.getByTestId('analysis-margins-regular')).getByTestId('analysis-margin-r1')).toBeTruthy();
    expect(within(singular).queryByTestId('analysis-margin-r1')).toBeNull();
    expect(singular.textContent).not.toContain('re-entrant');
  });

  it('reads the singularity screening object and warns when only a singular row fails', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = {
      isError: false,
      summary: 'compute_margins: ok',
      data: {
        minMs: 0.4,
        reviewRequired: true,
        warnings: [],
        singularScreening: { radius: { value: 0.2, unit: 'mm', defaulted: true }, excludedNodes: 3 },
        rows: [marginRow({ rowId: 'r1' }), marginRow({ rowId: 'r2', singular: true, ms: -0.5, status: 'FAIL', statusLabel: 'FAIL' })],
      },
    };
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-margins-min').className).toContain('panel__status--warn');
    const screening = screen.getByTestId('analysis-margins-screening').textContent ?? '';
    expect(screening).toContain('radius 0.2 mm (llull default), 3 node(s) excluded');
    expect(screening).toContain('sharp inner corner is reported under Checks');
  });

  it('FR-INT-06: a not-assessed row names its reason (FEA_MESH_INADEQUATE) and the part, not only a tone', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = {
      isError: false,
      summary: 'compute_margins: NOT ASSESSED',
      data: {
        minMs: null,
        reviewRequired: true,
        warnings: ["FEA_MESH_INADEQUATE: part 'wing_skin': 1.2 element layer(s) through the wall (C3D4 needs 4)"],
        rows: [
          marginRow({
            rowId: 'r1',
            ms: null,
            applied: null,
            status: 'NOT_ASSESSED',
            statusLabel: 'NOT ASSESSED (inadequate mesh)',
            code: 'FEA_MESH_INADEQUATE',
          }),
        ],
      },
    };
    render(<AnalysisPanel />);
    const row = screen.getByTestId('analysis-margin-r1');
    expect(row.textContent).toContain('NOT ASSESSED (inadequate mesh)');
    const reason = within(row).getByTestId('analysis-margin-reason-r1');
    expect(reason.textContent).toContain('FEA_MESH_INADEQUATE');
    expect(reason.textContent).toContain('wing_skin');
    expect(screen.getByTestId('analysis-margins-warnings').textContent).toContain('FEA_MESH_INADEQUATE');
    expect(screen.queryByTestId('analysis-margin-reason-r2')).toBeNull();
  });

  it('shows the refusal of compute_margins', () => {
    seedAnalysis();
    solvedStatic();
    mocks.margins = { isError: true, summary: 'compute_margins rejected: FEA_MATERIAL_NO_ALLOWABLE: part has no material', data: null };
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-margins-refused').textContent).toContain('FEA_MATERIAL_NO_ALLOWABLE');
    expect(screen.queryByTestId('analysis-margins-table')).toBeNull();
  });

  it('records the result view on the case when the field and the load case change', () => {
    const id = seedAnalysis();
    solvedStatic();
    render(<AnalysisPanel />);
    fireEvent.change(screen.getByTestId('analysis-field'), { target: { value: 'u_mag' } });
    expect(dispatched.at(-1)).toEqual({ name: 'set_result_view', params: { analysisId: id, field: 'u_mag' } });
    expect(useAnalysisViewStore.getState().field).toBe('u_mag');
    fireEvent.change(screen.getByTestId('analysis-scale'), { target: { value: '5' } });
    fireEvent.blur(screen.getByTestId('analysis-scale'));
    expect(dispatched.at(-1)?.params).toEqual({ analysisId: id, field: 'u_mag', deformationScale: 5 });
    expect(useStore.getState().document.analysis?.cases[id]?.view).toMatchObject({ field: 'u_mag', deformationScale: 5 });
  });

  it('initialises the selector from the recorded view', () => {
    const id = seedAnalysis();
    localDispatch('set_result_view', { analysisId: id, field: 's_xx', loadCase: 'LC1', deformationScale: 3 });
    dispatched = [];
    solvedStatic();
    render(<AnalysisPanel />);
    expect((screen.getByTestId('analysis-field') as HTMLSelectElement).value).toBe('s_xx');
    expect((screen.getByTestId('analysis-scale') as HTMLInputElement).value).toBe('3');
    expect(dispatched.filter((call) => call.name === 'set_result_view')).toHaveLength(0);
  });

  it('sets the margin band through set_margin_band and clears it when empty', () => {
    const id = seedAnalysis();
    render(<AnalysisPanel />);
    fireEvent.change(screen.getByTestId('analysis-margin-band'), { target: { value: '0.1' } });
    fireEvent.click(screen.getByTestId('analysis-set-margin-band'));
    expect(dispatched.at(-1)).toEqual({ name: 'set_margin_band', params: { analysisId: id, marginalBand: 0.1 } });
    expect(useStore.getState().document.analysis?.cases[id]?.marginalBand).toBe(0.1);
    fireEvent.change(screen.getByTestId('analysis-margin-band'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('analysis-set-margin-band'));
    expect(dispatched.at(-1)).toEqual({ name: 'set_margin_band', params: { analysisId: id } });
    fireEvent.change(screen.getByTestId('analysis-margin-band'), { target: { value: '-1' } });
    expect((screen.getByTestId('analysis-set-margin-band') as HTMLButtonElement).disabled).toBe(true);
  });

  it('deletes the analysis only after the confirm step', () => {
    const id = seedAnalysis();
    render(<AnalysisPanel />);
    fireEvent.click(screen.getByTestId('analysis-delete'));
    expect(dispatched.some((call) => call.name === 'delete_analysis')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(dispatched.at(-1)).toEqual({ name: 'delete_analysis', params: { analysisId: id } });
    expect(useStore.getState().document.analysis?.cases[id]).toBeUndefined();
  });

  it('explains that there is nothing to sign with when the backend holds no signing key (or is unreachable)', async () => {
    seedAnalysis();
    vi.stubGlobal('fetch', () => Promise.reject(new Error('ECONNREFUSED')));
    render(<AnalysisPanel />);
    const button = screen.getByTestId('analysis-disposition') as HTMLButtonElement;
    expect(button.title).toContain('signing key');
    fireEvent.click(button);
    expect(await screen.findByTestId('disposition-no-key')).toBeTruthy();
    expect((screen.getByTestId('disposition-sign') as HTMLButtonElement).disabled).toBe(true);
    expect(dispatched.some((call) => call.name === 'dispose_margin')).toBe(false);
    vi.unstubAllGlobals();
  });

  it('signs a FAIL row with a local key and dispatches dispose_margin with that signature as its confirmation param', async () => {
    const id = seedAnalysis();
    mocks.margins = {
      isError: false,
      summary: 'ok',
      data: {
        minMs: -0.1,
        resultsHash: 'r'.repeat(64),
        rows: [
          {
            rowId: 'r1',
            rowKey: 'k1',
            part: 'bracket',
            region: 'bulk',
            loadCase: 'LC1',
            check: 'yield',
            criterion: 'von Mises',
            status: 'FAIL',
            ms: -0.1,
            appliedMPa: 300,
            allowableMPa: 270,
          },
          {
            rowId: 'r2',
            rowKey: 'k2',
            part: 'bracket',
            region: 'bulk',
            loadCase: 'LC1',
            check: 'ultimate',
            criterion: 'von Mises',
            status: 'PASS',
            ms: 0.4,
            appliedMPa: 100,
            allowableMPa: 270,
          },
        ],
      },
    };
    const sent: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/signing/keys'))
        return Promise.resolve(
          new Response(JSON.stringify({ keys: [{ keyId: 'k-1', userId: 'u-1', name: 'J. Example' }] }), { status: 200 }),
        );
      sent.push({ url: String(url), body: JSON.parse(String(init?.body)) as unknown });
      return Promise.resolve(
        new Response(
          JSON.stringify({ signature: { alg: 'Ed25519', keyId: 'k-1', publicKey: 'a'.repeat(64), signature: 'b'.repeat(128) } }),
          { status: 200 },
        ),
      );
    });
    render(<AnalysisPanel />);
    fireEvent.click(screen.getByTestId('analysis-disposition'));
    expect(await screen.findByTestId('disposition-row')).toBeTruthy();
    expect(within(screen.getByTestId('disposition-row')).queryByText(/r2/)).toBeNull();
    expect((screen.getByTestId('disposition-sign') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('disposition-justification'), { target: { value: 'tested at 1.5 limit' } });
    fireEvent.change(screen.getByTestId('disposition-passphrase'), { target: { value: 'pw' } });
    await screen.findByText(/J. Example/);
    fireEvent.click(screen.getByTestId('disposition-sign'));
    await vi.waitFor(() => expect(dispatched.some((call) => call.name === 'dispose_margin')).toBe(true));
    const call = dispatched.find((entry) => entry.name === 'dispose_margin');
    expect(call?.params).toMatchObject({ analysisId: id, rowId: 'r1', decision: 'accepted', justification: 'tested at 1.5 limit' });
    expect(call?.params['confirmation']).toMatchObject({ alg: 'Ed25519', keyId: 'k-1' });
    expect(call?.params).not.toHaveProperty('signature');
    expect(sent[0]?.body).toMatchObject({ keyId: 'k-1', passphrase: 'pw' });
    expect(String((sent[0]?.body as { payloadSha256: string }).payloadSha256)).toMatch(/^[0-9a-f]{64}$/);
    vi.unstubAllGlobals();
  });

  it('shows the signing error and dispatches nothing when the key cannot sign', async () => {
    seedAnalysis();
    mocks.margins = {
      isError: false,
      summary: 'ok',
      data: {
        minMs: -0.1,
        resultsHash: 'r'.repeat(64),
        rows: [
          {
            rowId: 'r1',
            rowKey: 'k1',
            part: 'bracket',
            region: 'bulk',
            loadCase: 'LC1',
            check: 'yield',
            criterion: 'von Mises',
            status: 'FAIL',
            ms: -0.1,
          },
        ],
      },
    };
    vi.stubGlobal('fetch', (url: string) =>
      Promise.resolve(
        String(url).endsWith('/signing/keys')
          ? new Response(JSON.stringify({ keys: [{ keyId: 'k-1', userId: 'u-1', name: 'J. Example' }] }), { status: 200 })
          : new Response(JSON.stringify({ error: 'The key could not sign: wrong passphrase, or the key is revoked.' }), { status: 403 }),
      ),
    );
    render(<AnalysisPanel />);
    fireEvent.click(screen.getByTestId('analysis-disposition'));
    await screen.findByText(/J. Example/);
    fireEvent.change(screen.getByTestId('disposition-justification'), { target: { value: 'why' } });
    fireEvent.change(screen.getByTestId('disposition-passphrase'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('disposition-sign'));
    expect((await screen.findByTestId('disposition-error')).textContent).toContain('wrong passphrase');
    expect(dispatched.some((call) => call.name === 'dispose_margin')).toBe(false);
    vi.unstubAllGlobals();
  });
});
