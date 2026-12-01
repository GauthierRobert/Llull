import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react';
import { useStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { AnalysisPanel } from '@ui/panels/analysis/AnalysisPanel';
import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { useFocusStore } from '@ui/store/focusStore';
import { AnalysisJoints } from '@ui/panels/analysis/AnalysisJoints';
import { AnalysisLegend } from '@ui/viewport/3d/analysis/AnalysisLegend';
import type { AnalysisCase } from '@core/model/analysis';
import { localDispatch } from '../helpers/storeTestHelpers';

const mocks = vi.hoisted(() => ({
  solved: false,
  queries: [] as string[],
  bolts: false,
  analysisId: '',
  pairId: '',
  lower: '',
  upper: '',
}));

const surface = (values: number[]): Record<string, unknown> => ({
  positions: [0, 0, 1, 1, 0, 1, 0, 1, 1],
  values,
  triangles: 1,
  truncated: false,
});

function contactField(params: Record<string, unknown>): Record<string, unknown> {
  const status = params['field'] === 'cstatus';
  return {
    field: params['field'],
    unit: status ? '' : params['field'] === 'cpress' ? 'MPa' : 'mm',
    levels: status ? [-0.5, 0.5, 1.5, 2.5, 3.5] : [0, 5, 10],
    min: { value: 0 },
    max: { value: status ? 2 : 10 },
    categories: status
      ? [
          { value: 0, label: 'open' },
          { value: 1, label: 'sticking' },
          { value: 2, label: 'sliding' },
          { value: 3, label: 'closed' },
        ]
      : null,
    resultSet: { label: 'contact, step s1' },
    deformationScale: 0,
    surface: surface([1, 1, 1]),
  };
}

/** The mocked answer of a command the real registry refused: same result without the refusal flag. */
function answered<T extends { rejected?: true }>(real: T): Omit<T, 'rejected'> {
  const { rejected, ...rest } = real;
  void rejected;
  return rest;
}

vi.mock('@ui/services/localQuery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ui/services/localQuery')>();
  return {
    ...actual,
    runQuery: (command: string, params: Record<string, unknown> = {}): ReturnType<typeof actual.runQuery> => {
      const real = actual.runQuery(command, params);
      if (!mocks.solved) return real;
      mocks.queries.push(command);
      const summary = `${command}: mocked`;
      if (command === 'describe_analysis' && params['analysisId'] !== undefined) {
        const data = real.data as { case: Record<string, unknown> };
        return { ...answered(real), data: { ...data, state: 'solved', case: { ...data.case, results: { loadCases: [] } } } };
      }
      if (command === 'contact_field') return { ...answered(real), summary, data: contactField(params) };
      if (command === 'contact_report')
        return {
          ...answered(real),
          summary,
          data: {
            units: { force: 'N', stress: 'MPa', length: 'mm' },
            pairs: [{ pairId: mocks.pairId, name: 'flange', slave: mocks.upper, master: mocks.lower }],
            rows: [
              {
                pairId: mocks.pairId,
                stepId: 's1',
                closedAreaFraction: 0.5,
                slidingAreaFraction: 0.25,
                maxPressure: { value: 12 },
                maxSlip: 0.02,
              },
            ],
            bolts: mocks.bolts ? [{ pretensionId: 'bp-1.1', name: 'M8', stepId: 's1', preload: 10000, axialForce: 9800 }] : [],
            clamp: mocks.bolts ? [{ pretensionId: 'bp-1.1', pairId: mocks.pairId, stepId: 's1', closedFraction: 0.4 }] : [],
            separated: mocks.bolts ? [{ pretensionId: 'bp-1.1', pairId: mocks.pairId, stepId: 's1' }] : [],
          },
        };
      if (command === 'check_contact')
        return {
          ...answered(real),
          summary,
          data: { items: [{ code: 'CNT_SLIP', severity: 'error', ids: [mocks.pairId], message: 'slip' }] },
        };
      return real;
    },
  };
});

function seed(): void {
  mocks.lower = localDispatch('add_box', { size: [1, 1, 1], position: [0, 0, 0], anchor: 'min' }).affected[0]!;
  mocks.upper = localDispatch('add_box', { size: [1, 1, 1], position: [0, 0, 1], anchor: 'min' }).affected[0]!;
  mocks.analysisId = localDispatch('create_analysis', { name: 'stack', analysisType: 'nonlinear_static' }).affected[0]!;
  for (const entityId of [mocks.lower, mocks.upper]) localDispatch('set_part_idealization', { analysisId: mocks.analysisId, entityId });
  const added = localDispatch('add_contact_pair', {
    analysisId: mocks.analysisId,
    name: 'flange',
    slave: { entityId: mocks.upper, facesNear: [[0.5, 0.5, 1]] },
    master: { entityId: mocks.lower, facesNear: [[0.5, 0.5, 1]] },
    formulation: 'surface_to_surface',
    behaviour: { kind: 'linear', slope: 1e6 },
  });
  mocks.pairId = added.affected[1] ?? '';
}

/** The legend reads the stored case: give it a results record, as a solve would. */
function markSolved(): void {
  const { document } = useStore.getState();
  const cases = document.analysis?.cases ?? {};
  const stored = cases[mocks.analysisId];
  if (stored === undefined || document.analysis === undefined) return;
  const patched = { ...stored, results: { loadCases: [] } } as unknown as AnalysisCase;
  useStore.getState().setDocument({ ...document, analysis: { ...document.analysis, cases: { ...cases, [mocks.analysisId]: patched } } });
  mocks.solved = true;
}

