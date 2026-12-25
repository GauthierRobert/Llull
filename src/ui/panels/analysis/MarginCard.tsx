// One margin of safety as a card: the margin and its verdict first, how much of the allowable is used as a bar, then where and why.
// Fits the docked panel width (no horizontally scrolled table).

import React from 'react';
import { classNames } from '@ui/classNames';
import { dispositionText, statusToneOf, utilisationOf, type MarginRowView } from './marginsData';
import { RatioBar } from '@ui/panels/RatioBar';
import { formatSignificant } from './quantityFormat';

/** The bar spans 0 … 125 % of the allowable, so an overstress still reads as longer than the limit tick. */
const BAR_SPAN = 1.25;

const regionText = (row: MarginRowView): string => (row.fibre === null ? row.region : `${row.region} · ${row.fibre} fibre`);
const stressText = (value: number | null, unit: string): string => (value === null ? '—' : `${formatSignificant(value)} ${unit}`);

export function MarginCard({ row }: { row: MarginRowView }): React.ReactElement {
  const tone = statusToneOf(row.status);
  const note = dispositionText(row.disposition);
  const used = utilisationOf(row);
  return (
    <li
      className={classNames('margin-card', `margin-card--${tone}`, row.singular && 'margin-card--singular')}
      data-testid={`analysis-margin-${row.rowId}`}
      data-singular={row.singular ? 'true' : undefined}
    >
      <div className="margin-card__head">
        <span className="margin-card__ms" title="Margin of safety">
          <span className="margin-card__ms-label">MS</span>
          {row.ms === null ? '—' : formatSignificant(row.ms, 3)}
        </span>
        <span className="margin-card__where">
          <span className="margin-card__part">{row.part}</span>
          <span className="margin-card__region">{regionText(row)}</span>
        </span>
        <span className={`margin-card__status margin-card__status--${tone}`}>{row.statusLabel}</span>
      </div>
      {used !== null && (
        <div className="margin-card__use">
          <RatioBar
            ratio={used}
            span={BAR_SPAN}
            limit={1}
            tone={tone}
            label={`${formatSignificant(used * 100, 3)} % of the allowable used, safety factor included`}
          />
          <span className="margin-card__pct">{formatSignificant(used * 100, 3)} %</span>
        </div>
      )}
      <dl className="margin-card__facts">
        <div>
          <dt>Load case</dt>
          <dd>{row.loadCase}</dd>
        </div>
        <div>
          <dt>Check</dt>
          <dd>
            {row.check} · {row.criterion}
          </dd>
        </div>
        <div>
          <dt>Applied</dt>
          <dd>{stressText(row.applied, row.unit)}</dd>
        </div>
        <div>
          <dt>Safety factor</dt>
          <dd>{row.factor === null ? '—' : `× ${formatSignificant(row.factor, 3)}`}</dd>
        </div>
        <div>
          <dt>Allowable</dt>
          <dd>{stressText(row.allowable, row.unit)}</dd>
        </div>
      </dl>
      {row.status === 'NOT_ASSESSED' && (
        <p className="margin-card__note margin-card__note--warn" data-testid={`analysis-margin-reason-${row.rowId}`}>
          {row.code === '' ? 'not assessed' : row.code} · part {row.part}
        </p>
      )}
      {note !== '' && (
        <p className={classNames('margin-card__note', row.disposition === 'pending_human' && 'margin-card__note--warn')}>
          Disposition: {note}
        </p>
      )}
    </li>
  );
}
