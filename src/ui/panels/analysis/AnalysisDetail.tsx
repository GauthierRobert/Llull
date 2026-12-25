// The open case of the Analysis panel: verdict + workflow on top, then ONE view at a time (set-up, results, checks, more).
// Inactive views stay mounted (hidden) so their plot choices and host queries survive a tab switch.

import React from 'react';
import type { CadDocument } from '@core/model/types';
import { PanelTabs, StatusChip, StatusLine, type PanelTab, type StatusTone } from '@ui/panels/PanelParts';
import type { CheckView, DescribeView } from './analysisData';
import type { SetupItems } from './analysisItems';
import { AnalysisActions } from './AnalysisActions';
import { AnalysisChecks } from './AnalysisChecks';
import { AnalysisKpis } from './AnalysisKpis';
import { AnalysisOnModel } from './AnalysisOnModel';
import { AnalysisResults } from './AnalysisResults';
import { AnalysisSetup } from './AnalysisSetup';
import { AnalysisSolvedSections } from './AnalysisSolvedSections';
import { isHeat } from './analysisFields';
import { resultsOutdated } from './analysisState';
import { AnalysisStateBadge } from './AnalysisStateBadge';
import { AnalysisVerdict } from './AnalysisVerdict';
import { AnalysisWorkflowCard } from './AnalysisWorkflowCard';
import { ANALYSIS_KIND } from '@ui/studies/studyList';
import { partsWithoutMaterial } from '@ui/studies/partStudy';
import { splitNotes } from './checkText';
import { blockingProblems, buildWorkflow, type AnalysisWorkflow, type WorkflowStepId } from './analysisWorkflow';
import { useAnalysisViewStore, type AnalysisTab } from './analysisViewStore';
import { TopologyPanel } from './TopologyPanel';
import { VerificationPanel } from './VerificationPanel';

interface AnalysisDetailProps {
  described: DescribeView;
  check: CheckView | null;
  checkSummary: string;
  items: SetupItems | null;
  document: CadDocument;
  mode: number;
  onSelectMode: (mode: number) => void;
}

function verdict(workflow: AnalysisWorkflow, state: string): { tone: StatusTone; text: string } {
  const { next } = workflow;
  if (state === 'stale') return { tone: 'warn', text: 'Out of date' };
  if (next === null) return { tone: 'bad', text: 'Not verified' };
  if (next.kind === 'results') return { tone: 'ok', text: 'Solved' };
  if (next.kind !== 'run') return { tone: 'warn', text: 'Set-up incomplete' };
  return { tone: 'info', text: next.step === 'mesh' ? 'Ready to run' : 'Ready to solve' };
}

function checkBadge(check: CheckView | null): Pick<PanelTab<AnalysisTab>, 'badge' | 'tone'> {
  if (check === null) return {};
  // Notes about the inputs are listed, not counted: a badge on every study says nothing.
  const { findings } = splitNotes(check.items);
  if (findings.length === 0) return { badge: '✓', tone: 'ok' };
  return { badge: String(findings.length), tone: blockingProblems(check.items) > 0 ? 'bad' : 'warn' };
}

function scrollToStep(step: WorkflowStepId): void {
  // After the tab switch has rendered.
  requestAnimationFrame(() => globalThis.document.getElementById(`analysis-step-${step}`)?.scrollIntoView({ block: 'nearest' }));
}

export function AnalysisDetail({
  described,
  check,
  checkSummary,
  items,
  document,
  mode,
  onSelectMode,
}: AnalysisDetailProps): React.ReactElement {
  const { analysisCase, state } = described;
  const solved = state === 'solved';
  const pickedTab = useAnalysisViewStore((s) => s.tab);
  const setTab = useAnalysisViewStore((s) => s.setTab);
  const tab: AnalysisTab = pickedTab ?? (solved ? 'results' : 'setup');
  const withoutMaterial = partsWithoutMaterial(document, analysisCase);
  const workflow = buildWorkflow(analysisCase, state, withoutMaterial.length);
  const { tone, text } = verdict(workflow, state);
  const problems = blockingProblems(check?.items ?? []);
  const studies = (analysisCase.studyOrder ?? []).length + (analysisCase.topologyOrder ?? []).length;
  const tabs: PanelTab<AnalysisTab>[] = [
    { id: 'setup', label: 'Set-up' },
    { id: 'results', label: 'Results', ...(solved ? { badge: '✓', tone: 'ok' as const } : {}) },
    { id: 'checks', label: 'Checks', ...checkBadge(check) },
    { id: 'studies', label: 'More', ...(studies > 0 ? { badge: String(studies) } : {}) },
  ];
  const openStep = (step: WorkflowStepId): void => {
    setTab(step === 'solve' ? 'results' : 'setup');
    if (step !== 'solve') scrollToStep(step);
  };
  const panel = (id: AnalysisTab): { id: string; role: 'tabpanel'; 'aria-labelledby': string; hidden: boolean } => ({
    id: `analysis-panel-${id}`,
    role: 'tabpanel',
    'aria-labelledby': `analysis-tab-${id}`,
    hidden: tab !== id,
  });

  return (
    <>
      <div className="analysis__summary" data-testid="analysis-summary">
        <StatusChip tone={tone} text={text} testId="analysis-state-chip" />
        <span className="analysis__summary-meta" data-testid="analysis-meta">
          {ANALYSIS_KIND[analysisCase.type]}
        </span>
        <AnalysisStateBadge state={state} withMeaning testId="analysis-state-badge" />
      </div>
      {described.problem !== null && <StatusLine text={described.problem} />}
      <AnalysisWorkflowCard
        analysisCase={analysisCase}
        workflow={workflow}
        partsWithoutMaterial={withoutMaterial}
        problems={problems}
        meshTooCoarse={check?.items.some((item) => item.code === 'FEA_MESH_INADEQUATE') === true}
        onOpenStep={openStep}
        onOpenResults={() => setTab('results')}
        onOpenChecks={() => setTab('checks')}
      />
      <PanelTabs label="Analysis views" idBase="analysis" tabs={tabs} active={tab} onSelect={setTab} />
      <div {...panel('setup')}>
        <AnalysisOnModel thermal={analysisCase.thermal !== undefined} mechanical={!isHeat(analysisCase)} solved={solved} />
        <AnalysisSetup analysisCase={analysisCase} document={document} />
      </div>
      <div {...panel('results')}>
        {solved && <AnalysisVerdict analysisCase={analysisCase} document={document} items={check?.items ?? []} />}
        {items !== null && solved && <AnalysisKpis analysisCase={analysisCase} items={items} />}
        <AnalysisResults
          key={`results-${analysisCase.id}`}
          analysisCase={analysisCase}
          solved={solved || (analysisCase.results !== undefined && !resultsOutdated(state))}
          stale={analysisCase.results !== undefined && resultsOutdated(state)}
        />
        {solved && (
          <AnalysisSolvedSections analysisCase={analysisCase} document={document} items={items} mode={mode} onSelectMode={onSelectMode} />
        )}
      </div>
      <div {...panel('checks')}>
        <AnalysisChecks check={check} summary={checkSummary} analysisCase={analysisCase} />
      </div>
      <div {...panel('studies')}>
        {(solved || (analysisCase.studyOrder ?? []).length > 0) && (
          <VerificationPanel key={`verification-${analysisCase.id}`} analysisCase={analysisCase} />
        )}
        {analysisCase.type === 'static' && <TopologyPanel key={`topology-${analysisCase.id}`} analysisId={analysisCase.id} />}
        <AnalysisActions key={`actions-${analysisCase.id}`} analysisCase={analysisCase} />
      </div>
    </>
  );
}
