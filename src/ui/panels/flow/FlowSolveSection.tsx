// Run controls of a case: `cfd_solve` (optionally the three-grid study) and `cfd_stop`, through the backend transport.

import React, { useState } from 'react';
import type { EngineToolId } from '@protocol/capabilities';
import { useStore } from '@ui/store';
import { useMissingTools } from '@ui/store/engineToolsStore';
import { MissingTools } from '@ui/studies/MissingTools';
import { OptionSelect } from '@ui/panels/OptionSelect';
import { PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { FlowSolveProgress, useSolveJob } from './FlowSolveProgress';
import { allowsGridStudy } from './flowReference';
import { useFlowSolve, type FlowSolveOptions } from './useFlowSolve';

const FLOW_ENGINES: readonly EngineToolId[] = ['flow-solver'];
const DEVICES: readonly FlowSolveOptions['device'][] = ['auto', 'gpu', 'cpu'];
const DEVICE_TEXT: Readonly<Record<FlowSolveOptions['device'], string>> = {
  cpu: 'CPU (slower, repeatable to the last digit)',
  auto: 'Auto (GPU when available)',
  gpu: 'GPU',
};

export function FlowSolveSection({ caseId }: { caseId: string }): React.ReactElement {
  const { state, elapsedS, disabledReason, stopNote, start, stop } = useFlowSolve(caseId);
  const provable = useStore((s) => {
    const flowCase = s.document.cfd?.cases[caseId];
    return flowCase !== undefined && allowsGridStudy(flowCase);
  });
  const [wantsStudy, setGridStudy] = useState(false);
  const gridStudy = provable && wantsStudy;
  const [device, setDevice] = useState<FlowSolveOptions['device']>('auto');
  const running = state.status === 'running';
  const job = useSolveJob(caseId);
  const missing = useMissingTools(FLOW_ENGINES);
  return (
    <PanelSection title="Solve" hint="Runs on this machine. A stopped run records nothing." testId="flow-solve-section">
      {provable && (
        <label className="loads-check">
          <input
            type="checkbox"
            checked={gridStudy}
            disabled={running}
            onChange={(e) => setGridStudy(e.target.checked)}
            data-testid="flow-grid-study"
          />
          Also prove the accuracy (three solves, slower)
        </label>
      )}
      <label className="field">
        <span className="field__label">Device</span>
        <OptionSelect
          value={device}
          options={DEVICES}
          label="Device"
          optionLabel={(d) => DEVICE_TEXT[d]}
          testId="flow-device"
          onChange={setDevice}
        />
      </label>
      <div className="flow__buttons">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          data-testid="flow-solve"
          disabled={disabledReason !== null || missing.length > 0}
          aria-describedby={disabledReason === null ? undefined : 'flow-solve-reason'}
          onClick={() => start({ gridStudy, device })}
        >
          {running ? 'Solving…' : gridStudy ? 'Solve with grid study' : 'Solve'}
        </button>
        <button type="button" className="btn btn--sm" data-testid="flow-stop" disabled={!running} onClick={stop}>
          Stop
        </button>
      </div>
      <MissingTools tools={missing} />
      {disabledReason !== null && !running && (
        <p className="analysis__hint" id="flow-solve-reason" data-testid="flow-solve-reason">
          {disabledReason}
        </p>
      )}
      {state.status === 'running' && (
        <div data-testid="flow-progress">
          {job === null ? <progress className="flow__progress" aria-label="Flow solve in progress" /> : <FlowSolveProgress job={job} />}
          <p className="analysis__hint">
            {state.gridStudy ? 'Solving three grids' : 'Solving'}, {elapsedS} s elapsed. You can keep working; the result appears here.
          </p>
        </div>
      )}
      {stopNote !== '' && <StatusLine text={stopNote} testId="flow-stop-note" />}
      {(state.status === 'done' || state.status === 'cancelled') && <StatusLine text={state.summary} testId="flow-solve-summary" />}
      {state.status === 'failed' && (
        <>
          {state.code === 'CFD_MEMORY_EXCEEDED' && (
            <p className="analysis__hint">This grid is too fine for this machine. Create the study again with less detail.</p>
          )}
          <StatusLine text={state.summary} testId="flow-solve-summary" />
          {state.remediation !== '' && <p className="analysis__hint">{`${state.code ?? ''} ${state.remediation}`.trim()}</p>}
        </>
      )}
    </PanelSection>
  );
}
