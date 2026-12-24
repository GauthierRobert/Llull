// check_analysis outcome: pass / warn / fail status and its items. A finding has no point of its own: clicking it highlights the analysed parts.

import React from 'react';
import { ListRow, PanelEmpty, StatusChip, StatusLine } from '@ui/kit/PanelParts';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import type { CheckView } from '@ui/viewModel/analysis/analysisData';
import { CONDITION_COLORS } from '@ui/viewModel/analysis/analysisItems';

const STATUS_TEXT: Readonly<Record<CheckView['status'], string>> = { pass: 'Ready', warn: 'Warnings', fail: 'Problems found' };
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const STATUS_TONE = { pass: 'ok', warn: 'warn', fail: 'bad' } as const;

interface CheckRowProps {
  item: CheckView['items'][number];
  rowKey: string;
  partIds: readonly string[];
}

function CheckRow({ item, rowKey, partIds }: CheckRowProps): React.ReactElement {
  const focusItem = useFocusItem();
  const focused = useIsFocused(rowKey);
  const color = item.severity === 'error' ? CONDITION_COLORS.error : CONDITION_COLORS.warning;
  return (
    <ListRow
      swatch={color}
      selected={focused}
      pressed={focused}
      label={`Show the analysed parts for ${item.code}`}
      onSelect={() => focusItem({ key: rowKey, label: `${item.code}: ${item.message}`, color, entityIds: partIds, markers: [] })}
    >
      <span className="analysis__check-text">
        <span className="analysis__check-message">{sentence(item.message)}</span>
        {item.remediation !== '' && <span className="analysis__check-fix">{sentence(item.remediation)}</span>}
        <span className="analysis__check-code">{item.code}</span>
      </span>
    </ListRow>
  );
}

export function AnalysisChecks({
  check,
  summary,
  partIds,
}: {
  check: CheckView | null;
  summary: string;
  partIds: readonly string[];
}): React.ReactElement {
  if (check === null) return <StatusLine text={summary} testId="analysis-check-summary" />;
  const errors = check.items.filter((item) => item.severity === 'error').length;
  const warnings = check.items.length - errors;
  return (
    <div className="analysis__checks" data-testid="analysis-checks">
      <div className="analysis__checks-head">
        <StatusChip tone={STATUS_TONE[check.status]} text={STATUS_TEXT[check.status]} testId="analysis-check-status" />
        <span className="analysis__summary-meta">
          {errors} to fix · {warnings} to review
        </span>
      </div>
      {check.items.length === 0 ? (
        <PanelEmpty compact icon="check" message="Nothing to fix" hint="The set-up is consistent and ready." />
      ) : (
        <ul className="panel__list" aria-label="Check items">
          {check.items.map((item, index) => (
            <CheckRow key={`${item.code}-${index}`} item={item} rowKey={`analysis:check:${item.code}-${index}`} partIds={partIds} />
          ))}
        </ul>
      )}
      <p className="analysis__hint">A consistency check, not a certification: a qualified person must review the analysis.</p>
    </div>
  );
}
