// Native jobs of running commands, as the backend reports them over /live (`progress` events, `@protocol/liveSync`): UI-only, never in the document.
// An entry lives from its first `running` report until `ended`, or until the command's own `command` event arrives.

import { create } from 'zustand';
import type { LiveProgressEvent } from '@protocol/liveSync';
import { isCancellable } from './commandCancel';

export interface ActiveJob {
  /** The request (`jobId` of the event). */
  readonly key: string;
  readonly command: string;
  readonly commandId: string | undefined;
  readonly op: string;
  readonly stage: string;
  readonly message: string;
  /** Share done (0 to 1), null before the job reported one. */
  readonly fraction: number | null;
  readonly etaMs: number | null;
  readonly elapsedMs: number;
  /** This client sent the command: Cancel aborts its request. */
  readonly cancellable: boolean;
  /** What the job works on (a flow case id), when it says. */
  readonly subject: string | undefined;
  /** Sample count so far and the most the job may take (a flow solve: drag samples against its step limit). */
  readonly step: number | undefined;
  readonly total: number | undefined;
  /** Readouts of the latest sample (`cd`, `dragN`, `change`). */
  readonly values: Readonly<Record<string, number>> | undefined;
  /** The `cd` of the samples so far, oldest first, at most `MAX_TRACE` (the oldest are dropped): the convergence trace. */
  readonly trace: readonly number[];
}

/** Named cap of the trace kept per job. */
export const MAX_TRACE = 240;

interface JobProgressState {
  jobs: readonly ActiveJob[];
  apply(event: LiveProgressEvent): void;
  /** The command with this id settled (its `command` event arrived). */
  finish(commandId: string): void;
  clear(): void;
}

export const useJobProgressStore = create<JobProgressState>()((set, get) => ({
  jobs: [],
  apply(event): void {
    const key = event.jobId;
    if (event.state === 'ended') return set((state) => ({ jobs: state.jobs.filter((job) => job.key !== key) }));
    const previous = get().jobs.find((other) => other.key === key);
    const cd = event.values?.['cd'];
    const fresh = !event.heartbeat && cd !== undefined && event.step !== previous?.step;
    const job: ActiveJob = {
      key,
      command: event.command,
      commandId: event.commandId,
      op: event.op,
      stage: event.stage,
      message: event.message,
      fraction: event.fraction,
      etaMs: event.etaMs,
      elapsedMs: event.elapsedMs,
      cancellable: isCancellable(event.commandId),
      subject: event.subject,
      step: event.step,
      total: event.total,
      values: event.values,
      trace: fresh ? [...(previous?.trace ?? []), cd].slice(-MAX_TRACE) : (previous?.trace ?? []),
    };
    set((state) => ({ jobs: [...state.jobs.filter((other) => other.key !== key), job] }));
  },
  finish(commandId): void {
    set((state) =>
      state.jobs.some((job) => job.commandId === commandId) ? { jobs: state.jobs.filter((job) => job.commandId !== commandId) } : state,
    );
  },
  clear(): void {
    set({ jobs: [] });
  },
}));
