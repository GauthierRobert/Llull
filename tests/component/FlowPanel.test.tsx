import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { useStore } from '@ui/store';
import { useFlowViewStore } from '@ui/store/flowViewStore';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { FlowPanel } from '@ui/panels/flow/FlowPanel';
import { CfdLegend } from '@ui/viewport/3d/cfd/CfdLegend';
import { recordedGridStudy } from '../unit/aero/cfd/studyFixtures';
import { sliceBytes, streamlinesBytes, surfaceBytes } from '../helpers/cfdFiles';
import { useJobProgressStore } from '@ui/store/jobProgressStore';
import { localDispatch } from '../helpers/storeTestHelpers';

const mocks = vi.hoisted(() => ({ report: null as Record<string, unknown> | null, post: vi.fn(), fetch: vi.fn() }));

vi.mock('@ui/store/serverCommands', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ui/store/serverCommands')>()),
  postExchange: mocks.post,
  postCommand: (name: string) => Promise.resolve({ summary: `${name}: ok`, affected: [], isError: false, data: mocks.report }),
}));

vi.mock('@ui/services/localQuery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ui/services/localQuery')>();
  return {
    ...actual,
    runQuery: (command: string, params: Record<string, unknown> = {}): ReturnType<typeof actual.runQuery> =>
      command === 'cfd_report' && mocks.report !== null
        ? { document: useStore.getState().document, summary: 'cfd_report: ok', affected: [], data: mocks.report }
        : actual.runQuery(command, params),
  };
});

const REPORT = {
  stale: false,
  staleReasons: [],
  bundleVerified: true,
  trusted: true,
  warnings: [],
  convergence: {
    converged: true,
    steps: 1200,
    averagedSteps: 400,
    history: [
      { step: 100, cd: 0.9 },
      { step: 200, cd: 0.7 },
      { step: 300, cd: 0.65 },
    ],
    warnings: [],
  },
};

let dispatch = vi.fn();
let recorded: CadDocument;
const resultHashOf = (doc: CadDocument): string => doc.cfd?.results['c1']?.resultsHash ?? '';
let RESULT_HASH = '';

function load(patch: (doc: CadDocument) => CadDocument = (doc) => doc): void {
  useStore.getState().setDocument(patch(recorded));
}

/** The recorded case on a grid fine enough for its forces to be shown. */
const fineGrid = (doc: CadDocument): CadDocument => {
  const flowCase = doc.cfd?.cases['c1'];
  if (doc.cfd === undefined || flowCase === undefined) throw new Error('fixture has no case');
  return { ...doc, cfd: { ...doc.cfd, cases: { ...doc.cfd.cases, c1: { ...flowCase, cellsPerReferenceLength: 64 } } } };
};

const withStudy =
  (patch: Record<string, unknown>) =>
  (doc: CadDocument): CadDocument => {
    const study = doc.cfd?.studies?.['c1'];
    if (doc.cfd === undefined || study === undefined) throw new Error('fixture has no study');
    return { ...doc, cfd: { ...doc.cfd, studies: { c1: { ...study, ...patch } } } };
  };

beforeEach(() => {
  cleanup();
  mocks.report = null;
  mocks.post.mockReset();
  mocks.fetch.mockReset();
  vi.stubGlobal('fetch', mocks.fetch);
  useFlowViewStore.setState(useFlowViewStore.getInitialState(), true);
  useJobProgressStore.getState().clear();
  dispatch = vi.fn();
  recorded = recordedGridStudy().doc;
  RESULT_HASH = resultHashOf(recorded);
  useStore.getState().setDocument(createEmptyDocument());
  useStore.setState({ dispatch, liveStatus: 'disconnected' });
});

/** The new-case form is open while there is no case; with cases it is a collapsed section. */
const openNewCase = (): void => {
  if (screen.queryByTestId('flow-create') === null) fireEvent.click(screen.getByText('New flow study'));
};

