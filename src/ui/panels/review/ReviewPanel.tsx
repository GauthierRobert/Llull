// Review tab: runs check_prototype (read-only), shows the readiness checklist, the findings and the Explain drawer. Reviewer statuses go out
// as set_review_disposition (with the check's inputsHash). Below: the mechanism graph, the motion timeline and the reference overlay.
// The model review (issues, signed status moves, viewpoints, redlines, section box, colour profile) is the second view (09 VIS §12.11):
// one view at a time, so the verdict is the first thing the checks view shows. Severity tiles filter the findings.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { humanGatePayload } from '@core/model/humanGate';
import { withDocumentUid } from '@core/model/documentUid';
import { SignActDialog, type SignActRequest } from '@ui/components/SignActDialog';
import { getCommand } from '@core/commands/registry';
import { classNames } from '@ui/classNames';
import {
  KpiStrip,
  PanelEmpty,
  PanelHeader,
  PanelSection,
  PanelTabs,
  StatusLine,
  type Kpi,
  type PanelTab,
  type StatusTone,
} from '@ui/kit/PanelParts';
import { availableParts, CHECK_COMMAND, reviewCheckCommand, runPrototypeCheck } from '@ui/services/prototypeCheck';
import { warmPhysicsEngine } from '@ui/services/physicsRun';
import { useStore } from '@ui/store';
import { ReadinessChecklist } from './ReadinessChecklist';
import { FindingsList, type DispositionChange } from './FindingsList';
import { ExplainDrawer } from './ExplainDrawer';
import { joinDispositions } from './joinDispositions';
import { MechanismGraph } from './MechanismGraph';
import { ModelReview } from './model/ModelReview';
import { ReviewTimeline } from './ReviewTimeline';
import { ReferenceChart } from './ReferenceChart';
import { StatusMark } from './StatusMark';
import { buildChecklist, overallStatus } from '@ui/viewModel/review/checklist';
import { findFinding, flattenFindings } from '@ui/viewModel/review/findings';
import { isReviewStale, useReviewStore, type ReviewView } from '@ui/store/reviewStore';
import { parsePrototypeReview, type CheckResult, type CheckStatus } from '@ui/viewModel/review/reviewTypes';

const DISPOSITION_COMMAND = 'set_review_disposition';

/** Severity tiles; a non-empty tile filters the findings to its severity and brings them into view. */
function summaryKpis(checks: readonly CheckResult[]): Kpi[] {
  const tile = (key: string, label: string, status: CheckStatus, tone: StatusTone): Kpi => {
    const count = countOf(checks, status);
    // An empty tile filters to nothing: it stays a plain number.
    if (count === 0) return { key, label, value: '0', tone };
    return {
      key,
      label,
      value: String(count),
      sub: 'show these',
      tone,
      onClick: () => {
        useReviewStore.getState().setSeverityFilter(status);
        requestAnimationFrame(() => globalThis.document.getElementById('review-findings')?.scrollIntoView?.({ block: 'start' }));
      },
    };
  };
  return [
    tile('review-fail', 'Failing', 'fail', countOf(checks, 'fail') > 0 ? 'bad' : 'ok'),
    tile('review-warn', 'Warnings', 'warn', countOf(checks, 'warn') > 0 ? 'warn' : 'ok'),
    tile('review-pass', 'Passing', 'pass', 'ok'),
  ];
}

function viewTabs(checks: readonly CheckResult[], ran: boolean, openIssues: number): PanelTab<ReviewView>[] {
  const fails = countOf(checks, 'fail');
  const checksBadge: Pick<PanelTab<ReviewView>, 'badge' | 'tone'> = !ran
    ? {}
    : fails > 0
      ? { badge: String(fails), tone: 'bad' }
      : { badge: '✓', tone: 'ok' };
  return [
    { id: 'checks', label: 'Checks', ...checksBadge },
    { id: 'model', label: 'Model review', ...(openIssues > 0 ? { badge: String(openIssues), tone: 'warn' as const } : {}) },
  ];
}

const countOf = (checks: readonly CheckResult[], status: CheckStatus): number =>
  flattenFindings(checks).filter(({ item }) => item.status === status).length;

