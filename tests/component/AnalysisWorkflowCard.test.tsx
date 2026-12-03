import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutStore, usePaletteStore, useStore } from '@ui/store';
import { createEmptyDocument } from '@core/model/types';
import { AnalysisPanel } from '@ui/panels/analysis/AnalysisPanel';
import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { openStudy, simulateSections } from '@ui/components/toolbar/simulateTools';
import { localDispatch } from '../helpers/storeTestHelpers';

const mocks = vi.hoisted(() => ({
  exchange: [] as { name: string; params: unknown }[],
  answer: { summary: 'ok', isError: false } as { summary: string; isError: boolean; error?: { remediation: string } },
}));

vi.mock('@ui/store/serverCommands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ui/store/serverCommands')>();
  return {
    ...actual,
    // Online, the panel reads the case through the backend: answer from the local document.
    postCommand: async (name: string, params: Record<string, unknown>) => {
      const { runQuery } = await import('@ui/services/localQuery');
      const result = runQuery(name, params);
      return { summary: result.summary, affected: [], data: result.data, isError: result.rejected === true };
    },
    postExchange: (name: string, params: unknown) => {
      mocks.exchange.push({ name, params });
      return Promise.resolve({ affected: [], data: null, ...mocks.answer });
    },
  };
});

function seed(complete: boolean): string {
  const box = localDispatch('add_box', { size: [10, 20, 30] }).affected[0]!;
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
    mocks.answer = { summary: 'ok', isError: false };
  });

  it('names the missing input and opens its form on this case', () => {
    const id = seed(false);
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-state-chip').textContent).toBe('Set-up incomplete');
    expect(screen.getByTestId('analysis-next-step').textContent).toBe('Say where the part is held.');
    expect(screen.getByTestId('workflow-step-supports')).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByTestId('analysis-next-action'));
    expect(usePaletteStore.getState()).toMatchObject({ pendingCommand: 'add_fea_constraint', pendingParams: { analysisId: id } });
    fireEvent.click(screen.getByTestId('analysis-add-add_fea_load'));
    expect(usePaletteStore.getState()).toMatchObject({ pendingCommand: 'add_fea_load', pendingParams: { analysisId: id } });
    fireEvent.click(screen.getByTestId('analysis-new'));
    expect(usePaletteStore.getState().pendingCommand).toBe('create_analysis');
  });

  it('offline, offers Mesh & solve disabled with the reason', () => {
    seed(true);
    render(<AnalysisPanel />);
    expect(screen.getByTestId('analysis-state-chip').textContent).toBe('Ready to mesh');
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

describe('Simulate tools', () => {
  beforeEach(() => {
    useStore.setState({ document: createEmptyDocument() });
    usePaletteStore.setState({ open: false, pendingCommand: null });
    useLayoutStore.setState({ sidebarTab: 'objects', sidebarOpen: false, pinnedTabs: [] });
  });

  it('lists the studies by plain name and opens the panel, with the creation form while nothing is set up', () => {
    const close = vi.fn();
    const sections = simulateSections(close);
    expect(sections[0]?.items.map((item) => item.label)).toContain('Stress & heat');
    act(() => sections[0]?.items.find((item) => item.label === 'Stress & heat')?.onPick());
    expect(close).toHaveBeenCalledOnce();
    expect(useLayoutStore.getState()).toMatchObject({ sidebarTab: 'analysis', sidebarOpen: true, pinnedTabs: ['analysis'] });
    expect(usePaletteStore.getState().pendingCommand).toBe('create_analysis');
    usePaletteStore.setState({ open: false, pendingCommand: null });
    seed(false);
    act(() => openStudy({ tab: 'analysis', create: 'create_analysis' }));
    expect(usePaletteStore.getState().pendingCommand).toBeNull();
    act(() => openStudy({ tab: 'mechanisms' }));
    expect(useLayoutStore.getState().sidebarTab).toBe('mechanisms');
  });
});
