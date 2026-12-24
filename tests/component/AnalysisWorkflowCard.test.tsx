import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { usePaletteStore, useStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { AnalysisPanel } from '@ui/panels/analysis/AnalysisPanel';
import { Toolbar } from '@ui/components/toolbar/Toolbar';
import { AnalysisWorkflowCard } from '@ui/panels/analysis/AnalysisWorkflowCard';
import { buildWorkflow } from '@ui/panels/analysis/analysisWorkflow';
import { STUDY_MATERIALS, materialActions } from '@ui/studies/studyMaterials';
import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { useEngineToolsStore } from '@ui/store/engineToolsStore';
import type { CadStoreState } from '@ui/store/storeTypes';
import { useFeaRunStore } from '@ui/store/feaRunStore';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { localDispatch } from '../helpers/storeTestHelpers';

const mocks = vi.hoisted(() => ({
  /** Set: a mesh / solve answers only when it is resolved. */
  gate: null as Promise<void> | null,
  tools: [] as object[],
  exchange: [] as { name: string; params: unknown }[],
  answer: { summary: 'ok', isError: false } as { summary: string; isError: boolean; error?: { remediation: string } },
}));

vi.mock('@ui/store/serverCommands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ui/store/serverCommands')>();
  return {
    ...actual,
    fetchCapabilities: async () => ({ kernel: { active: 'manifold', exact: false }, tools: mocks.tools }),
    // Online, the panel reads the case through the backend: answer from the local document.
    postCommand: async (name: string, params: Record<string, unknown>) => {
      const { runQuery } = await import('@ui/services/localQuery');
      const result = runQuery(name, params);
      return { summary: result.summary, affected: [], data: result.data, isError: result.rejected === true };
    },
    postExchange: async (name: string, params: unknown) => {
      mocks.exchange.push({ name, params });
      if (mocks.gate !== null && name !== 'fea_stop') await mocks.gate;
      return Promise.resolve({ affected: [], data: null, ...mocks.answer });
    },
  };
});

function giveMaterial(box: string): void {
  const steel = STUDY_MATERIALS[0]!;
  localDispatch('build_project', { actions: materialActions(useStore.getState().document, steel, [box]) });
}

function seed(complete: boolean, material = true): string {
  const box = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
  if (material) giveMaterial(box);
  const id = localDispatch('create_analysis', { name: 'Bracket under load', analysisType: 'static' }).affected[0]!;
  localDispatch('set_part_idealization', { analysisId: id, entityId: box });
  if (!complete) return id;
  const target = { entityId: box, facesNear: [[5, 10, 0]] };
  localDispatch('add_fea_constraint', { analysisId: id, name: 'base', kind: 'fixed', target });
  localDispatch('add_fea_load', { analysisId: id, name: 'tip', kind: 'force', loadCase: 'LC1', vector: [0, 0, -500], target });
  return id;
}

