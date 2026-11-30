// The verdict of check_motion_truth as a badge (trusted / plausible / not trusted) and what keeps it from "trusted": the failing, warned and
// not-run items with their remediation. The command's own words, never a rewording that could read as an approval.

import React from 'react';
import { StatusChip, type StatusTone } from '@ui/panels/PanelParts';
import type { TruthVerdict, TruthView } from './driveData';

const TONE: Readonly<Record<TruthVerdict, StatusTone>> = { trusted: 'ok', plausible: 'warn', not_trusted: 'bad' };
const LABEL: Readonly<Record<TruthVerdict, string>> = { trusted: 'Trusted', plausible: 'Plausible', not_trusted: 'Not trusted' };

export function TruthBadge({ truth }: { truth: TruthView }): React.ReactElement {
  const { counts } = truth;
  return (
    <div className="drive-truth" data-testid="drive-truth" data-verdict={truth.verdict}>
      <StatusChip tone={TONE[truth.verdict]} text={`Motion truth: ${LABEL[truth.verdict]}`} testId="drive-truth-badge" />
      <span className="panel__row-meta">
        {counts.fail} fail · {counts.warn} warn · {counts.not_run} not run · {counts.pass} pass
        {truth.scope === '' || truth.scope === 'all outputs' ? '' : ` · ${truth.scope}`}
        {truth.weakest === null ? '' : ` · weakest input ${truth.weakest.id} (grade ${truth.weakest.grade})`}
      </span>
      {truth.open.length > 0 && (
        <ul className="drive-truth__items" data-testid="drive-truth-items">
          {truth.open.map((item, index) => (
            <li key={`${item.code}-${index}`} data-status={item.status}>
              <strong>{item.code}</strong> ({item.status.replace('_', ' ')}){item.note === null ? '' : `: ${item.note}`}
              {item.remediation === '' ? '' : ` ${item.remediation}`}
            </li>
          ))}
        </ul>
      )}
      <p className="panel__row-meta">Computed by llull, not approved: a qualified engineer must review.</p>
    </div>
  );
}
