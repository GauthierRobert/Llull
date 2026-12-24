// The margins of safety read worst first: a verdict line, one filter chip per status with its count, then the rows as cards.
// Singular zones stay apart, under their own warning: their peak stress is not to be trusted.

import React, { useState } from 'react';
import { classNames } from '@ui/classNames';
import { StatusChip } from '@ui/kit/PanelParts';
import { MarginCard } from './MarginCard';
import {
  MARGIN_GROUP_LABEL,
  MARGIN_GROUPS,
  marginGroupOf,
  minMsTone,
  tallyMargins,
  worstFirst,
  type MarginGroup,
  type MarginsView,
} from './marginsData';
import { formatSignificant } from '@ui/viewModel/analysis/quantityFormat';

const GROUP_TONE: Readonly<Record<MarginGroup, string>> = { fail: 'bad', not_assessed: 'warn', marginal: 'warn', pass: 'ok' };

function FilterChips({
  tally,
  total,
  active,
  onSelect,
}: {
  tally: Record<MarginGroup, number>;
  total: number;
  active: MarginGroup | null;
  onSelect: (group: MarginGroup | null) => void;
}): React.ReactElement {
  return (
    <div className="margin-filter" role="group" aria-label="Filter margins by status" data-testid="analysis-margins-filter">
      <button
        type="button"
        className={classNames('margin-filter__chip', active === null && 'margin-filter__chip--on')}
        aria-pressed={active === null}
        data-testid="analysis-margins-filter-all"
        onClick={() => onSelect(null)}
      >
        All <span className="margin-filter__count">{total}</span>
      </button>
      {MARGIN_GROUPS.filter((group) => tally[group] > 0).map((group) => (
        <button
          key={group}
          type="button"
          className={classNames(
            'margin-filter__chip',
            `margin-filter__chip--${GROUP_TONE[group]}`,
            active === group && 'margin-filter__chip--on',
          )}
          aria-pressed={active === group}
          data-testid={`analysis-margins-filter-${group}`}
          onClick={() => onSelect(active === group ? null : group)}
        >
          {MARGIN_GROUP_LABEL[group]} <span className="margin-filter__count">{tally[group]}</span>
        </button>
      ))}
    </div>
  );
}

export function MarginLadder({ view }: { view: MarginsView }): React.ReactElement {
  const [group, setGroup] = useState<MarginGroup | null>(null);
  const tally = tallyMargins(view.rows);
  const shown = worstFirst(view.rows).filter((row) => group === null || marginGroupOf(row.status) === group);
  const regular = shown.filter((row) => !row.singular);
  const singular = shown.filter((row) => row.singular);
  return (
    <>
      <div className="analysis__margins-head">
        <StatusChip
          tone={minMsTone(view)}
          text={view.minMs === null ? 'No finite margin' : `Min MS ${formatSignificant(view.minMs, 3)}`}
          testId="analysis-margins-min"
        />
        {view.reviewRequired && (
          <p className="analysis__review" data-testid="analysis-margins-review">
            Computed by llull, not approved — needs a qualified engineer.
          </p>
        )}
      </div>
      {view.warnings.length > 0 && (
        <details className="analysis__margins-notes">
          <summary>
            {view.warnings.length} {view.warnings.length === 1 ? 'warning' : 'warnings'}
          </summary>
          <ul className="analysis__margins-warnings" aria-label="Margin warnings" data-testid="analysis-margins-warnings">
            {view.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
      {view.singularScreening !== '' && (
        <p className="analysis__hint" data-testid="analysis-margins-screening">
          {view.singularScreening}
        </p>
      )}
      <FilterChips tally={tally} total={view.rows.length} active={group} onSelect={setGroup} />
      <div className="margin-ladder" data-testid="analysis-margins-table">
        {regular.length > 0 && (
          <ol className="margin-ladder__rows" aria-label="Margins, worst first" data-testid="analysis-margins-regular">
            {regular.map((row) => (
              <MarginCard key={row.rowId} row={row} />
            ))}
          </ol>
        )}
        {singular.length > 0 && (
          <section className="margin-ladder__singular" data-testid="analysis-margins-singular" aria-label="Singular zones">
            <p className="margin-ladder__singular-head">
              Singular zones: peak stress next to a point / edge load or a point / edge support of a solid. Judge these by hand; do not
              trust the margin.
            </p>
            <ol className="margin-ladder__rows">
              {singular.map((row) => (
                <MarginCard key={row.rowId} row={row} />
              ))}
            </ol>
          </section>
        )}
        {shown.length === 0 && <p className="analysis__hint">No margin in this group.</p>}
      </div>
    </>
  );
}
