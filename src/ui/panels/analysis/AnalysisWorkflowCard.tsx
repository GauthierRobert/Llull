// The top of an open case: its workflow in one row (parts → supports → loads → mesh → solve), where it stands in plain words, and
// the ONE action to take next: choose a material, click faces on the model, run, or look at the results.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { WorkflowStrip } from '@ui/panels/PanelParts';
import { usePaletteStore } from '@ui/store';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { StudyMaterialPicker } from '@ui/studies/StudyMaterialPicker';
import { startFacePicking } from '@ui/studies/startStudy';
import type { AnalysisWorkflow, FeaRunTool, WorkflowStepId } from './analysisWorkflow';
import { FEA_TOOL_LABEL, useFeaRun } from './useFeaRun';

const TOOL_NAME = { fea_mesh: 'mesher', fea_solve: 'solver' } as const;

/** What went wrong in one line; the transport's own text stays one click away. */
function failureHeadline(tool: FeaRunTool, summary: string): string {
  if (/TOOL_MISSING|not found|not installed/i.test(summary)) return `The ${TOOL_NAME[tool]} is not installed on this machine.`;
  return `${FEA_TOOL_LABEL[tool]} did not finish.`;
}

interface AnalysisWorkflowCardProps {
  analysisCase: AnalysisCase;
  workflow: AnalysisWorkflow;
  partsWithoutMaterial: readonly string[];
  /** Blocking findings of check_analysis (errors), shown as a link to the Checks view. */
  problems: number;
  onOpenStep: (step: WorkflowStepId) => void;
  onOpenResults: () => void;
  onOpenChecks: () => void;
}

export function AnalysisWorkflowCard({
  analysisCase,
  workflow,
  partsWithoutMaterial,
  problems,
  onOpenStep,
  onOpenResults,
  onOpenChecks,
}: AnalysisWorkflowCardProps): React.ReactElement {
  const openCommand = usePaletteStore((s) => s.openCommand);
  const { state: run, disabledReason, start } = useFeaRun(analysisCase.id);
  const picking = useStudyPickStore((s) => (s.analysisId === analysisCase.id ? s.purpose : null));
  const { next } = workflow;
  const running = run.status === 'running';
  const reasonId = `analysis-run-reason-${analysisCase.id}`;

  return (
    <div className="analysis__workflow" data-testid="analysis-workflow">
      <WorkflowStrip
        label="Analysis workflow"
        steps={workflow.steps}
        currentId={next?.step ?? null}
        onSelect={(id) => onOpenStep(id as WorkflowStepId)}
      />
      <p className="analysis__next" data-testid="analysis-next-step">
        {workflow.headline}
      </p>
      {next?.kind === 'material' && <StudyMaterialPicker study={analysisCase} entityIds={partsWithoutMaterial} />}
      {next !== null && next.kind !== 'material' && (
        <div className="analysis__next-actions">
          {next.kind === 'command' && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-testid="analysis-next-action"
              onClick={() => openCommand(next.command, { analysisId: analysisCase.id })}
            >
              {next.label}
            </button>
          )}
          {next.kind === 'pick' && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-testid="analysis-next-action"
              disabled={picking === next.purpose}
              onClick={() => startFacePicking(analysisCase, next.purpose)}
            >
              {picking === next.purpose ? 'Click faces on the model…' : next.label}
            </button>
          )}
          {next.kind === 'run' && (
            <>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                data-testid="analysis-next-action"
                disabled={disabledReason !== null}
                aria-describedby={disabledReason === null ? undefined : reasonId}
                onClick={() => start(next.tools)}
              >
                {running ? `${FEA_TOOL_LABEL[run.tool]}…` : next.label}
              </button>
              {next.tools.length > 1 && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  data-testid="analysis-mesh-only"
                  disabled={disabledReason !== null}
                  title="Build the mesh without solving, to review it first"
                  onClick={() => start(['fea_mesh'])}
                >
                  Mesh only
                </button>
              )}
            </>
          )}
          {next.kind === 'results' && (
            <>
              <button type="button" className="btn btn--primary btn--sm" data-testid="analysis-next-action" onClick={onOpenResults}>
                {next.label}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                data-testid="analysis-rerun"
                disabled={disabledReason !== null}
                title="Mesh and solve again with the current set-up"
                onClick={() => start(['fea_mesh', 'fea_solve'])}
              >
                {running ? `${FEA_TOOL_LABEL[run.tool]}…` : 'Run again'}
              </button>
            </>
          )}
          {problems > 0 && next.kind !== 'pick' && next.kind !== 'command' && (
            <button type="button" className="analysis__problems" data-testid="analysis-problems" onClick={onOpenChecks}>
              {problems} {problems === 1 ? 'problem' : 'problems'} to review
            </button>
          )}
        </div>
      )}
      {(next?.kind === 'run' || next?.kind === 'results') && disabledReason !== null && !running && (
        <p className="analysis__hint" id={reasonId} data-testid="analysis-run-reason">
          {disabledReason}
        </p>
      )}
      {running && (
        <div className="analysis__run" data-testid="analysis-run-progress">
          <progress className="topology__progress" aria-label={`${FEA_TOOL_LABEL[run.tool]} in progress`} />
          <p className="analysis__hint">
            {FEA_TOOL_LABEL[run.tool]}, {run.elapsedS} s elapsed. The panel updates when it finishes.
          </p>
        </div>
      )}
      {run.status === 'failed' && (
        <div className="analysis__run analysis__run--failed" role="alert" data-testid="analysis-run-failed">
          <strong>{failureHeadline(run.tool, run.summary)}</strong>
          <details>
            <summary>Details</summary>
            {run.summary}
            {run.remediation !== '' && <span className="analysis__run-fix"> {run.remediation}</span>}
          </details>
        </div>
      )}
    </div>
  );
}
