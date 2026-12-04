// Findings panel (07 §7.3): code, value against limit, source and remediation of every finding of check_sheet_metal / check_machining, the
// unverified marker, the standing "review required" banner and the provenance popover. Failures first, filterable by severity, each value
// drawn against its limit. Findings are facts; nothing here approves them.

import React, { useState } from 'react';
import { classNames } from '@ui/classNames';
import { KpiStrip, PanelSection } from '@ui/panels/PanelParts';
import { RatioBar } from '@ui/panels/RatioBar';
import { useStore } from '@ui/store';
import { useFocusItem } from '@ui/hooks/useFocusItem';
import { useIsFocused } from '@ui/store/focusStore';
import { ProvenancePopover } from '@ui/panels/ProvenancePopover';
import { ReviewBanner } from '@ui/panels/ReviewBanner';
import { useReadOnlyQuery } from '@ui/panels/useReadOnlyQuery';
import { FINDING_SEVERITIES, limitRatio, parseCheck, tallyFindings, worstFindingsFirst, type FtrFindingView } from './ftrData';
import { FINDING_COLORS, partFocus } from './mfgFocus';

const GLYPH: Readonly<Record<FtrFindingView['severity'], string>> = { fail: '✖', warn: '▲', info: '○' };
const SEVERITY_LABEL: Readonly<Record<FtrFindingView['severity'], string>> = { fail: 'Failures', warn: 'Warnings', info: 'Notes' };
const SEVERITY_TONE = { fail: 'bad', warn: 'warn', info: 'info' } as const;
type Severity = FtrFindingView['severity'];

/** Where the value sits against its limit: the limit is the tick, the bar is the value (span 2× the limit). */
function LimitBar({ finding }: { finding: FtrFindingView }): React.ReactElement | null {
  const ratio = limitRatio(finding);
  if (ratio === null) return null;
  return (
    <span className="finding__limit" data-testid={`ftr-finding-ratio-${finding.code}`}>
      <RatioBar
        ratio={ratio}
        span={Math.max(2, ratio * 1.05)}
        limit={1}
        tone={finding.severity === 'info' ? 'info' : finding.severity === 'fail' ? 'bad' : 'warn'}
        label={`${finding.code}: value is ${Math.round(ratio * 100)}% of the limit`}
      />
      <span className="finding__limit-text">{Math.round(ratio * 100)}% of limit</span>
    </span>
  );
}

function SeverityFilter({
  tally,
  total,
  active,
  onChange,
}: {
  tally: Readonly<Record<Severity, number>>;
  total: number;
  active: Severity | null;
  onChange: (severity: Severity | null) => void;
}): React.ReactElement {
  return (
    <div className="margin-filter" role="group" aria-label="Filter findings by severity" data-testid="ftr-filter">
      <button
        type="button"
        className={classNames('margin-filter__chip', active === null && 'margin-filter__chip--on')}
        aria-pressed={active === null}
        data-testid="ftr-filter-all"
        onClick={() => onChange(null)}
      >
        All <span className="margin-filter__count">{total}</span>
      </button>
      {FINDING_SEVERITIES.filter((severity) => tally[severity] > 0).map((severity) => (
        <button
          key={severity}
          type="button"
          className={classNames(
            'margin-filter__chip',
            `margin-filter__chip--${SEVERITY_TONE[severity]}`,
            active === severity && 'margin-filter__chip--on',
          )}
          aria-pressed={active === severity}
          data-testid={`ftr-filter-${severity}`}
          onClick={() => onChange(active === severity ? null : severity)}
        >
          {SEVERITY_LABEL[severity]} <span className="margin-filter__count">{tally[severity]}</span>
        </button>
      ))}
    </div>
  );
}

function formatMeasure(finding: FtrFindingView): string | null {
  if (finding.value === undefined && finding.limit === undefined) return null;
  const unit = finding.unit === undefined ? '' : ` ${finding.unit}`;
  const value = finding.value === undefined ? '—' : `${finding.value}${unit}`;
  return finding.limit === undefined ? value : `${value} (limit ${finding.limit}${unit})`;
}

