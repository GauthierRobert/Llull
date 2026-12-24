// Modal / buckling results: the numbered list of natural frequencies (Hz) or buckling factors recorded with the solved case.
// Each row selects the mode drawn by the results plot.

import React from 'react';
import { classNames } from '@ui/classNames';
import { PanelSection } from '@ui/kit/PanelParts';
import { RatioBar } from '@ui/panels/RatioBar';
import { EIGEN_FIGURES, formatSignificant } from '@ui/viewModel/analysis/quantityFormat';
import type { EigenView } from '@ui/viewModel/analysis/analysisData';

interface AnalysisModesProps {
  eigen: EigenView;
  /** The mode (1-based) the results plot shows. */
  selectedMode: number;
  onSelect: (mode: number) => void;
}

export function AnalysisModes({ eigen, selectedMode, onSelect }: AnalysisModesProps): React.ReactElement {
  const top = Math.max(0, ...eigen.values.map((value) => Math.abs(value)));
  return (
    <PanelSection title={eigen.label} hint="Pick a mode to plot its shape. Bars compare each value with the highest.">
      <ol className="analysis__items" aria-label={eigen.label} data-testid="analysis-modes">
        {eigen.values.map((value, index) => {
          const mode = index + 1;
          const selected = mode === selectedMode;
          return (
            <li key={mode} className="analysis__mode-row">
              <button
                type="button"
                className={classNames('analysis__item analysis__item--button analysis__mode', selected && 'analysis__item--selected')}
                aria-pressed={selected}
                data-testid={`analysis-mode-${mode}`}
                onClick={() => onSelect(mode)}
              >
                <span className="analysis__item-name">Mode {mode}</span>
                <span className="analysis__item-detail">
                  {formatSignificant(value, EIGEN_FIGURES)} {eigen.unit}
                </span>
                <RatioBar
                  ratio={top > 0 ? Math.abs(value) / top : 0}
                  tone={selected ? 'accent' : 'info'}
                  label={`Mode ${mode}, share of the highest`}
                />
              </button>
            </li>
          );
        })}
      </ol>
    </PanelSection>
  );
}