describe('FlowPanel cases', () => {
  it('lists the cases with their state and deletes through a command', () => {
    load();
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-case-c1').textContent).toContain('c1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete flow case c1' }));
    expect(dispatch).toHaveBeenCalledWith('delete_cfd_case', { caseId: 'c1' });
  });

  it('gathers a new case from the selection and dispatches create_cfd_case', () => {
    const body = Object.keys(recorded.entities)[0] as string;
    useStore.getState().setDocument({ ...createEmptyDocument(), entities: recorded.entities, order: recorded.order, selection: [body] });
    render(<FlowPanel />);
    openNewCase();
    const create = screen.getByTestId('flow-create') as HTMLButtonElement;
    // The reference values come from the box around the body until others are typed.
    expect(create.disabled).toBe(false);
    fireEvent.change(screen.getByTestId('flow-speed'), { target: { value: '' } });
    expect(screen.getByTestId('flow-create-problem').textContent).toContain('Speed');
    fireEvent.change(screen.getByTestId('flow-speed'), { target: { value: '40' } });
    fireEvent.change(screen.getByTestId('flow-alpha'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('flow-area'), { target: { value: '0.8' } });
    fireEvent.change(screen.getByTestId('flow-length'), { target: { value: '1.2' } });
    fireEvent.change(screen.getByTestId('flow-cells'), { target: { value: '48' } });
    fireEvent.change(screen.getByTestId('flow-case-id'), { target: { value: 'wing' } });
    fireEvent.click(create);
    expect(dispatch).toHaveBeenCalledWith(
      'create_cfd_case',
      {
        id: 'wing',
        entityIds: [body],
        freestream: { speedMS: 40, altitudeM: 0, alphaDeg: 3 },
        reference: { areaM2: 0.8, lengthM: 1.2 },
        cellsPerReferenceLength: 48,
        domain: { rule: 'custom', box: expect.any(Object) as object },
      },
      { onResult: expect.any(Function) },
    );
  });

  it('asks for a selection before a case can be created (the form is open while there is no case)', () => {
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-create')).toBeTruthy();
    expect(screen.getByTestId('flow-create-problem').textContent).toContain('Select the parts');
  });
});

describe('FlowPanel new-case outcomes', () => {
  const answer =
    (changed: boolean, summary: string) =>
    (_name: string, _params: unknown, options?: { onResult?: (r: { changed: boolean; summary: string }) => void }) =>
      options?.onResult?.({ changed, summary });
  const fill = (): void => {
    openNewCase();
    fireEvent.change(screen.getByTestId('flow-area'), { target: { value: '0.8' } });
    fireEvent.change(screen.getByTestId('flow-length'), { target: { value: '1' } });
  };
  const withSelection = (): void => {
    const body = Object.keys(recorded.entities)[0] as string;
    useStore.getState().setDocument({ ...recorded, selection: [body] });
  };

  it('picks the new case only once the command succeeded', () => {
    withSelection();
    dispatch = vi.fn(answer(true, 'created'));
    useStore.setState({ dispatch });
    render(<FlowPanel />);
    fill();
    fireEvent.change(screen.getByTestId('flow-case-id'), { target: { value: 'wing' } });
    fireEvent.click(screen.getByTestId('flow-create'));
    expect(screen.queryByTestId('flow-create-refused')).toBeNull();
    // Online the case reaches the document a moment later: the pick waits for it, then lands on it.
    expect(useFlowViewStore.getState().caseId).toBe('c1');
    act(() => {
      const source = recorded.cfd?.cases['c1'];
      if (recorded.cfd === undefined || source === undefined) throw new Error('fixture');
      useStore
        .getState()
        .setDocument({ ...recorded, cfd: { ...recorded.cfd, cases: { ...recorded.cfd.cases, wing: { ...source, id: 'wing' } } } });
    });
    expect(useFlowViewStore.getState().caseId).toBe('wing');
  });

  it('keeps the pick and shows the refusal when create_cfd_case is refused', () => {
    withSelection();
    dispatch = vi.fn(answer(false, "create_cfd_case rejected: case 'c1' already exists"));
    useStore.setState({ dispatch });
    render(<FlowPanel />);
    fill();
    fireEvent.change(screen.getByTestId('flow-case-id'), { target: { value: 'c1' } });
    fireEvent.click(screen.getByTestId('flow-create'));
    expect(screen.getByTestId('flow-create-refused').textContent).toContain('already exists');
    expect(useFlowViewStore.getState().caseId).toBe('c1');
  });

  it('suggests an id no case uses', () => {
    load((doc) => {
      const cfd = doc.cfd;
      const source = cfd?.cases['c1'];
      if (cfd === undefined || source === undefined) throw new Error('fixture');
      return { ...doc, cfd: { cases: { 'flow-2': { ...source, id: 'flow-2' } }, results: {} } };
    });
    render(<FlowPanel />);
    openNewCase();
    expect((screen.getByTestId('flow-case-id') as HTMLInputElement).placeholder).toBe('flow-3');
  });

  it('falls back to a shown case when the picked one is deleted', () => {
    load();
    useFlowViewStore.setState({ caseId: 'gone' });
    render(<FlowPanel />);
    expect(useFlowViewStore.getState().caseId).toBe('c1');
  });
});

describe('FlowPanel solve and stop', () => {
  it('disables the solve with a reason while offline', () => {
    load();
    render(<FlowPanel />);
    expect((screen.getByTestId('flow-solve') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('flow-solve-reason').textContent).toContain('backend');
  });

  it('offers the accuracy study only on a grid that can be halved twice', () => {
    load();
    render(<FlowPanel />);
    expect(screen.queryByTestId('flow-grid-study')).toBeNull();
  });

  it('runs cfd_solve with the grid study and device, and stops it with cfd_stop', async () => {
    load(fineGrid);
    useStore.setState({ liveStatus: 'connected' });
    let finish: (value: unknown) => void = () => undefined;
    mocks.post.mockImplementation((name: string) =>
      name === 'cfd_solve'
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({ summary: 'cfd_stop c1: stopped 1 run', affected: [], isError: false }),
    );
    render(<FlowPanel />);
    fireEvent.click(screen.getByTestId('flow-grid-study'));
    fireEvent.click(screen.getByTestId('flow-solve'));
    expect(mocks.post).toHaveBeenCalledWith('cfd_solve', { caseId: 'c1', timeoutS: 86400, gridStudy: true, device: 'auto' });
    expect(screen.getByTestId('flow-progress').textContent).toContain('three grids');
    fireEvent.click(screen.getByTestId('flow-stop'));
    expect(mocks.post).toHaveBeenCalledWith('cfd_stop', { caseId: 'c1' });
    await waitFor(() => expect(screen.getByTestId('flow-stop-note').textContent).toContain('stopped 1 run'));
    await act(async () => {
      finish({ summary: 'cfd_solve c1: stopped', affected: [], isError: true, error: { code: 'CFD_CANCELLED', remediation: '' } });
    });
    expect(screen.getByTestId('flow-solve-summary').textContent).toContain('stopped');
    expect((screen.getByTestId('flow-solve') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the failure code and remediation of a refused solve', async () => {
    load();
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_solve c1: not watertight',
      affected: [],
      isError: true,
      error: { code: 'CFD_GEOMETRY_NOT_WATERTIGHT', remediation: 'close the body' },
    });
    render(<FlowPanel />);
    fireEvent.click(screen.getByTestId('flow-solve'));
    await waitFor(() => expect(screen.getByTestId('flow-solve-summary').textContent).toContain('not watertight'));
    expect(screen.getByText(/CFD_GEOMETRY_NOT_WATERTIGHT close the body/)).toBeTruthy();
  });
});

describe('FlowPanel result', () => {
  it('shows the coefficients, convergence, the drag history and the current badge', async () => {
    load(fineGrid);
    mocks.report = REPORT;
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-state').textContent).toBe('Current'));
    expect(screen.getByTestId('kpi-cd').textContent).toContain('Cd');
    expect(screen.getByTestId('flow-convergence').textContent).toContain('Converged after 1200 steps');
    expect(screen.getByTestId('flow-history')).toBeTruthy();
    expect(screen.queryByTestId('flow-stale')).toBeNull();
    expect(screen.getByTestId('workflow-step-solve').dataset['status']).toBe('done');
    expect(screen.getByTestId('workflow-step-view').getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByTestId('workflow-step-view'));
  });

  it('shows no forces for a grid too coarse for them, and says so', async () => {
    load();
    mocks.report = REPORT;
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-coarse').textContent).toContain('Detailed'));
    expect(screen.queryByTestId('kpi-cd')).toBeNull();
    expect(screen.queryByTestId('flow-history')).toBeNull();
  });

  it('flags a stale result with its reasons and keeps the numbers', async () => {
    load(fineGrid);
    mocks.report = {
      ...REPORT,
      stale: true,
      staleReasons: ['the case changed since the solve'],
      warnings: [{ code: 'CFD_RESULT_STALE', message: 'the case changed', remediation: 'solve again' }],
    };
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-stale').textContent).toContain('the case changed since the solve'));
    expect(screen.getByTestId('flow-state').textContent).toBe('Stale');
    expect(screen.getByTestId('flow-warnings').textContent).toContain('CFD_RESULT_STALE');
    expect(screen.getByTestId('kpi-cd')).toBeTruthy();
  });

  it('flags a result whose bundle is not in this store as unverified', async () => {
    load();
    mocks.report = { ...REPORT, bundleVerified: false, trusted: false };
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-unverified')).toBeTruthy());
    expect(screen.getByTestId('flow-state').textContent).toBe('Unverified');
  });

  it('a verified result on a grid too coarse for its forces says so, not that its bundle is missing', async () => {
    load();
    mocks.report = { ...REPORT, trusted: false };
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-state').textContent).toBe('Grid too coarse'));
    expect(screen.queryByTestId('flow-unverified')).toBeNull();
  });

  it('says a case with no result is not solved and offers nothing to draw yet', () => {
    load((doc) => (doc.cfd === undefined ? doc : { ...doc, cfd: { cases: doc.cfd.cases, results: {} } }));
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-case-c1').textContent).toContain('Not solved');
    expect(screen.queryByTestId('flow-result')).toBeNull();
    expect(screen.getByTestId('workflow-step-case').dataset['status']).toBe('done');
    expect(screen.getByTestId('workflow-step-solve').dataset['status']).toBe('todo');
    expect(screen.getByTestId('workflow-step-solve').getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('workflow-step-view').dataset['status']).toBe('optional');
    expect(screen.queryByTestId('flow-layers')).toBeNull();
  });

  it('draws the slice, the streamlines and the body colours by itself when a solve has just ended', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({ summary: 'refused', affected: [], isError: true, data: null });
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-show-all')).toBeDefined();
    expect(mocks.post).not.toHaveBeenCalled();
    act(() => useFlowViewStore.getState().setSolve('c1', { state: { status: 'done', summary: 'ok' }, stopNote: '' }));
    await waitFor(() =>
      expect(mocks.post.mock.calls.map(([tool]) => tool as string)).toEqual(['cfd_slice', 'cfd_streamlines', 'cfd_surface']),
    );
  });
});

describe('FlowPanel grid study', () => {
  it('shows the levels, observed order, GCI and the verified badge', () => {
    load();
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-study-badge').textContent).toBe('Verified');
    expect(screen.getByTestId('flow-study-levels').querySelectorAll('tbody tr')).toHaveLength(3);
    expect(Number(screen.getByTestId('flow-study-order').textContent)).toBeCloseTo(2, 1);
    expect(screen.getByTestId('flow-study-verdict').textContent).toMatch(/Fine-grid GCI of Cd: .* %/);
    expect(screen.queryByTestId('flow-study-stale')).toBeNull();
    const chart = within(screen.getByTestId('flow-study-chart')).getByRole('img');
    expect(chart.getAttribute('aria-label')).toMatch(/^Cd against cell size: .*; extrapolated /);
    expect(chart.querySelectorAll('.grid-chart__point')).toHaveLength(3);
    expect(chart.querySelector('.grid-chart__extrapolated')).not.toBeNull();
    const off = [0, 1, 2].map((index) => parseFloat(screen.getByTestId(`flow-study-off-${index}`).textContent ?? ''));
    expect(off[0]).toBeLessThan(off[2]!);
  });

  it('marks an unverified (replayed) study', () => {
    load(withStudy({ verified: false }));
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-study-badge').textContent).toBe('Unverified');
    expect(screen.getByTestId('flow-study').textContent).toContain('no number is trusted');
  });

  it('notes a stale study with the reasons cfd_report gives, even when the result itself is current', async () => {
    load();
    mocks.report = { ...REPORT, study: { stale: true, staleReasons: ['the flow surface changed since the solve'] } };
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-study-stale').textContent).toContain('the flow surface changed'));
    expect(screen.getByTestId('flow-state').textContent).toBe('Current');
  });

  it('shows no stale note when cfd_report says the study is current', async () => {
    load();
    mocks.report = { ...REPORT, study: { stale: false, staleReasons: [] } };
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-state').textContent).toBe('Current'));
    expect(screen.queryByTestId('flow-study-stale')).toBeNull();
  });

  it('reports a non-monotone study with no GCI', () => {
    load(
      withStudy({
        status: 'oscillatory',
        orderP: undefined,
        extrapolated: undefined,
        gci21Fine: undefined,
        gci32Fine: undefined,
        asymptoticRatio: undefined,
      }),
    );
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-study-verdict').textContent).toContain('Non-monotone');
    expect(screen.getByTestId('flow-study-verdict').textContent).toContain('no GCI');
    expect(screen.queryByTestId('flow-study-order')).toBeNull();
    expect(screen.queryByTestId('flow-study-off-0')).toBeNull();
    expect(screen.getByTestId('flow-study-chart').querySelector('.grid-chart__extrapolated')).toBeNull();
  });

  it('prints the absolute GCI when the fine value is zero and flags unconverged levels', () => {
    const study = recorded.cfd?.studies?.['c1'];
    load(
      withStudy({
        gci21Fine: undefined,
        relativeUndefined: true,
        gciAbs: 0.0123,
        levels: study?.levels.map((level, index) => ({ ...level, converged: index !== 0 })),
      }),
    );
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-study-verdict').textContent).toContain('absolute GCI 0.0123');
    expect(screen.getByTestId('flow-study-unconverged')).toBeTruthy();
    expect(screen.getByTestId('flow-study-chart').querySelectorAll('.grid-chart__point--unconverged')).toHaveLength(1);
  });
});

describe('FlowPanel state per case and stale layers', () => {
  const twoCases = (doc: CadDocument): CadDocument => {
    const source = doc.cfd?.cases['c1'];
    if (doc.cfd === undefined || source === undefined) throw new Error('fixture');
    return { ...doc, cfd: { ...doc.cfd, cases: { ...doc.cfd.cases, c2: { ...source, id: 'c2' } } } };
  };

  it('opens the case left open when the panel is shown again', () => {
    load(twoCases);
    const first = render(<FlowPanel />);
    fireEvent.click(within(screen.getByTestId('flow-case-c2')).getByRole('button', { name: 'Flow case c2' }));
    first.unmount();
    expect(useFlowViewStore.getState().caseId).toBeNull();
    render(<FlowPanel />);
    expect(useFlowViewStore.getState().caseId).toBe('c2');
  });

  it('keeps a running solve while another case is picked', () => {
    load(twoCases);
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockReturnValue(new Promise(() => undefined));
    render(<FlowPanel />);
    fireEvent.click(screen.getByTestId('flow-solve'));
    expect(screen.getByTestId('flow-progress')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('flow-case-c2')).getByRole('button', { name: 'Flow case c2' }));
    expect(screen.queryByTestId('flow-progress')).toBeNull();
    fireEvent.click(within(screen.getByTestId('flow-case-c1')).getByRole('button', { name: 'Flow case c1' }));
    expect(screen.getByTestId('flow-progress')).toBeTruthy();
  });

  it('derives the elapsed time from the stored start, so closing and reopening the panel keeps it right', () => {
    load();
    useStore.setState({ liveStatus: 'connected' });
    useFlowViewStore.getState().setSolve('c1', { state: { status: 'running', startedAt: Date.now() - 42_000, gridStudy: false } });
    const view = render(<FlowPanel />);
    expect(screen.getByTestId('flow-progress').textContent).toMatch(/4[23] s elapsed/);
    view.unmount();
    render(<FlowPanel />);
    expect(screen.getByTestId('flow-progress').textContent).toMatch(/4[23] s elapsed/);
  });

  it('forgets the solve state of cases that no longer exist', () => {
    load();
    const done = { state: { status: 'done', summary: 'ok' } } as const;
    useFlowViewStore.getState().setSolve('c1', done);
    useFlowViewStore.getState().setSolve('deleted', done);
    render(<FlowPanel />);
    expect(Object.keys(useFlowViewStore.getState().solves)).toEqual(['c1']);
  });

  const slice = {
    caseId: 'c1',
    file: {
      samples: 2,
      origin: [0, 0, 0] as [number, number, number],
      axisU: [1, 0, 0] as [number, number, number],
      axisV: [0, 1, 0] as [number, number, number],
      spacingM: 1,
      field: 'speed',
      values: new Float32Array(4),
      range: { min: 0, max: 1 },
    },
  };

  it('drops a drawn layer sampled from another result and keeps one of the current result', () => {
    load();
    useFlowViewStore.setState({ caseId: 'c1', slice: { status: 'ready', value: { ...slice, resultsHash: RESULT_HASH } } });
    const view = render(<FlowPanel />);
    expect(useFlowViewStore.getState().slice.status).toBe('ready');
    view.unmount();
    useFlowViewStore.setState({ caseId: 'c1', slice: { status: 'ready', value: { ...slice, resultsHash: 'older' } } });
    render(<FlowPanel />);
    expect(useFlowViewStore.getState().slice.status).toBe('idle');
  });

  it('drops a drawn layer once the result is stale', async () => {
    load();
    mocks.report = { ...REPORT, stale: true, staleReasons: ['the case changed since the solve'] };
    useFlowViewStore.setState({ caseId: 'c1', slice: { status: 'ready', value: { ...slice, resultsHash: RESULT_HASH } } });
    render(<FlowPanel />);
    await waitFor(() => expect(useFlowViewStore.getState().slice.status).toBe('idle'));
  });

  it('asks cfd_report again when only the geometry moved, and shows the result stale', async () => {
    load();
    render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-state').textContent).not.toBe('Stale'));
    const ball = Object.keys(recorded.entities)[0] as string;
    act(() => {
      localDispatch('move_entities', { ids: [ball], delta: [0.5, 0, 0] });
    });
    await waitFor(() => expect(screen.getByTestId('flow-state').textContent).toBe('Stale'));
  });
});