function FindingRow({ finding, partId, index }: { finding: FtrFindingView; partId: string; index: number }): React.ReactElement {
  const measure = formatMeasure(finding);
  const document = useStore((s) => s.document);
  const focusItem = useFocusItem();
  const focus = partFocus(
    document,
    partId,
    `finding:${finding.code}:${index}`,
    `${finding.code}${measure === null ? '' : ` · ${measure}`}`,
    FINDING_COLORS[finding.severity],
    finding.ids,
  );
  const focused = useIsFocused(focus.key);
  return (
    <li
      className={classNames('finding', `finding--${finding.severity}`, focused && 'finding--focused')}
      data-testid={`ftr-finding-${finding.code}`}
    >
      <div className="finding__head">
        <span className={`status-mark status-mark--${finding.severity === 'info' ? 'not_run' : finding.severity}`}>
          <span className="status-mark__glyph" aria-hidden="true">
            {GLYPH[finding.severity]}
          </span>
          <span className="status-mark__word">{finding.severity}</span>
        </span>
        <code className="finding__code">{finding.code}</code>
        {finding.code === 'FTR_UNVERIFIED_DATA' && <span className="finding__badge">unverified</span>}
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-pressed={focused}
          title="Show the part and this finding on the model"
          data-testid={`ftr-finding-show-${finding.code}`}
          onClick={() => focusItem(focus)}
        >
          Show
        </button>
      </div>
      <p className="finding__meta">
        {finding.ids.length > 0 && <span>{finding.ids.join(', ')}</span>}
        {measure !== null && <span>{measure}</span>}
        {finding.source !== undefined && <span title="Source">{finding.source}</span>}
      </p>
      <LimitBar finding={finding} />
      <p className="finding__remediation">{finding.remediation}</p>
    </li>
  );
}

export function FtrFindingsSection({
  partId,
  command,
}: {
  partId: string;
  command: 'check_sheet_metal' | 'check_machining';
}): React.ReactElement {
  const check = useReadOnlyQuery(command, parseCheck);
  const view = check.view;
  const [severity, setSeverity] = useState<Severity | null>(null);
  const tally = tallyFindings(view?.findings ?? []);
  const [fails, warns] = [tally.fail, tally.warn];
  const shown = worstFindingsFirst(view?.findings ?? []).filter(({ finding }) => severity === null || finding.severity === severity);
  return (
    <PanelSection title="Findings" {...(view === null ? {} : { count: view.findings.length })} testId="mfg-findings">
      <div className="mfg__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={() => check.run({ id: partId })} data-testid="ftr-run">
          {view === null ? 'Run checks' : 'Re-run checks'}
        </button>
      </div>
      {view === null ? (
        <p className="panel__row-meta" role="status" data-testid="ftr-status">
          {check.summary === '' ? 'No checks run yet.' : check.summary}
        </p>
      ) : (
        <>
          {check.stale && (
            <p className="review-panel__stale" role="status" data-testid="ftr-stale">
              <span aria-hidden="true">◌</span> The model changed after these checks ran. Re-run to refresh them.
            </p>
          )}
          <KpiStrip
            label="Check summary"
            items={[
              {
                key: 'status',
                label: 'Verdict',
                value: view.status,
                tone: view.status === 'fail' ? 'bad' : view.status === 'warn' ? 'warn' : 'ok',
              },
              {
                key: 'fails',
                label: 'Failures',
                value: String(fails),
                tone: fails > 0 ? 'bad' : 'ok',
                ...(fails > 0 ? { sub: 'show these', onClick: () => setSeverity('fail') } : {}),
              },
              {
                key: 'warns',
                label: 'Warnings',
                value: String(warns),
                tone: warns > 0 ? 'warn' : 'ok',
                ...(warns > 0 ? { sub: 'show these', onClick: () => setSeverity('warn') } : {}),
              },
            ]}
          />
          {view.reviewRequired && (
            <ReviewBanner {...(view.reviewReason === undefined ? {} : { reason: view.reviewReason })} unverified={view.unverified} />
          )}
          <p className="mfg__figures" data-testid="ftr-overall">
            Overall: <strong>{view.status}</strong>
            {view.rulesSkipped.length > 0 && ` · not checked (no data): ${view.rulesSkipped.join(', ')}`}
          </p>
          {view.findings.length > 1 && (
            <SeverityFilter tally={tally} total={view.findings.length} active={severity} onChange={setSeverity} />
          )}
          {view.findings.length === 0 && (
            <p className="mfg__all-clear" role="status" data-testid="ftr-all-clear">
              <span aria-hidden="true">✓</span> No findings: every rule that had the data it needs passed.
            </p>
          )}
          <ul className="findings__list" data-testid="ftr-findings-list" aria-label="Findings, worst first">
            {shown.map(({ finding, index }) => (
              <FindingRow key={`${finding.code}-${index}`} finding={finding} partId={partId} index={index} />
            ))}
          </ul>
          <ProvenancePopover entries={view.provenance} testId="ftr-provenance" />
        </>
      )}
    </PanelSection>
  );
}