function useRunChecks(): () => void {
  const document = useStore((s) => s.document);
  return useCallback(() => {
    const { setBusy, setStatus, setResult } = useReviewStore.getState();
    setBusy(true);
    setStatus('');
    const source = { entities: document.entities, dynamics: document.dynamics };
    void runPrototypeCheck({}, setStatus).then((run) => {
      const review = parsePrototypeReview(run.data);
      if (review === null) setStatus(run.summary);
      else {
        setResult(review, source);
        setStatus('');
      }
      setBusy(false);
    });
  }, [document]);
}

const PART_LABELS: Readonly<Record<string, string>> = {
  check_assembly: 'buildability (solids, overlaps, floating parts, walls)',
  check_mechanism: 'mechanism mobility (DOF)',
  check_motion_clearance: 'clearance in motion',
  check_dynamics: 'dynamics inputs and solver self-checks',
};

/** "Runs the buildability check …; dynamics reads “not run” here." for the checks this app can run. */
function partsText(parts: readonly string[]): string {
  const missing = [
    ...(parts.includes('check_mechanism') ? [] : ['mechanism']),
    ...(parts.includes('check_motion_clearance') ? [] : ['motion clearance']),
    ...(parts.includes('check_dynamics') ? [] : ['dynamics']),
  ];
  const runs = `Runs ${parts.map((name) => PART_LABELS[name] ?? name).join(', ')}`;
  return missing.length === 0 ? `${runs}.` : `${runs}; ${missing.join(', ')} ${missing.length === 1 ? 'reads' : 'read'} “not run” here.`;
}

/** The verdict in words; "ready for review" is not an approval, so it never reads as a pass. */
function VerdictLine({ verdict }: { verdict: string }): React.ReactElement {
  const ready = verdict === 'ready_for_review';
  return (
    <p className={`review-panel__verdict review-panel__verdict--${ready ? 'ready' : 'blocked'}`} data-testid="review-verdict">
      <StatusMark status={ready ? 'info' : 'fail'} label={ready ? 'ready for review' : 'blocked'} />{' '}
      {ready ? 'No failing check: a qualified engineer reviews it next.' : 'A check fails (accepted fails included): fix it, then re-run.'}
    </p>
  );
}

