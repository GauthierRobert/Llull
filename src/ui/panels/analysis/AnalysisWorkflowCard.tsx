// The top of an open case: its workflow in one row (parts → supports → loads → mesh → solve), where it stands in plain words, and
// the ONE action to take next: choose a material, click faces on the model, run, or look at the results.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { WorkflowStrip } from '@ui/panels/PanelParts';
import { usePaletteStore, useStore } from '@ui/store';
import type { FeaRunTool } from '@ui/store/feaRunStore';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { useMissingTools } from '@ui/store/engineToolsStore';
import type { EngineToolId } from '@protocol/capabilities';
import { MissingTools } from '@ui/studies/MissingTools';
import { StudyMaterialPicker } from '@ui/studies/StudyMaterialPicker';
import { startFacePicking } from '@ui/studies/startStudy';
import type { AnalysisWorkflow, WorkflowStepId } from './analysisWorkflow';
import { FEA_TOOL_LABEL, useFeaRun } from './useFeaRun';

const FEA_ENGINES: readonly EngineToolId[] = ['fea-mesher', 'fea-solver'];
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
  /** One of them is a mesh too coarse for the thickness of the part: refining it is one click. */
  meshTooCoarse: boolean;
  onOpenStep: (step: WorkflowStepId) => void;
  onOpenResults: () => void;
  onOpenChecks: () => void;
}

export function AnalysisWorkflowCard({
  analysisCase,
  workflow,
  partsWithoutMaterial,
  problems,
  meshTooCoarse,
  onOpenStep,
  onOpenResults,
  onOpenChecks,
}: AnalysisWorkflowCardProps): React.ReactElement {
  const openCommand = usePaletteStore((s) => s.openCommand);
  const { state: run, elapsedS, disabledReason, start, stop } = useFeaRun(analysisCase.id);
  const picking = useStudyPickStore((s) => (s.analysisId === analysisCase.id ? s.purpose : null));
  const { next } = workflow;
  const running = run.status === 'running';
  const missing = useMissingTools(FEA_ENGINES);
  const blocked = disabledReason !== null || missing.length > 0;
  const size = analysisCase.mesh.globalSize;
  /** Halved: twice the elements through every wall. The run starts once the new size is in the shared document. */
  const refineAndRun = (): void => {
    useStore.getState().dispatch(
      'set_mesh_controls',
      { analysisId: analysisCase.id, globalSize: Number((size / 2).toPrecision(2)) },
      {
        onResult: ({ changed }) => {
          if (changed) start(['fea_mesh', 'fea_solve']);
        },
      },
    );
  };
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
                disabled={blocked}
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
                  disabled={blocked}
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
                disabled={blocked}
                title="Mesh and solve again with the current set-up"
                onClick={() => start(['fea_mesh', 'fea_solve'])}
              >
                {running ? `${FEA_TOOL_LABEL[run.tool]}…` : 'Run again'}
              </button>
            </>
          )}
          {next.kind === 'results' && meshTooCoarse && (
            <button
              type="button"
              className="btn btn--sm"
              data-testid="analysis-refine"
              disabled={blocked}
              title="The mesh is too coarse for the thickness of the part: halve the element size, mesh and solve again"
              onClick={refineAndRun}
            >
              Refine the mesh and run again
            </button>
          )}
          {problems > 0 && next.kind !== 'pick' && next.kind !== 'command' && (
            <button type="button" className="analysis__problems" data-testid="analysis-problems" onClick={onOpenChecks}>
              {problems} {problems === 1 ? 'problem' : 'problems'} to review
            </button>
          )}
        </div>
      )}
      {(next?.kind === 'run' || next?.kind === 'results') && <MissingTools tools={missing} />}
      {(next?.kind === 'run' || next?.kind === 'results') && disabledReason !== null && !running && (
        <p className="analysis__hint" id={reasonId} data-testid="analysis-run-reason">
          {disabledReason}
        </p>
      )}
      {running && (
        <div className="analysis__run" data-testid="analysis-run-progress">
          <progress className="topology__progress" aria-label={`${FEA_TOOL_LABEL[run.tool]} in progress`} />
          <p className="analysis__hint">
            {FEA_TOOL_LABEL[run.tool]}, {elapsedS} s elapsed. You can keep working; the results appear here.
          </p>
          <button type="button" className="btn btn--sm" data-testid="analysis-stop" disabled={run.stopping} onClick={stop}>
            {run.stopping ? 'Stopping…' : 'Stop'}
          </button>
        </div>
      )}
      {run.status === 'stopped' && (
        <p className="analysis__hint" role="status">
          Run stopped. Nothing was recorded for the step it was on.
        </p>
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
