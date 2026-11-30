// Ranking table of compare_materials: rank, score, index value, an "unverified" chip per row and, below, candidates left out with the reason
// (failed constraint, missing property). Nothing is computed here.

import React from 'react';
import { StatusChip } from '@ui/panels/PanelParts';
import { significantNumber } from '@lib/compactNumber';
import type { RankingView } from './selectionData';

export function SelectionRanking({
  view,
  licensed,
}: {
  view: RankingView;
  /** Candidates of a licensed-no-redistribution library (shown to this local user, flagged for what leaves the machine). */
  licensed: ReadonlySet<string>;
}): React.ReactElement {
  const left = [...view.failed, ...view.excluded];
  return (
    <div data-testid="selection-ranking">
      {view.ranked.length === 0 ? (
        <p className="panel__section-hint">No candidate ranked.</p>
      ) : (
        <table className="selection__table" aria-label="Material ranking">
          <thead>
            <tr>
              <th>#</th>
              <th>Material</th>
              <th>Score</th>
              <th>Index</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {view.ranked.map((row) => (
              <tr key={row.material} data-testid={`selection-row-${row.material}`}>
                <td>{row.rank}</td>
                <td>
                  {row.material}
                  {view.pareto?.includes(row.material) === true && <span className="badge"> Pareto</span>}
                  {licensed.has(row.material) && (
                    <span className="badge badge--warn" data-testid={`selection-licensed-${row.material}`}>
                      Licensed
                    </span>
                  )}
                </td>
                <td>{significantNumber(row.score, 3)}</td>
                <td>{row.values.map((v) => `${significantNumber(v.value, 3)} ${v.unit}`).join(' · ')}</td>
                <td>{row.unverified && <StatusChip tone="warn" text="Unverified" testId={`selection-unverified-${row.material}`} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {left.length > 0 && (
        <ul className="panel__list selection__excluded" aria-label="Excluded candidates" data-testid="selection-excluded">
          {left.map((row) => (
            <li key={`${row.code}-${row.material}`} className="panel__row" data-testid={`selection-excluded-${row.material}`}>
              <span className="panel__row-main">{row.material}</span>
              <span className="panel__row-meta">
                {row.code}: {row.reason}
                {row.missing.length > 0 ? ` — missing ${row.missing.join(', ')}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {view.warnings.length > 0 && (
        <ul className="selection__warnings" aria-label="Selection warnings">
          {view.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