export function ReviewPanel({ className }: { className?: string }): React.ReactElement {
  // the backend serves the engine: load it into the physics worker while it is reachable, so a simulation still runs if it goes away
  useEffect(() => warmPhysicsEngine(), []);
  const stored = useReviewStore((s) => s.result);
  const dispositions = useStore((s) => s.document.prototype?.dispositions);
  // dispositions are joined here over the stored result: an edit shows at once, the checks re-run only on request
  const result = useMemo(
    () => (stored === null || dispositions === undefined ? stored : joinDispositions(stored, dispositions)),
    [stored, dispositions],
  );
  const source = useReviewStore((s) => s.source);
  const busy = useReviewStore((s) => s.busy);
  const status = useReviewStore((s) => s.status);
  const explainKey = useReviewStore((s) => s.explainKey);
  const markersShown = useReviewStore((s) => s.markersShown);
  const entities = useStore((s) => s.document.entities);
  const dynamics = useStore((s) => s.document.dynamics);
  const documentUid = useStore((s) => s.document.uid ?? '');
  const dispatch = useStore((s) => s.dispatch);
  const view = useReviewStore((s) => s.view);
  const openIssues = useStore((s) => {
    const issues = s.document.review?.issues ?? {};
    return Object.values(issues).filter((issue) => issue.status === 'open' || issue.status === 'in_progress').length;
  });
  const run = useRunChecks();
  const checkCommand = reviewCheckCommand();
  const canCheck = checkCommand !== null;
  const canDispose = getCommand(DISPOSITION_COMMAND) !== undefined;
  const stale = isReviewStale(source, { entities, dynamics });

  const [signing, setSigning] = useState<SignActRequest | null>(null);
  const onDisposition = (change: DispositionChange): void => {
    if (!canDispose) return;
    if (change.status !== 'accepted') return void dispatch(DISPOSITION_COMMAND, change);
    // Accepting a finding is a human-only act: it needs a signature by a trusted key over exactly this finding, check hash and comment.
    setSigning({
      title: 'Accept finding',
      summary: `Sign your acceptance of ${change.findingKey}. An accepted fail still reads "fail (accepted)": it is recorded, never a pass.`,
      act: DISPOSITION_COMMAND,
      payload: (nonce) =>
        humanGatePayload(
          'accept a prototype review finding',
          [change.findingKey],
          withDocumentUid({ inputsHash: change.inputsHash, comment: change.comment.trim() }, documentUid),
          nonce,
        ),
      onSigned: (confirmation) => dispatch(DISPOSITION_COMMAND, { ...change, confirmation }),
    });
  };
  const checks = result?.checks ?? [];
  const explained = explainKey === null ? undefined : findFinding(checks, explainKey);

  return (
    <aside className={classNames('panel review-panel', className)} aria-label="Review">
      <PanelHeader title="Review" count={flattenFindings(checks).length} countLabel={`${flattenFindings(checks).length} findings`}>
        {result !== null && <StatusMark status={overallStatus(checks, stale)} />}
      </PanelHeader>
      <PanelTabs
        label="Review views"
        idBase="review"
        tabs={viewTabs(checks, result !== null, openIssues)}
        active={view}
        onSelect={useReviewStore.getState().setView}
      />
      <div id="review-panel-model" role="tabpanel" aria-labelledby="review-tab-model" hidden={view !== 'model'}>
        <ModelReview />
      </div>
      <div id="review-panel-checks" role="tabpanel" aria-labelledby="review-tab-checks" hidden={view !== 'checks'}>
        <div className="review-panel__run">
          <button type="button" className="btn btn--primary btn--sm" disabled={!canCheck || busy} onClick={run} data-testid="review-run">
            {busy ? 'Checking…' : result === null ? 'Run checks' : 'Re-run checks'}
          </button>
          {!canCheck && (
            <p className="panel__row-meta" data-testid="review-unavailable">
              Prototype checks are not available yet.
            </p>
          )}
          {canCheck && checkCommand !== CHECK_COMMAND && (
            <p className="panel__row-meta review-panel__hint" data-testid="review-assembly-only">
              {partsText(availableParts())}
            </p>
          )}
        </div>
        <StatusLine text={status} testId="review-status" />
        {stale && (
          <p className="review-panel__stale" role="status" data-testid="review-stale">
            <span aria-hidden="true">◌</span> The model changed after these checks ran. Re-run to refresh them.
          </p>
        )}
        {result === null ? (
          <PanelEmpty
            icon="check"
            message="No checks run yet."
            hint="Run the checks to see whether the model is ready to build and move."
            compact
          />
        ) : (
          <>
            {result.verdict !== undefined && <VerdictLine verdict={result.verdict} />}
            {result.ownerSummary !== undefined && (
              <p className="review-panel__summary" data-testid="review-summary">
                {result.ownerSummary}
              </p>
            )}
            {(result.staleDispositions?.length ?? 0) > 0 && (
              <p className="review-panel__stale" role="status" data-testid="review-stale-dispositions">
                <span aria-hidden="true">◌</span> {result.staleDispositions?.length} disposition(s) were made on other inputs: re-review{' '}
                {result.staleDispositions?.join(', ')}.
              </p>
            )}
            <KpiStrip label="Review summary" items={summaryKpis(checks)} />
            <label className="loads-check review-panel__markers">
              <input
                type="checkbox"
                checked={markersShown}
                onChange={(event) => useReviewStore.getState().setMarkersShown(event.target.checked)}
                data-testid="review-markers-shown"
              />
              Mark findings on the model
            </label>
            <PanelSection title="Readiness" testId="review-readiness">
              <ReadinessChecklist rows={buildChecklist(checks, stale)} onExplain={useReviewStore.getState().openExplain} />
            </PanelSection>
            <div id="review-findings">
              <PanelSection title="Findings" count={flattenFindings(checks).length} testId="review-findings">
                <FindingsList
                  checks={checks}
                  dispositionAvailable={canDispose}
                  onDisposition={onDisposition}
                  onExplain={useReviewStore.getState().openExplain}
                />
              </PanelSection>
            </div>
            <PanelSection collapsible title="Mechanism" testId="review-mechanism">
              <MechanismGraph />
            </PanelSection>
            <PanelSection collapsible title="Motion" testId="review-motion">
              <ReviewTimeline checks={checks} durationS={result.durationS ?? null} />
            </PanelSection>
            <PanelSection collapsible title="Matches reality" testId="review-reality">
              <ReferenceChart checks={checks} />
            </PanelSection>
          </>
        )}
      </div>
      {signing !== null && <SignActDialog request={signing} onClose={() => setSigning(null)} />}
      {explained !== undefined && (
        <ExplainDrawer result={explained.result} item={explained.item} onClose={() => useReviewStore.getState().openExplain(null)} />
      )}
    </aside>
  );
}