describe('FlowPanel solve progress', () => {
  const sample = (
    step: number,
    extra: Record<string, unknown> = {},
  ): Parameters<ReturnType<typeof useJobProgressStore.getState>['apply']>[0] => ({
    epoch: 'e',
    jobId: 'exchange-1',
    command: 'cfd_solve',
    state: 'running',
    op: 'cfd_solve',
    stage: 'solve',
    message: `solve, transient ${step}/200`,
    fraction: step / 200,
    elapsedMs: 4000,
    etaMs: 6000,
    heartbeat: false,
    subject: 'c1',
    step,
    total: 200,
    values: { cd: 1 + step / 100 },
    ...extra,
  });

  function startSolve(): void {
    load();
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockImplementation((name: string) =>
      name === 'cfd_solve'
        ? new Promise(() => undefined)
        : Promise.resolve({ summary: 'cfd_stop c1: stopped 1 run', affected: [], isError: false }),
    );
    render(<FlowPanel />);
    fireEvent.click(screen.getByTestId('flow-solve'));
  }

  it('shows the sample count, the latest Cd, the Cd trace and an upper-bound ETA from the live events of the case, and Stop still works', async () => {
    startSolve();
    expect(screen.getByLabelText('Flow solve in progress')).toBeTruthy();
    act(() => {
      [40, 80, 120].forEach((step) => useJobProgressStore.getState().apply(sample(step)));
    });
    expect(screen.getByTestId('flow-solve-count').textContent).toContain('step 120 of at most 200');
    expect(screen.getByTestId('flow-solve-count').textContent).toContain('at most 6 s left');
    expect(screen.getByTestId('flow-solve-cd').textContent).toBe('Drag now: Cd 2.200');
    expect((screen.getByLabelText('Flow solve samples') as HTMLProgressElement).value).toBe(0.6);
    expect(screen.getByTestId('flow-solve-trace').getAttribute('aria-label')).toContain('3 samples');
    expect(screen.getByTestId('flow-solve-trace').querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(3);
    fireEvent.click(screen.getByTestId('flow-stop'));
    expect(mocks.post).toHaveBeenCalledWith('cfd_stop', { caseId: 'c1' });
    await waitFor(() => expect(screen.getByTestId('flow-stop-note').textContent).toContain('stopped 1 run'));
  });

  it('ignores the events of another case or command and a repeated heartbeat, and falls back to the indeterminate bar', () => {
    startSolve();
    act(() => {
      useJobProgressStore.getState().apply(sample(40, { subject: 'other', jobId: 'exchange-2' }));
      useJobProgressStore.getState().apply(sample(40, { command: 'quad_remesh', jobId: 'exchange-3' }));
    });
    expect(screen.queryByTestId('flow-solve-samples')).toBeNull();
    act(() => {
      useJobProgressStore.getState().apply(sample(40));
      useJobProgressStore.getState().apply(sample(40, { heartbeat: true }));
    });
    expect(useJobProgressStore.getState().jobs.find((job) => job.key === 'exchange-1')?.trace).toEqual([1.4]);
    act(() => useJobProgressStore.getState().apply({ epoch: 'e', jobId: 'exchange-1', command: 'cfd_solve', state: 'ended' }));
    expect(screen.queryByTestId('flow-solve-samples')).toBeNull();
  });

  it('shows no time left or trace before it can, a flat trace as a flat line, and a minutes ETA', () => {
    startSolve();
    act(() => useJobProgressStore.getState().apply(sample(40, { etaMs: null, values: undefined, total: 0, fraction: null })));
    expect(screen.getByTestId('flow-solve-count').textContent).not.toContain('left');
    expect(screen.queryByTestId('flow-solve-cd')).toBeNull();
    expect(screen.queryByTestId('flow-solve-trace')).toBeNull();
    act(() => {
      useJobProgressStore.getState().apply(sample(80, { etaMs: 300_000, values: { cd: 1 } }));
      useJobProgressStore.getState().apply(sample(120, { etaMs: 300_000, values: { cd: 1 } }));
    });
    expect(screen.getByTestId('flow-solve-count').textContent).toContain('at most 5 min left');
    expect(screen.getByTestId('flow-solve-trace').querySelector('polyline')?.getAttribute('points')).toBe('0.0,22.0 220.0,22.0');
  });

  it('keeps the trace to the latest samples', () => {
    for (let step = 1; step <= 250; step += 1) useJobProgressStore.getState().apply(sample(step));
    expect(useJobProgressStore.getState().jobs[0]?.trace).toHaveLength(240);
    expect(useJobProgressStore.getState().jobs[0]?.trace[239]).toBe(3.5);
    useJobProgressStore.getState().clear();
  });
});

describe('FlowPanel overlay layers', () => {
  it('loads the flow surface through cfd_surface, decodes it for the overlay and offers the body field', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_surface c1: 1 surface triangles',
      affected: [],
      isError: false,
      data: { file: { sha256: 'c'.repeat(64), bytes: 1 }, resultsHash: RESULT_HASH },
    });
    const bytes = surfaceBytes(
      [[0, 0, 0, 1, 0, 0, 0, 1, 0]],
      [
        { name: 'cp', values: [0.5] },
        { name: 'p', values: [3] },
      ],
    );
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0)) });
    render(<FlowPanel />);
    await waitFor(() => expect((screen.getByTestId('flow-surface-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('flow-surface-run'));
    expect(mocks.post).toHaveBeenCalledWith('cfd_surface', { caseId: 'c1' });
    await waitFor(() => expect(useFlowViewStore.getState().surface.status).toBe('ready'));
    render(<CfdLegend />);
    expect(screen.getAllByTestId('cfd-legend').some((legend) => legend.textContent?.includes('Body: Pressure coefficient'))).toBe(true);
    fireEvent.change(screen.getByTestId('flow-surface-field'), { target: { value: 'p' } });
    expect(useFlowViewStore.getState().surfaceField).toBe('p');
    fireEvent.click(screen.getByTestId('flow-show-surface'));
    expect(useFlowViewStore.getState().showSurface).toBe(false);
  });

  it('says why the surface is refused and is offline-safe', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_surface: CFD_RESULT_MISSING no surface file',
      affected: [],
      isError: true,
      data: { code: 'CFD_RESULT_MISSING' },
    });
    render(<FlowPanel />);
    await waitFor(() => expect((screen.getByTestId('flow-surface-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('flow-surface-run'));
    await waitFor(() => expect(screen.getByTestId('flow-surface-refused').textContent).toContain('CFD_RESULT_MISSING'));
  });

  it('drops a surface of another result', async () => {
    load();
    mocks.report = REPORT;
    useFlowViewStore.setState({
      surface: {
        status: 'ready',
        value: { caseId: 'c1', resultsHash: 'old', file: { triangles: 0, positions: new Float32Array(), fields: [] } },
      },
    });
    render(<FlowPanel />);
    await waitFor(() => expect(useFlowViewStore.getState().surface.status).toBe('idle'));
  });

  const SHA = 'b'.repeat(64);
  const serve = (bytes: Uint8Array): void => {
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0)) });
  };

  it('queries a slice plane through the transport and publishes the decoded file for the overlay', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_slice c1: speed',
      affected: [],
      isError: false,
      data: { file: { sha256: SHA, bytes: 1 }, resultsHash: RESULT_HASH },
    });
    serve(sliceBytes(3, [1, 2, 3, 4, NaN, 6, 7, 8, 9], 'speed'));
    render(<FlowPanel />);
    await waitFor(() => expect((screen.getByTestId('flow-slice-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByTestId('flow-slice-axis'), { target: { value: 'z' } });
    fireEvent.change(screen.getByTestId('flow-slice-position'), { target: { value: '0.25' } });
    fireEvent.change(screen.getByTestId('flow-slice-field'), { target: { value: 'cp' } });
    fireEvent.click(screen.getByTestId('flow-slice-run'));
    expect(mocks.post).toHaveBeenCalledWith('cfd_slice', { caseId: 'c1', origin: [0, 0, 0.25], normal: [0, 0, 1], field: 'cp' });
    await waitFor(() => expect(useFlowViewStore.getState().slice.status).toBe('ready'));
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes(`/cfd/file/${SHA}`))).toBe(true);
  });

  it('traces streamlines from a rake upstream of the body', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_streamlines c1: 2 lines',
      affected: [],
      isError: false,
      data: { file: { sha256: SHA, bytes: 1 }, resultsHash: RESULT_HASH },
    });
    serve(streamlinesBytes());
    render(<FlowPanel />);
    await waitFor(() => expect((screen.getByTestId('flow-streamlines-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('flow-streamlines-run'));
    const [tool, params] = mocks.post.mock.calls[0] as [string, { caseId: string; rake: { kind: string; nu: number; nv: number } }];
    expect(tool).toBe('cfd_streamlines');
    expect(params.caseId).toBe('c1');
    expect(params.rake).toMatchObject({ kind: 'plane', nu: 8, nv: 8 });
    await waitFor(() => expect(screen.getByTestId('flow-streamlines-summary').textContent).toContain('2 lines'));
  });

  it('says why nothing is drawn when the backend cannot serve the file', async () => {
    load();
    mocks.report = REPORT;
    useStore.setState({ liveStatus: 'connected' });
    mocks.post.mockResolvedValue({
      summary: 'cfd_slice c1: speed',
      affected: [],
      isError: false,
      data: { file: { sha256: SHA, bytes: 1 }, resultsHash: RESULT_HASH },
    });
    mocks.fetch.mockResolvedValue({ ok: false, status: 404 });
    render(<FlowPanel />);
    await waitFor(() => expect((screen.getByTestId('flow-slice-run') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('flow-slice-run'));
    await waitFor(() => expect(screen.getByTestId('flow-slice-refused').textContent).toContain('HTTP 404'));
  });

  it('shows the refusal of a stale query and clears the overlay when the panel closes', async () => {
    load();
    mocks.report = { ...REPORT, stale: true, staleReasons: ['the case changed since the solve'] };
    useStore.setState({ liveStatus: 'connected' });
    const view = render(<FlowPanel />);
    await waitFor(() => expect(screen.getByTestId('flow-layers-reason').textContent).toContain('stale'));
    expect(useFlowViewStore.getState().caseId).toBe('c1');
    view.unmount();
    expect(useFlowViewStore.getState().caseId).toBeNull();
  });
});

describe('CfdLegend', () => {
  it('prints the field, unit and range of the slice and the speed range of the streamlines', () => {
    useFlowViewStore.setState({
      caseId: 'c1',
      slice: {
        status: 'ready',
        value: {
          caseId: 'c1',
          resultsHash: 'h',
          file: {
            samples: 2,
            origin: [0, 0, 0],
            axisU: [1, 0, 0],
            axisV: [0, 1, 0],
            spacingM: 1,
            field: 'p',
            values: new Float32Array([-250, 0, 1500, 0]),
            range: { min: -250, max: 1500 },
          },
        },
      },
      streamlines: {
        status: 'ready',
        value: {
          caseId: 'c1',
          resultsHash: 'h',
          summary: 's',
          file: {
            lineCount: 1,
            pointCount: 2,
            offsets: new Uint32Array([0, 2]),
            positions: new Float32Array(6),
            speeds: new Float32Array([5, 30]),
            range: { min: 5, max: 30 },
          },
        },
      },
    });
    render(<CfdLegend />);
    const legend = screen.getByTestId('cfd-legend');
    expect(legend.textContent).toContain('Slice: Gauge pressure');
    expect(legend.textContent).toContain('kPa');
    expect(legend.textContent).toContain('Streamlines: speed');
    expect(legend.textContent).toContain('m/s');
  });

  it('says a patch with no fluid has no values, and draws nothing without a layer', () => {
    const empty = render(<CfdLegend />);
    expect(empty.container.textContent).toBe('');
    cleanup();
    useFlowViewStore.setState({
      caseId: 'c1',
      slice: {
        status: 'ready',
        value: {
          caseId: 'c1',
          resultsHash: 'h',
          file: {
            samples: 2,
            origin: [0, 0, 0],
            axisU: [1, 0, 0],
            axisV: [0, 1, 0],
            spacingM: 1,
            field: 'speed',
            values: new Float32Array(4).fill(NaN),
            range: null,
          },
        },
      },
    });
    render(<CfdLegend />);
    expect(screen.getByTestId('cfd-legend').textContent).toContain('no values in the fluid');
  });
});
