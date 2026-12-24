// "Show on model": toggle for the set-up glyphs and the painted result, the colour key of the glyphs, and why nothing is painted.

import React from 'react';
import { CONDITION_COLORS } from '@ui/viewModel/analysis/analysisItems';
import { useAnalysisViewStore } from '@ui/store/analysisViewStore';

const KEY: readonly { color: string; text: string }[] = [
  { color: CONDITION_COLORS.constraint, text: 'Supports' },
  { color: CONDITION_COLORS.load, text: 'Loads' },
  { color: CONDITION_COLORS.temperature, text: 'Temperature' },
  { color: CONDITION_COLORS.flux, text: 'Heat flux' },
  { color: CONDITION_COLORS.film, text: 'Convection' },
  { color: CONDITION_COLORS.radiation, text: 'Radiation' },
  { color: CONDITION_COLORS.generation, text: 'Heat generation' },
  { color: CONDITION_COLORS.probe, text: 'Probes' },
];

export function AnalysisOnModel({ thermal, solved }: { thermal: boolean; solved: boolean }): React.ReactElement {
  const show = useAnalysisViewStore((s) => s.showOnModel);
  const setShow = useAnalysisViewStore((s) => s.setShowOnModel);
  const feed = useAnalysisViewStore((s) => s.surface);
  const paint =
    feed.status === 'ready'
      ? 'The result is painted on the model (colour legend bottom-left of the 3D view).'
      : feed.status === 'loading'
        ? 'Painting the result on the model…'
        : feed.status === 'refused'
          ? `Result not painted: ${feed.reason}`
          : solved
            ? 'Open the 3D view to see the result painted on the model.'
            : 'Not solved yet: only the set-up is drawn on the model.';
  return (
    <div className="analysis__on-model" data-testid="analysis-on-model">
      <label className="field analysis__check" title="Supports, loads and results are drawn on the 3D model; click a row to highlight it.">
        <input type="checkbox" data-testid="analysis-show-on-model" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <span>Show on model</span>
      </label>
      {show && (
        <>
          <ul className="analysis__key" aria-label="Colour key">
            {KEY.filter(
              (entry) => thermal || !['Temperature', 'Heat flux', 'Convection', 'Radiation', 'Heat generation'].includes(entry.text),
            ).map((entry) => (
              <li key={entry.text} className="analysis__key-item">
                <span className="panel__swatch" style={{ background: entry.color }} aria-hidden="true" />
                {entry.text}
              </li>
            ))}
          </ul>
          <p className="analysis__paint" data-testid="analysis-paint-status" hidden={!solved && feed.status !== 'refused'}>
            {paint}
          </p>
        </>
      )}
    </div>
  );
}
