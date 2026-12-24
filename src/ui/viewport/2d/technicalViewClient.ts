// Main-thread side of the 2D technical-view worker: sends each request as a change set against what the worker already holds, keeps only
// the newest request's answer, and falls back to projecting on this thread when there is no Worker or the worker failed.

import type { CadDocument, Entity, EntityId } from '@core/model/types';
import { type EntityDrawing, technicalView } from '@core/geometry/technicalView';
import { TOP_VIEW } from '@core/geometry/viewProjection';
import type { TechnicalViewAnswer, TechnicalViewRequest } from './technicalViewProtocol';

export interface TechnicalViewWorkerLike {
  onmessage: ((event: { readonly data: TechnicalViewAnswer }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  postMessage(request: TechnicalViewRequest): void;
  terminate(): void;
}

export interface TechnicalViewJob {
  readonly components: CadDocument['components'];
  readonly solids: ReadonlyArray<Entity>;
  readonly cutDepth: number | undefined;
}

export interface TechnicalViewClient {
  /** Projects `job` and calls `done` with its drawings, unless a newer request came first; returns a cancel. */
  request(job: TechnicalViewJob, done: (drawings: EntityDrawing[]) => void): () => void;
  /** The drawings of `job` when it is the last one projected, else null. */
  ready(job: TechnicalViewJob): EntityDrawing[] | null;
}

/** The same drawing: the same solids (entities are immutable) in the same order, components and cut. */
const sameJob = (a: TechnicalViewJob, b: TechnicalViewJob): boolean =>
  a.components === b.components &&
  a.cutDepth === b.cutDepth &&
  a.solids.length === b.solids.length &&
  a.solids.every((solid, i) => solid === b.solids[i]);

export const projectOnThread = ({ components, solids, cutDepth }: TechnicalViewJob): EntityDrawing[] =>
  technicalView({ components }, solids, { frame: TOP_VIEW, cutDepth });

export function createTechnicalViewClient(makeWorker: () => TechnicalViewWorkerLike | null): TechnicalViewClient {
  let worker: TechnicalViewWorkerLike | null | undefined;
  /** What the worker holds: the entity object last sent per id, and the components last sent. */
  let sent = new Map<EntityId, Entity>();
  let sentComponents: CadDocument['components'] | undefined;
  let current: { readonly key: number; readonly job: TechnicalViewJob; readonly done: (drawings: EntityDrawing[]) => void } | null = null;
  let nextKey = 1;
  /** The last job answered, kept so a view that opens on it draws at once. */
  let last: { readonly job: TechnicalViewJob; readonly drawings: EntityDrawing[] } | null = null;

  const fallBack = (): void => {
    worker?.terminate();
    worker = null;
    sent = new Map();
    sentComponents = undefined;
    const pending = current;
    current = null;
    if (pending !== null) setTimeout(() => pending.done(projectOnThread(pending.job)), 0);
  };
  const workerOrNull = (): TechnicalViewWorkerLike | null => {
    if (worker !== undefined) return worker;
    worker = makeWorker();
    if (worker === null) return null;
    worker.onmessage = ({ data }): void => {
      if (current === null || current.key !== data.key) return; // stale: a newer request is on its way
      if ('error' in data) {
        fallBack();
        return;
      }
      const { job, done } = current;
      current = null;
      last = { job, drawings: data.drawings };
      done(data.drawings);
    };
    worker.onerror = fallBack;
    return worker;
  };

  return {
    ready: (job) => (last !== null && sameJob(last.job, job) ? last.drawings : null),
    request(job, done) {
      if (last !== null && sameJob(last.job, job)) {
        const { drawings } = last;
        let wanted = true;
        current = null; // an older request still on its way is no longer the newest
        queueMicrotask(() => {
          if (wanted) done(drawings);
        });
        return () => {
          wanted = false;
        };
      }
      const target = workerOrNull();
      // already on its way (prepared while the other view was shown): wait for that answer in place of asking again
      const key = current !== null && target !== null && sameJob(current.job, job) ? current.key : nextKey++;
      const joined = current?.key === key;
      current = { key, job, done };
      if (target === null) {
        const handle = setTimeout(() => {
          if (current?.key === key) {
            current = null;
            done(projectOnThread(job));
          }
        }, 0);
        return () => clearTimeout(handle);
      }
      const cancel = (): void => {
        if (current?.key === key && current.done === done) current = null;
      };
      if (joined) return cancel;
      const upserts: Entity[] = [];
      const next = new Map<EntityId, Entity>();
      for (const solid of job.solids) {
        next.set(solid.id, solid);
        if (sent.get(solid.id) !== solid) upserts.push(solid);
      }
      const removed = [...sent.keys()].filter((id) => !next.has(id));
      const components = job.components === sentComponents ? undefined : job.components;
      sent = next;
      sentComponents = job.components;
      try {
        target.postMessage({
          key,
          upserts,
          removed,
          order: job.solids.map((solid) => solid.id),
          ...(components === undefined ? {} : { components }),
          cutDepth: job.cutDepth !== undefined && Number.isFinite(job.cutDepth) ? job.cutDepth : null,
        });
      } catch {
        fallBack(); // an entity the structured clone refuses
      }
      return cancel;
    },
  };
}

function browserWorker(): TechnicalViewWorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./technicalView.worker.ts', import.meta.url), { type: 'module' }) as unknown as TechnicalViewWorkerLike;
  } catch {
    return null;
  }
}

export const technicalViewClient: TechnicalViewClient = createTechnicalViewClient(browserWorker);