describe('Analysis workflow card', () => {
  beforeEach(() => {
    useStore.setState({ document: createEmptyDocument(), liveStatus: 'disconnected' });
    usePaletteStore.setState({ open: false, pendingCommand: null });
    useAnalysisViewStore.setState({ analysisId: null, tab: null });
    mocks.exchange = [];
    mocks.tools = [];
    mocks.gate = null;
    useFeaRunStore.setState({ runs: {} });
    useEngineToolsStore.setState({ tools: null });
    mocks.answer = { summary: 'ok', isError: false };
  });

  it('asks for the material first, then lets the user click where the part is held and loaded', () => {
    const id = seed(false, false);
    const box = useStore.getState().document.order[0]!;
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-state-chip').textContent).toBe('Set-up incomplete');
    expect(screen.getByTestId('analysis-next-step').textContent).toBe('What is it made of?');
    fireEvent.click(screen.getByRole('button', { name: 'Aluminium (6061-T6)' }));
    expect(useStore.getState().document.entities[box]?.materialId).toBe('aluminium_6061_t6');
    expect(screen.getByTestId('analysis-next-step').textContent).toBe('Where is the part held?');
    expect(screen.getByTestId('workflow-step-supports')).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByTestId('analysis-next-action'));
    expect(useStudyPickStore.getState()).toMatchObject({ analysisId: id, purpose: 'support', partIds: [box] });
    expect(screen.getByTestId('analysis-next-action')).toBeDisabled();
    fireEvent.click(screen.getByTestId('analysis-pick-load'));
    expect(useStudyPickStore.getState()).toMatchObject({ analysisId: id, purpose: 'load' });
    fireEvent.click(screen.getByTestId('analysis-new'));
    expect(usePaletteStore.getState().pendingCommand).toBe('create_analysis');
  });

  it('offline, offers the run disabled with the reason', () => {
    seed(true);
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-state-chip').textContent).toBe('Ready to run');
    expect(screen.getByTestId('analysis-next-action')).toBeDisabled();
    expect(screen.getByTestId('analysis-run-reason').textContent).toContain('backend');
  });

  it('online, runs the mesher then the solver on the case and reports a failure in one line', async () => {
    const id = seed(true);
    useStore.setState({ liveStatus: 'connected' });
    render(<AnalysisPanel />);
    await waitFor(() => expect(screen.getByTestId('analysis-next-action')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('analysis-next-action'));
    await waitFor(() => expect(mocks.exchange.map((call) => call.name)).toEqual(['fea_mesh', 'fea_solve']));
    expect(mocks.exchange[0]?.params).toEqual({ analysisId: id });
    mocks.exchange = [];
    mocks.answer = { summary: 'fea_mesh FEA_TOOL_MISSING: llull-mesh not found', isError: true, error: { remediation: 'build it' } };
    await waitFor(() => expect(screen.getByTestId('analysis-mesh-only')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('analysis-mesh-only'));
    await waitFor(() => expect(screen.getByTestId('analysis-run-failed').textContent).toContain('The mesher is not installed'));
    expect(mocks.exchange.map((call) => call.name)).toEqual(['fea_mesh']);
    expect(screen.getByTestId('analysis-run-failed').textContent).toContain('build it');
  });

  it('keeps showing a run after another panel was opened, and stops it before the next step', async () => {
    const id = seed(true);
    let release = (): void => undefined;
    mocks.gate = new Promise((resolve) => {
      release = resolve;
    });
    useStore.setState({ liveStatus: 'connected' });
    const first = render(<AnalysisPanel />);
    await waitFor(() => expect(screen.getByTestId('analysis-next-action')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('analysis-next-action'));
    expect(screen.getByTestId('analysis-run-progress')).toHaveTextContent('Meshing');
    first.unmount();
    render(<AnalysisPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled();
    release();
    expect(await screen.findByText(/^Run stopped/)).toBeDefined();
    expect(mocks.exchange).toEqual([
      { name: 'fea_mesh', params: { analysisId: id } },
      { name: 'fea_stop', params: { analysisId: id } },
    ]);
  });

  it('refines a mesh too coarse for the wall and runs again in one click', async () => {
    const id = seed(true);
    const analysisCase = useStore.getState().document.analysis!.cases[id]!;
    const dispatch = vi.fn((...args: Parameters<CadStoreState['dispatch']>) =>
      args[2]?.onResult?.({ summary: 'ok', changed: true, outcome: 'ok' }),
    );
    const original = useStore.getState().dispatch;
    useStore.setState({ liveStatus: 'connected', dispatch });
    const card = (meshTooCoarse: boolean): React.ReactElement => (
      <AnalysisWorkflowCard
        analysisCase={analysisCase}
        workflow={buildWorkflow(analysisCase, 'solved', 0)}
        partsWithoutMaterial={[]}
        problems={meshTooCoarse ? 1 : 0}
        meshTooCoarse={meshTooCoarse}
        onOpenStep={vi.fn()}
        onOpenResults={vi.fn()}
        onOpenChecks={vi.fn()}
      />
    );
    const { rerender } = render(card(false));
    expect(screen.queryByTestId('analysis-refine')).toBeNull();
    rerender(card(true));
    fireEvent.click(screen.getByRole('button', { name: 'Refine the mesh and run again' }));
    useStore.setState({ dispatch: original });
    const halved = Number((analysisCase.mesh.globalSize / 2).toPrecision(2));
    expect(dispatch.mock.calls[0]?.slice(0, 2)).toEqual(['set_mesh_controls', { analysisId: id, globalSize: halved }]);
    await waitFor(() => expect(mocks.exchange.map((call) => call.name)).toEqual(['fea_mesh', 'fea_solve']));
  });

  it('says which solver is missing before the run, and lets the user check again after installing it', async () => {
    seed(true);
    const tool = { id: 'fea-mesher', label: 'FE mesher (Netgen)', hint: 'Install it with the desktop app.' } as const;
    mocks.tools = [{ ...tool, available: false }];
    useStore.setState({ liveStatus: 'connected' });
    render(<AnalysisPanel />);
    const note = await screen.findByTestId('missing-tools');
    expect(note).toHaveTextContent('FE mesher (Netgen) is not installed on this machine. Install it with the desktop app.');
    expect(screen.getByTestId('analysis-next-action')).toBeDisabled();
    mocks.tools = [{ ...tool, available: true }];
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByTestId('missing-tools')).toBeNull());
    expect(screen.getByTestId('analysis-next-action')).not.toBeDisabled();
  });

  it('blocks only the runs that need the missing tool', async () => {
    const id = seed(true);
    const analysisCase = useStore.getState().document.analysis!.cases[id]!;
    const lacking = (...ids: string[]): object[] =>
      ['fea-mesher', 'fea-solver'].map((tool) => ({ id: tool, label: tool, available: !ids.includes(tool) }));
    const card = (state: string, study = analysisCase): React.ReactElement => (
      <AnalysisWorkflowCard
        analysisCase={study}
        workflow={buildWorkflow(study, state, 0)}
        partsWithoutMaterial={[]}
        problems={0}
        meshTooCoarse={false}
        onOpenStep={vi.fn()}
        onOpenResults={vi.fn()}
        onOpenChecks={vi.fn()}
      />
    );
    useStore.setState({ liveStatus: 'connected' });
    const isDisabled = (testId: string): boolean => (screen.getByTestId(testId) as HTMLButtonElement).disabled;

    useEngineToolsStore.setState({ tools: lacking('fea-solver') as never });
    const { rerender } = render(card('unmeshed'));
    expect([isDisabled('analysis-next-action'), isDisabled('analysis-mesh-only')]).toEqual([true, false]);

    act(() => useEngineToolsStore.setState({ tools: lacking('fea-mesher') as never }));
    expect([isDisabled('analysis-next-action'), isDisabled('analysis-mesh-only')]).toEqual([true, true]);
    rerender(card('unmeshed', { ...analysisCase, mesh: { ...analysisCase.mesh, source: 'implicit_field' } }));
    expect([isDisabled('analysis-next-action'), isDisabled('analysis-mesh-only')]).toEqual([false, false]);
    rerender(card('meshed'));
    expect(isDisabled('analysis-next-action')).toBe(false);
    expect(screen.queryByTestId('missing-tools')).toBeNull();
  });

  it('forgets a run when another document is opened: no next step, and nothing said about its namesake', async () => {
    const id = seed(true);
    let release = (): void => undefined;
    mocks.gate = new Promise((resolve) => {
      release = resolve;
    });
    useStore.setState({ liveStatus: 'connected' });
    render(<AnalysisPanel />);
    await waitFor(() => expect(screen.getByTestId('analysis-next-action')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('analysis-next-action'));
    expect(screen.getByTestId('analysis-run-progress')).toBeTruthy();
    act(() => useStore.getState().setDocument(structuredClone(useStore.getState().document)));
    expect(useFeaRunStore.getState().runs).toEqual({});
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(useFeaRunStore.getState().runs).toEqual({});
    expect(mocks.exchange).toEqual([
      { name: 'fea_mesh', params: { analysisId: id } },
      { name: 'fea_stop', params: { analysisId: id } },
    ]);
  });

  it('gives the clicks back to the view when the study asking for faces goes away', () => {
    const id = seed(false);
    const box = useStore.getState().document.order[0]!;
    render(<Toolbar />);
    const pick = (): void => {
      act(() => useStudyPickStore.getState().start({ analysisId: id, purpose: 'support', partIds: [box] }));
      act(() => useStudyPickStore.getState().toggleFace({ entityId: box, region: [0], point: [5, 10, 0], normal: [0, 0, -1] } as never));
    };
    pick();
    act(() => void localDispatch('set_entity_name', { id: box, name: 'Renamed' }));
    expect(useStudyPickStore.getState()).toMatchObject({ analysisId: id, faces: [] });
    pick();
    act(() => void localDispatch('delete_analysis', { analysisId: id }));
    expect(useStudyPickStore.getState().analysisId).toBeNull();
    expect(screen.queryByTestId('study-pick-bar')).toBeNull();
  });

  it('shows one view at a time and jumps to the view of a step', () => {
    seed(true);
    render(<AnalysisPanel />);
    const hidden = (tab: string): boolean => document.getElementById(`analysis-panel-${tab}`)?.hidden === true;
    expect([hidden('setup'), hidden('results'), hidden('checks'), hidden('studies')]).toEqual([false, true, true, true]);
    fireEvent.click(screen.getByTestId('analysis-tab-checks'));
    expect([hidden('setup'), hidden('checks')]).toEqual([true, false]);
    fireEvent.click(screen.getByTestId('workflow-step-solve'));
    expect(hidden('results')).toBe(false);
    fireEvent.click(screen.getByTestId('workflow-step-loads'));
    expect(hidden('setup')).toBe(false);
  });
});