const options = (): string[] =>
  within(screen.getByTestId('analysis-field'))
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');

describe('contact overlay fields and the joint table', () => {
  beforeEach(() => {
    cleanup();
    mocks.solved = false;
    mocks.bolts = false;
    mocks.queries = [];
    useStore.getState().setDocument(createEmptyDocument());
    useFocusStore.setState({ focus: null });
    useAnalysisViewStore.setState({ analysisId: null, showOnModel: true, field: null });
  });

  it('offers cstatus / cpress / cslip as disabled fields with the reason while a case with contact pairs is unsolved', () => {
    seed();
    render(<AnalysisPanel />);
    const contact = within(screen.getByTestId('analysis-field'))
      .getAllByRole('option')
      .filter((option) => /^c(status|press|slip)/.test(option.textContent ?? ''));
    expect(contact.map((option) => (option as HTMLOptionElement).disabled)).toEqual([true, true, true]);
    expect(contact[0]?.textContent).toContain('Not solved yet');
    expect(screen.queryByTestId('analysis-joints')).toBeNull();
  });

  it('has no contact fields on a case without contact pairs', () => {
    const boxId = localDispatch('add_box', { size: [10, 10, 10] }).affected[0]!;
    const analysisId = localDispatch('create_analysis', { name: 'plain', analysisType: 'nonlinear_static' }).affected[0]!;
    localDispatch('set_part_idealization', { analysisId, entityId: boxId });
    mocks.solved = true;
    render(<AnalysisPanel />);
    expect(options().some((name) => /^c(status|press|slip)/.test(name))).toBe(false);
  });

  it('lists the contact fields once solved and paints cstatus with a categorical legend', () => {
    seed();
    markSolved();
    render(
      <>
        <AnalysisPanel />
        <AnalysisLegend />
      </>,
    );
    expect(options()).toEqual(expect.arrayContaining(['cstatus', 'cpress', 'cslip']));
    fireEvent.change(screen.getByTestId('analysis-field'), { target: { value: 'cstatus' } });
    expect(mocks.queries).toContain('contact_field');
    const legend = screen.getByTestId('analysis-legend');
    expect(legend.textContent).toContain('Contact status');
    for (const label of ['open', 'sticking', 'sliding', 'closed'])
      expect(within(legend).getByTestId(`analysis-legend-category-${label}`)).toBeTruthy();
    expect(within(legend).queryByLabelText('Colour bands')).toBeNull();
    expect(screen.getByTestId('analysis-contact-note')).toBeTruthy();
    expect(screen.queryByTestId('analysis-plot')).toBeNull();
  });

  it('paints cpress with a colour ramp and the stress unit in the legend', () => {
    seed();
    markSolved();
    render(
      <>
        <AnalysisPanel />
        <AnalysisLegend />
      </>,
    );
    fireEvent.change(screen.getByTestId('analysis-field'), { target: { value: 'cpress' } });
    const legend = screen.getByTestId('analysis-legend');
    expect(legend.textContent).toContain('Contact pressure');
    expect(legend.textContent).toContain('[MPa]');
    expect(within(legend).getByLabelText('Colour bands')).toBeTruthy();
  });

  it('joint table: a pair row shows its check result and a click selects its parts', () => {
    seed();
    mocks.solved = true;
    render(<AnalysisPanel />);
    const row = screen.getByTestId(`analysis-joint-pair-${mocks.pairId}`);
    expect(row.textContent).toContain('flange');
    expect(row.textContent).toContain('closed 50 %');
    expect(row.textContent).toContain('p max 12 MPa');
    expect(screen.getByTestId(`analysis-joint-status-${mocks.pairId}`).textContent).toBe('CNT_SLIP');
    useStore.getState().clearSelection();
    fireEvent.click(within(row).getByRole('button', { name: /Show contact pair flange/ }));
    expect(useStore.getState().document.selection).toEqual([mocks.upper, mocks.lower]);
    expect(useFocusStore.getState().focus?.entityIds).toEqual([mocks.upper, mocks.lower]);
    expect(screen.getByTestId('analysis-joints-note').textContent).toContain('compute_margins');
  });

  it('joint table: a bolt row shows preload, bolt force, clamp closure and SEPARATED; a click selects the bolt and beacons its section', () => {
    seed();
    mocks.solved = true;
    mocks.bolts = true;
    const stored = useStore.getState().document.analysis?.cases[mocks.analysisId];
    const analysisCase = {
      ...stored,
      pretension: {
        order: ['bp-1.1'],
        bolts: { 'bp-1.1': { entityId: mocks.upper, section: { point: [0.5, 0.5, 2], normal: [0, 0, 1] } } },
      },
    } as unknown as AnalysisCase;
    render(<AnalysisJoints analysisCase={analysisCase} refreshKey={analysisCase} />);
    const row = screen.getByTestId('analysis-joint-bolt-bp-1.1');
    expect(row.textContent).toContain('pretension 10000 N');
    expect(row.textContent).toContain('bolt force 9800 N');
    expect(row.textContent).toContain('clamp closed 40 %');
    expect(screen.getByTestId('analysis-joint-status-bp-1.1').textContent).toBe('separated');
    fireEvent.click(within(row).getByRole('button', { name: /Show bolt M8/ }));
    expect(useStore.getState().document.selection).toEqual([mocks.upper]);
    expect(useFocusStore.getState().focus?.markers).toEqual([{ position: [0.5, 0.5, 2], label: '9800 N' }]);
  });
});
