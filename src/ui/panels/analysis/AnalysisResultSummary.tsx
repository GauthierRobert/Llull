// Per load case peaks of a solved structural case (max von Mises, max displacement), side by side as bars against the governing case.
// A row plots its load case (the 3D overlay follows); the governing one is marked.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { lengthUnitName, stressUnitName } from '@cae/index';
import { classNames } from '@ui/classNames';
import { PanelSection } from '@ui/kit/PanelParts';
import { useAnalysisViewStore } from '@ui/store/analysisViewStore';
import { RatioBar } from '@ui/panels/RatioBar';
import { formatQuantities, formatSignificant } from '@ui/viewModel/analysis/quantityFormat';
import { recordResultView } from './useResultView';

const ratio = (value: number, peak: number): number => (peak > 0 ? Math.abs(value) / peak : 0);

export function AnalysisResultSummary({ analysisCase }: { analysisCase: AnalysisCase }): React.ReactElement | null {
  const plotted = useAnalysisViewStore((s) => s.loadCase);
  const setLoadCase = useAnalysisViewStore((s) => s.setLoadCase);
  const loadCases = Array.isArray(analysisCase.results?.loadCases) ? analysisCase.results.loadCases : [];
  if (loadCases.length === 0) return null;
  const stressUnit = stressUnitName(analysisCase.unitSystem);
  const lengthUnit = lengthUnitName(analysisCase.unitSystem);
  const stresses = formatQuantities(
    loadCases.map((entry) => entry.maxVonMises.value),
    stressUnit,
  );
  const peakStress = Math.max(...loadCases.map((entry) => Math.abs(entry.maxVonMises.value)));
  const peakDisplacement = Math.max(...loadCases.map((entry) => Math.abs(entry.maxDisplacement.value)));
  const shownName = plotted === '' ? loadCases[0]?.name : plotted;
  const pickable = loadCases.length > 1;
  const pick = (name: string): void => {
    setLoadCase(name);
    recordResultView(analysisCase);
  };

  return (
    <PanelSection
      title="Load cases"
      count={loadCases.length}
      countLabel={`${loadCases.length} load cases`}
      hint={pickable ? 'Peaks per load case, against the governing one. Pick a row to plot it.' : 'Peaks of the load case.'}
    >
      <ul className="load-cases" aria-label="Load case results" data-testid="analysis-result-summary">
        {loadCases.map((entry, index) => {
          const governing = pickable && Math.abs(entry.maxVonMises.value) === peakStress;
          const selected = pickable && entry.name === shownName;
          const body = (
            <>
              <span className="load-cases__name">
                {entry.name} <span className="load-cases__category">({entry.category})</span>
                {governing && <span className="load-cases__governs">governs</span>}
              </span>
              <span className="load-cases__metric">
                <span className="load-cases__metric-label">max von Mises</span>
                <RatioBar
                  ratio={ratio(entry.maxVonMises.value, peakStress)}
                  tone={governing ? 'bad' : 'accent'}
                  label="von Mises, share of the peak"
                />
                <span className="load-cases__value">
                  {stresses.texts[index]} {stresses.unit}
                </span>
              </span>
              <span className="load-cases__metric">
                <span className="load-cases__metric-label">max displacement</span>
                <RatioBar ratio={ratio(entry.maxDisplacement.value, peakDisplacement)} label="displacement, share of the peak" />
                <span className="load-cases__value">
                  {formatSignificant(entry.maxDisplacement.value)} {lengthUnit}
                </span>
              </span>
            </>
          );
          return (
            <li key={entry.name} className="load-cases__row">
              {pickable ? (
                <button
                  type="button"
                  className={classNames('load-cases__pick', selected && 'load-cases__pick--selected')}
                  aria-pressed={selected}
                  data-testid={`analysis-load-case-row-${entry.name}`}
                  onClick={() => pick(entry.name)}
                >
                  {body}
                </button>
              ) : (
                <div className="load-cases__pick">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </PanelSection>
  );
}
