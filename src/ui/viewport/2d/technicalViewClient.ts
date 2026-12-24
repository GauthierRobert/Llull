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
}

export const projectOnThread = ({ components, solids, cutDepth }: TechnicalViewJob): EntityDrawing[] =>
  technicalView({ components }, solids, { frame: TOP_VIEW, cutDepth });

export function createTechnicalViewClient(makeWorker: () => TechnicalViewWorkerLike | null): TechnicalViewClient {
  let worker: TechnicalViewWorkerLike | null | undefined;
  /** What the worker holds: the entity object last sent per id, and the components last sent. */
  let sent = new Map<EntityId, Entity>();
  let sentComponents: CadDocument['components'] | undefined;
  let current: { readonly key: number; readonly job: TechnicalViewJob; readonly done: (drawings: EntityDrawing[]) => void } | null = null;
  let nextKey = 1;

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
      const { done } = current;
      current = null;
      done(data.drawings);
    };
    worker.onerror = fallBack;
    return worker;
  };

  return {
    request(job, done) {
      const target = workerOrNull();
      const key = nextKey++;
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
      return () => {
        if (current?.key === key) current = null;
      };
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
