// Bottom bar: live / connecting / offline, last summary, entity + selection counts, units.

import { selectedMemberCount } from '@core/model/instanceArray';
import React from 'react';
import { useStore } from '@ui/store';
import { useKernelStatusStore } from '@ui/store/kernelStatus';
import { useFailureStore } from '@ui/report/failureStore';
import { useJobProgressStore, type ActiveJob } from '@ui/store/jobProgressStore';
import { cancelCommand } from '@ui/store/commandCancel';
import { WorkingNotice } from '@ui/components/WorkingNotice';
import { useResultFeedbackStore } from '@ui/store/resultFeedbackStore';

function StatusItem({
  label,
  value,
  'aria-label': ariaLabel,
}: {
  label: string;
  value: string;
  'aria-label'?: string;
}): React.ReactElement {
  return (
    <span className="status-item" aria-label={ariaLabel ?? `${label}: ${value}`}>
      <span className="status-item__label">{label}</span>
      <span className="status-item__value">{value}</span>
    </span>
  );
}

function LiveIndicator(): React.ReactElement {
  const liveStatus = useStore((s) => s.liveStatus);

  const label = liveStatus === 'connected' ? 'Live' : liveStatus === 'connecting' ? 'Connecting…' : 'Offline (local)';

  return (
    <span className={`live-indicator live-indicator--${liveStatus}`} aria-label={`Live sync: ${label}`} title={`Live sync: ${label}`}>
      <span className="live-indicator__dot" aria-hidden="true" />
      {label}
    </span>
  );
}

/** Hidden once the kernel is ready and exact; solid/boolean commands do nothing until then; "Mesh kernel (degraded)" while the exact kernel is unavailable. */
function KernelIndicator(): React.ReactElement | null {
  const status = useKernelStatusStore((s) => s.status);
  const degradedReason = useKernelStatusStore((s) => s.degradedReason);
  if (status === 'ready' && degradedReason !== null)
    return (
      <span
        className="status-summary status-kernel status-kernel--degraded"
        role="status"
        title={`Answered by the mesh kernel: ${degradedReason}. Fillets, shells and exact volumes are unavailable or approximate.`}
      >
        Mesh kernel (degraded)
      </span>
    );
  if (status === 'ready') return null;
  const label =
    status === 'loading'
      ? 'Loading geometry kernel…'
      : 'Geometry kernel failed to load — 3D solid operations are unavailable. Reload to retry.';
  return (
    <span className={`status-summary status-kernel status-kernel--${status}`} role={status === 'failed' ? 'alert' : 'status'} title={label}>
      {label}
    </span>
  );
}

/** The time left in words: "12 s", "2 min"; empty while the job has not said. */
function etaText(etaMs: number | null): string {
  if (etaMs === null) return '';
  const seconds = Math.max(1, Math.round(etaMs / 1000));
  return seconds < 90 ? ` · ${seconds} s left` : ` · ${Math.round(seconds / 60)} min left`;
}

function JobChip({ job }: { job: ActiveJob }): React.ReactElement {
  const percent = job.fraction === null ? null : Math.round(job.fraction * 100);
  const text = `${job.op}: ${job.message}${percent === null ? '' : ` ${percent}%`}${etaText(job.etaMs)}`;
  return (
    <span className="status-job" role="status" aria-label={`Native job: ${text}`} title={text}>
      <span className="status-job__text">{text}</span>
      {percent !== null && <progress className="status-job__bar" value={job.fraction ?? 0} max={1} aria-label={`${job.op} progress`} />}
      {job.cancellable && job.commandId !== undefined && (
        <button
          type="button"
          className="status-job__cancel"
          onClick={() => cancelCommand(job.commandId as string)}
          title={`Cancel ${job.command}`}
        >
          Cancel
        </button>
      )}
    </span>
  );
}

/** One chip per native job the backend reports over /live (a command waiting for a mesh job): stage, share done, time left, Cancel for this client's own commands. */
function JobProgress(): React.ReactElement | null {
  const jobs = useJobProgressStore((s) => s.jobs);
  if (jobs.length === 0) return null;
  return (
    <>
      {jobs.map((job) => (
        <JobChip key={job.key} job={job} />
      ))}
    </>
  );
}

/** Offered only while the status text is the summary of an internal failure (not for invalid params, guards or "not supported"). */
function ReportOffer(): React.ReactElement | null {
  const failure = useFailureStore((s) => s.failure);
  const openDialog = useFailureStore((s) => s.openDialog);
  const lastSummary = useStore((s) => s.lastSummary);
  if (failure === null || failure.summary !== lastSummary) return null;
  return (
    <button type="button" className="status-report-link" onClick={openDialog} title="Review and report this internal error">
      Report this…
    </button>
  );
}

/** The last command's summary: a done one fades out; a refused / failed one keeps its warning / error tone until the next result. */
function LastSummary({ summary }: { summary: string }): React.ReactElement {
  const status = useResultFeedbackStore((s) => s.status);
  const outcome = status !== null && status.summary === summary ? status.outcome : 'ok';
  const prefix = outcome === 'failed' ? 'Failed: ' : outcome === 'refused' ? 'Not applied: ' : '';
  return (
    <span
      className={`status-summary status-summary--${outcome}`}
      aria-live="polite"
      aria-label={`Last command: ${prefix}${summary}`}
      title={summary}
    >
      {summary}
    </span>
  );
}

export function StatusBar(): React.ReactElement {
  const units = useStore((s) => s.document.units);
  const displayPrecision = useStore((s) => s.document.displayPrecision);
  const entityCount = useStore((s) => s.document.order.length);
  // Building commands also put element ids in the selection; count only real entities.
  const selection = useStore((s) => s.document.selection);
  const entities = useStore((s) => s.document.entities);
  const selectionCount = selection.filter((id) => id in entities).length;
  const memberCount = selectedMemberCount(selection, entities);
  const lastSummary = useStore((s) => s.lastSummary);

  const unitLabel = `${units} (${displayPrecision}dp)`;
  const entityLabel = `${entityCount}`;
  const entityText = selectionCount === 1 ? '1 entity' : `${selectionCount} entities`;
  const memberText = memberCount === 1 ? '1 member' : `${memberCount} members`;
  const selectionLabel =
    selectionCount === 0 && memberCount === 0
      ? 'None'
      : memberCount === 0
        ? entityText
        : selectionCount === 0
          ? memberText
          : `${entityText}, ${memberText}`;

  return (
    <footer className="status-bar-bottom" aria-label="Document status">
      <div className="status-bar-bottom__items">
        <LiveIndicator />
        <KernelIndicator />
        <JobProgress />
        {lastSummary !== null && <LastSummary key={lastSummary} summary={lastSummary} />}
        <ReportOffer />
      </div>
      <WorkingNotice />
      <div className="status-bar-bottom__right">
        <StatusItem label="Entities" value={entityLabel} aria-label={`Entities: ${entityLabel}`} />
        <span className="status-divider" aria-hidden="true" />
        <StatusItem label="Selection" value={selectionLabel} aria-label={`Selection: ${selectionLabel}`} />
        <span className="status-divider" aria-hidden="true" />
        <StatusItem label="Units" value={unitLabel} aria-label={`Units: ${unitLabel}`} />
      </div>
    </footer>
  );
}
