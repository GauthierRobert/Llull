import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AnalysisCase } from '@core/model/analysis';
import { createEmptyDocument } from '@core/model/types';
import { AnalysisChecks } from '@ui/panels/analysis/AnalysisChecks';
import type { CheckItemView } from '@ui/panels/analysis/analysisData';
import { usePaletteStore, useStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { localDispatch } from '../helpers/storeTestHelpers';

const item = (code: string, severity: 'error' | 'warning' = 'warning'): CheckItemView => ({
  code,
  severity,
  message: `ask the owner and record it with some_command (${code})`,
  remediation: 'run some_command',
});

function study(type = 'static'): AnalysisCase {
  const id = localDispatch('create_analysis', { name: 'Arm', analysisType: type }).affected[0]!;
  return useStore.getState().document.analysis!.cases[id]!;
}

const show = (analysisCase: AnalysisCase, items: CheckItemView[]): void => {
  render(<AnalysisChecks check={{ status: 'warn', items }} summary="" analysisCase={analysisCase} />);
};

describe('analysis checks', () => {
  beforeEach(() => {
    useStore.setState({ document: createEmptyDocument(), liveStatus: 'disconnected' });
    useStudyPickStore.getState().stop();
  });

  it('speaks to the engineer and offers the fix, never a command name', () => {
    const arm = study();
    show(arm, [item('FEA_NO_CONSTRAINTS', 'error'), item('FEA_MARGINAL_BAND_UNSET'), item('FEA_PEAK_AT_SHARP_CORNER')]);
    expect(screen.getByTestId('analysis-checks').textContent).not.toMatch(/some_command|[a-z]+_[a-z]+/);
    fireEvent.click(screen.getByTestId('analysis-check-action-FEA_NO_CONSTRAINTS'));
    expect(useStudyPickStore.getState()).toMatchObject({ analysisId: arm.id, purpose: 'support' });
    fireEvent.click(screen.getByTestId('analysis-check-action-FEA_MARGINAL_BAND_UNSET'));
    expect(usePaletteStore.getState().pendingCommand).toBeTruthy();
    // Needs the backend: off without one.
    expect(screen.getByTestId('analysis-check-action-FEA_PEAK_AT_SHARP_CORNER')).toBeDisabled();
  });

  it('counts the origin of the material values as a note, said once', () => {
    show(study(), [item('FEA_MATERIAL_UNVERIFIED'), item('FEA_MATERIAL_UNVERIFIED')]);
    expect(screen.getByTestId('analysis-check-status').textContent).toBe('Ready');
    expect(screen.getByTestId('analysis-check-notes').querySelectorAll('li')).toHaveLength(1);
  });

  it('does not ask a free vibration study for a support', () => {
    show(study('modal'), [item('FEA_UNDERCONSTRAINED')]);
    expect(screen.queryByTestId('analysis-check-action-FEA_UNDERCONSTRAINED')).toBeNull();
  });
});
