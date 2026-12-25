// check_analysis outcome: pass / warn / fail status and its items. A finding has no point of its own: clicking it highlights the analysed parts.

import React from 'react';
import { ListRow, PanelEmpty, StatusChip, StatusLine } from '@ui/panels/PanelParts';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import type { AnalysisCase } from '@core/model/analysis';
import type { CheckView } from './analysisData';
import { needsRun, runCheckAction } from './checkActions';
import { checkText, splitNotes } from './checkText';
import { useFeaRun } from './useFeaRun';
import { CONDITION_COLORS } from './analysisItems';

const STATUS_TEXT: Readonly<Record<CheckView['status'], string>> = { pass: 'Ready', warn: 'Warnings', fail: 'Problems found' };
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const STATUS_TONE = { pass: 'ok', warn: 'warn', fail: 'bad' } as const;

interface CheckRowProps {
  item: CheckView['items'][number];
  rowKey: string;
  analysisCase: AnalysisCase;
  note?: boolean;
}

function CheckRow({ item, rowKey, analysisCase, note = false }: CheckRowProps): React.ReactElement {
  const focusItem = useFocusItem();
  const focused = useIsFocused(rowKey);
  const color = note ? CONDITION_COLORS.part : item.severity === 'error' ? CONDITION_COLORS.error : CONDITION_COLORS.warning;
  const { message, fix, action } = checkText(item, analysisCase);
  const { start, disabledReason } = useFeaRun(analysisCase.id);
  const blocked = action !== null && needsRun(action) ? disabledReason : null;
  return (
    <ListRow
      swatch={color}
      selected={focused}
      pressed={focused}
      label={`Show the analysed parts for ${item.code}`}
      onSelect={() => focusItem({ key: rowKey, label: message, color, entityIds: Object.keys(analysisCase.parts), markers: [] })}
      {...(action === null
        ? {}
        : {
            actions: (
              <button
                type="button"
                className="btn btn--sm"
                data-testid={`analysis-check-action-${item.code}`}
                disabled={blocked !== null}
                title={blocked ?? action.label}
                onClick={() => runCheckAction(action, analysisCase, start)}
              >
                {action.label}
              </button>
            ),
          })}
    >
      <span className="analysis__check-text">
        <span className="analysis__check-message">{sentence(message)}</span>
        {fix !== '' && <span className="analysis__check-fix">{sentence(fix)}</span>}
        <span className="analysis__check-code">{item.code}</span>
      </span>
    </ListRow>
  );
}

export function AnalysisChecks({
  check,
  summary,
  analysisCase,
}: {
  check: CheckView | null;
  summary: string;
  analysisCase: AnalysisCase;
}): React.ReactElement {
  if (check === null) return <StatusLine text={summary} testId="analysis-check-summary" />;
  const { findings, notes } = splitNotes(check.items);
  const errors = findings.filter((item) => item.severity === 'error').length;
  const warnings = findings.length - errors;
  const status = findings.length === 0 ? 'pass' : check.status;
  return (
    <div className="analysis__checks" data-testid="analysis-checks">
      <div className="analysis__checks-head">
        <StatusChip tone={STATUS_TONE[status]} text={STATUS_TEXT[status]} testId="analysis-check-status" />
        <span className="analysis__summary-meta">
          {errors} to fix · {warnings} to review
        </span>
      </div>
      {findings.length === 0 ? (
        <PanelEmpty compact icon="check" message="Nothing to fix" hint="The set-up is consistent and ready." />
      ) : (
        <ul className="panel__list" aria-label="Check items">
          {findings.map((item, index) => (
            <CheckRow
              key={`${item.code}-${index}`}
              item={item}
              rowKey={`analysis:check:${item.code}-${index}`}
              analysisCase={analysisCase}
            />
          ))}
        </ul>
      )}
      {notes.length > 0 && (
        <ul className="panel__list" aria-label="Good to know" data-testid="analysis-check-notes">
          {notes.map((item) => (
            <CheckRow key={item.code} item={item} rowKey={`analysis:check:${item.code}`} analysisCase={analysisCase} note />
          ))}
        </ul>
      )}
      <p className="analysis__hint">A consistency check, not a certification: a qualified person must review the analysis.</p>
    </div>
  );
}
