// Progress of the running solve of a case, from the backend's `/live` `progress` events (the same channel as the status bar chip): drag samples so far
// against the step limit, the latest Cd, the Cd trace and the time left (an upper bound: a solve usually stops before its step limit). Presentation
// only; Stop (cfd_stop) is the Solve section's button.

import React from 'react';
import { useJobProgressStore, type ActiveJob } from '@ui/store/jobProgressStore';

const TRACE_WIDTH = 220;
const TRACE_HEIGHT = 44;

/** The solve job of `caseId` the backend reports, or null (none runs, or this backend streams nothing). */
export function useSolveJob(caseId: string): ActiveJob | null {
  return useJobProgressStore((s) => s.jobs.find((job) => job.command === 'cfd_solve' && job.subject === caseId) ?? null);
}

/** Polyline points of the trace in a TRACE_WIDTH x TRACE_HEIGHT box (min at the bottom); one flat line when every value is equal. */
function tracePoints(trace: readonly number[]): string {
  const [min, max] = [Math.min(...trace), Math.max(...trace)];
  const span = max - min;
  return trace
    .map((value, index) => {
      const x = trace.length < 2 ? 0 : (index / (trace.length - 1)) * TRACE_WIDTH;
      const y = span > 0 ? TRACE_HEIGHT - ((value - min) / span) * TRACE_HEIGHT : TRACE_HEIGHT / 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

const duration = (ms: number): string => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

/** The solver's own stage names in words; other jobs (surface export, …) keep their message. */
const phaseText = (message: string | undefined): string =>
  message?.includes('transient') === true
    ? 'The flow is settling'
    : message?.includes('averaging') === true
      ? 'Averaging the drag'
      : (message ?? '');

export function FlowSolveProgress({ job }: { job: ActiveJob }): React.ReactElement {
  const { step, total, fraction, etaMs, values, trace } = job;
  const cd = values?.['cd'];
  return (
    <div data-testid="flow-solve-samples">
      <progress
        className="flow__progress"
        aria-label="Flow solve samples"
        value={fraction ?? undefined}
        max={fraction === null ? undefined : 1}
      />
      <p className="analysis__hint" data-testid="flow-solve-count">
        {phaseText(job.message)}
        {step !== undefined && total !== undefined && total > 0 ? `: step ${step} of at most ${total}` : ''}
        {etaMs === null ? '' : `, at most ${duration(etaMs)} left`}
      </p>
      {cd !== undefined && (
        <p className="analysis__hint" data-testid="flow-solve-cd">
          Drag now: Cd {cd.toPrecision(4)}
        </p>
      )}
      {trace.length >= 2 && (
        <svg
          className="flow__trace"
          width={TRACE_WIDTH}
          height={TRACE_HEIGHT}
          viewBox={`0 0 ${TRACE_WIDTH} ${TRACE_HEIGHT}`}
          role="img"
          aria-label={`Cd trace over ${trace.length} samples`}
          data-testid="flow-solve-trace"
        >
          <polyline points={tracePoints(trace)} fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </div>
  );
}
