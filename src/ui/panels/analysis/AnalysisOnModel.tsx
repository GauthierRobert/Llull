// "Show on model": toggle for the set-up glyphs and the painted result, the colour key of the glyphs, and why nothing is painted.

import React from 'react';
import { CONDITION_COLORS } from './analysisItems';
import { useAnalysisViewStore } from './analysisViewStore';

type Topic = 'mechanical' | 'thermal' | 'any';

const KEY: readonly { color: string; text: string; topic: Topic }[] = [
  { color: CONDITION_COLORS.constraint, text: 'Supports', topic: 'mechanical' },
  { color: CONDITION_COLORS.load, text: 'Loads', topic: 'mechanical' },
  { color: CONDITION_COLORS.temperature, text: 'Temperature', topic: 'thermal' },
  { color: CONDITION_COLORS.flux, text: 'Heat flux', topic: 'thermal' },
  { color: CONDITION_COLORS.film, text: 'Convection', topic: 'thermal' },
  { color: CONDITION_COLORS.radiation, text: 'Radiation', topic: 'thermal' },
  { color: CONDITION_COLORS.generation, text: 'Heat generation', topic: 'thermal' },
  { color: CONDITION_COLORS.probe, text: 'Probes', topic: 'any' },
];

interface AnalysisOnModelProps {
  /** The case has thermal conditions. */
  thermal: boolean;
  /** The case has supports and loads (not a pure heat study). */
  mechanical: boolean;
  solved: boolean;
}

export function AnalysisOnModel({ thermal, mechanical, solved }: AnalysisOnModelProps): React.ReactElement {
  const show = useAnalysisViewStore((s) => s.showOnModel);
  const setShow = useAnalysisViewStore((s) => s.setShowOnModel);
  const feed = useAnalysisViewStore((s) => s.surface);
  const paint =
    feed.status === 'ready'
      ? 'The result is painted on the model (colour legend at the top right of the 3D view).'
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
            {KEY.filter(({ topic }) => topic === 'any' || (topic === 'thermal' ? thermal : mechanical)).map((entry) => (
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
