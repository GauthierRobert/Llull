// Flow browser (12 CFD): the flow cases, their recorded result and grid study with their state (current, stale, unverified, not converged),
// the solve / stop controls, and what is drawn on the model (FlowOverlay). Document changes go through `dispatch` (create / delete case);
// the solve and the result queries are host transports (`cfd_solve`, `cfd_stop`, `cfd_slice`, `cfd_streamlines`), read-only here.

import React, { useEffect, useMemo, useRef } from 'react';
import '@ui/styles/panels/flow.css';
import { useStore } from '@ui/store';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { useFlowViewStore } from '@ui/store/flowViewStore';
import { PanelEmpty, PanelHeader, WorkflowStrip, type WorkflowStepView } from '@ui/panels/PanelParts';
import { useHostQuery } from '@ui/panels/analysis/useHostQuery';
import { classNames } from '@ui/classNames';
import { FlowCaseForm } from './FlowCaseForm';
import { FlowCaseList } from './FlowCaseList';
import { FlowLayersSection } from './FlowLayersSection';
import { FlowResultSection } from './FlowResultSection';
import { isCoarse } from './flowReference';
import { FlowSolveSection } from './FlowSolveSection';
import { FlowStudySection } from './FlowStudySection';
import { freeCaseId, parseFlowReport, type FlowCase, type FlowResult } from './flowData';
import { useDropStaleLayers } from './useFlowLayers';

/** The case at a glance: defined, solved, drawn. */
function flowSteps(cfdCase: FlowCase, result: FlowResult | undefined, stale: boolean, drawn: boolean): WorkflowStepView[] {
  const bodies = cfdCase.entityIds.length;
  return [
    { id: 'case', label: 'Case', status: 'done', detail: `${bodies} ${bodies === 1 ? 'body' : 'bodies'}` },
    {
      id: 'solve',
      label: 'Solve',
      status: result === undefined ? 'todo' : stale || !result.converged ? 'attention' : 'done',
      detail: result === undefined ? 'to do' : stale ? 'out of date' : result.converged ? 'converged' : 'not converged',
    },
    {
      id: 'view',
      label: 'On model',
      status: result === undefined || stale ? 'optional' : drawn ? 'done' : 'todo',
      detail: result === undefined || stale ? 'after the solve' : drawn ? 'shown' : 'slice, streamlines',
    },
  ];
}

const STEP_SECTION: Readonly<Record<string, string>> = { case: 'flow-new-case', solve: 'flow-solve-section', view: 'flow-layers' };

const NO_CASES: Readonly<Record<string, FlowCase>> = {};
const NO_RESULTS: Readonly<Record<string, FlowResult>> = {};

export function FlowPanel({ className }: { className?: string }): React.ReactElement {
  const cfd = useStore((s) => s.document.cfd);
  const cases = cfd?.cases ?? NO_CASES;
  const results = cfd?.results ?? NO_RESULTS;
  const caseIds = Object.keys(cases);
  const picked = useFlowViewStore((s) => s.caseId);
  const setCase = useFlowViewStore((s) => s.setCase);
  const last = useFlowViewStore((s) => s.lastCaseId);
  const selectedId = [picked, last].find((id) => id !== null && Object.hasOwn(cases, id)) ?? caseIds[0] ?? null;
  const selected = selectedId === null ? undefined : cases[selectedId];
  const result = selectedId === null ? undefined : results[selectedId];
  const study = selectedId === null ? undefined : cfd?.studies?.[selectedId];
  const drawn = useFlowViewStore((s) => s.slice.status === 'ready' || s.streamlines.status === 'ready' || s.surface.status === 'ready');
  const panelRef = useRef<HTMLElement>(null);

  // The panel shows (and the overlay draws) the first case until one is picked. A pick that is not a case of the document (deleted) falls
  // back to the shown case; a case just created online is not in the document yet, so its pick waits in `pending` until it appears.
  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (pending.current !== null && Object.hasOwn(cases, pending.current)) {
      setCase(pending.current);
      pending.current = null;
    } else if (selectedId !== picked && pending.current === null) setCase(selectedId);
  }, [cases, picked, selectedId, setCase]);
  useEffect(() => () => useFlowViewStore.getState().setCase(null), []);
  const caseKey = Object.keys(cases).join('|');
  useEffect(() => {
    useFlowViewStore.getState().pruneSolves(caseKey === '' ? [] : caseKey.split('|'));
  }, [caseKey]);
  const onCreated = (caseId: string): void => {
    if (Object.hasOwn(cases, caseId)) setCase(caseId);
    else pending.current = caseId;
  };

  // The report depends on the geometry too (flow-surface staleness), so any document change but the selection asks again.
  const document = useDocumentWithoutSelection();
  const reportQuery = useHostQuery('cfd_report', result === undefined || selectedId === null ? null : { caseId: selectedId }, document);
  const report = useMemo(
    () => (reportQuery.status === 'done' && !reportQuery.isError ? parseFlowReport(reportQuery.data) : null),
    [reportQuery],
  );
  useDropStaleLayers(result?.resultsHash ?? null, report?.stale === true);
  const blocked = report?.stale === true ? 'The result is stale: solve again to draw it.' : null;

  return (
    <aside ref={panelRef} className={classNames('panel flow-panel', className)} aria-label="Flow" data-testid="flow-panel">
      <PanelHeader title="Flow" count={caseIds.length} countLabel={`${caseIds.length} flow cases`} />
      {selected === undefined ? (
        <PanelEmpty
          icon="flow"
          message="No flow study yet"
          hint="Select the parts the air flows around, choose a speed, then solve."
          compact
        />
      ) : (
        <FlowCaseList cases={cases} results={results} selectedId={selectedId} report={report} onSelect={setCase} />
      )}
      <FlowCaseForm suggestedId={freeCaseId(cases)} onCreated={onCreated} startOpen={caseIds.length === 0} />
      {selected !== undefined && selectedId !== null && (
        <>
          <WorkflowStrip
            label="Flow case steps"
            steps={flowSteps(selected, result, report?.stale === true, drawn)}
            currentId={result === undefined || report?.stale === true ? 'solve' : 'view'}
            onSelect={(id) =>
              panelRef.current?.querySelector(`[data-testid="${STEP_SECTION[id] ?? ''}"]`)?.scrollIntoView?.({ block: 'start' })
            }
          />
          <FlowSolveSection caseId={selectedId} />
          {result !== undefined && (
            <FlowResultSection
              result={result}
              report={report}
              coarse={isCoarse(selected)}
              cellsPerLength={selected.cellsPerReferenceLength}
            />
          )}
          {study !== undefined && (
            <FlowStudySection study={study} staleReasons={report?.study?.stale === true ? report.study.staleReasons : null} />
          )}
          {result !== undefined && <FlowLayersSection key={selectedId} cfdCase={selected} blocked={blocked} />}
        </>
      )}
    </aside>
  );
}
