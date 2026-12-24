// Progress of a running run_convergence_study of a case, from the backend's `/live` `progress` events (the same channel and store as the flow solve):
// "level i of n: meshing / solving / done", the level's element count and the quantity read so far. Presentation only; nothing here is document state.

import React from 'react';
import { useJobProgressStore, type ActiveJob } from '@ui/store/jobProgressStore';
import { formatSignificant } from '@ui/viewModel/analysis/quantityFormat';

/** The convergence study of `analysisId` the backend reports as running, or null (none runs, or this backend streams nothing). */
function useStudyJob(analysisId: string): ActiveJob | null {
  return useJobProgressStore((s) => s.jobs.find((job) => job.command === 'run_convergence_study' && job.subject === analysisId) ?? null);
}

export function StudyProgress({ analysisId }: { analysisId: string }): React.ReactElement | null {
  const job = useStudyJob(analysisId);
  if (job === null) return null;
  const { elements, value } = job.values ?? {};
  return (
    <div data-testid="study-progress">
      <progress
        className="flow__progress"
        aria-label="Convergence study levels"
        value={job.fraction ?? undefined}
        max={job.fraction === null ? undefined : 1}
      />
      <p className="analysis__hint" data-testid="study-progress-level">
        {job.message}
        {elements === undefined ? '' : ` · ${elements} elements`}
        {value === undefined ? '' : ` · quantity ${formatSignificant(value, 6)}`}
      </p>
    </div>
  );
}
