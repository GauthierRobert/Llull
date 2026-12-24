import { afterEach, describe, expect, it, vi } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity } from '@core/model/types';
import { TechnicalViewMirror, type TechnicalViewAnswer, type TechnicalViewRequest } from '@ui/viewport/2d/technicalViewProtocol';
import { createTechnicalViewClient, projectOnThread, type TechnicalViewWorkerLike } from '@ui/viewport/2d/technicalViewClient';

function boxes(count: number): Entity[] {
  let doc = createEmptyDocument();
  for (let i = 0; i < count; i++) doc = execute(doc, 'add_box', { size: [1, 1, 1], position: [i * 2, 0, 0] }).document;
  return doc.order.map((id) => doc.entities[id] as Entity);
}

/** A worker that runs the real mirror when the test says so (structured clone stands in for the message boundary). */
function fakeWorker(): TechnicalViewWorkerLike & { requests: TechnicalViewRequest[]; reply(index: number): void; fail(): void } {
  const mirror = new TechnicalViewMirror();
  const requests: TechnicalViewRequest[] = [];
  const answers: TechnicalViewAnswer[] = [];
  const worker = {
    onmessage: null as TechnicalViewWorkerLike['onmessage'],
    onerror: null as TechnicalViewWorkerLike['onerror'],
    requests,
    postMessage(request: TechnicalViewRequest) {
      const copy = structuredClone(request);
      requests.push(copy);
      answers.push(mirror.answer(copy));
    },
    terminate: vi.fn(),
    reply(index: number) {
      worker.onmessage?.({ data: answers[index] as TechnicalViewAnswer });
    },
    fail() {
      worker.onerror?.(new Error('crashed'));
    },
  };
  return worker;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('technical view worker client', () => {
  it('answers a drawing prepared ahead without asking the worker again, whether it is done or still on its way', async () => {
    const worker = fakeWorker();
    const client = createTechnicalViewClient(() => worker);
    const [a, b] = boxes(2) as [Entity, Entity];
    const components = {};
    const job = { components, solids: [a, b], cutDepth: undefined };
    const prepared = vi.fn();
    const shown = vi.fn();
    client.request(job, prepared);
    expect(client.ready(job)).toBeNull();
    client.request({ ...job, solids: [a, b] }, shown); // the view opens while the worker is still at it
    expect(worker.requests).toHaveLength(1);
    worker.reply(0);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(prepared).not.toHaveBeenCalled();
    const ready = client.ready({ ...job, solids: [a, b] });
    expect(ready).toEqual(projectOnThread(job));

    const again = vi.fn();
    client.request(job, again);
    await Promise.resolve();
    expect(again).toHaveBeenCalledWith(ready);
    const cancelled = vi.fn();
    client.request(job, cancelled)();
    await Promise.resolve();
    expect(cancelled).not.toHaveBeenCalled();
    expect(worker.requests).toHaveLength(1);
    // any other content is another drawing
    expect(client.ready({ ...job, solids: [b, a] })).toBeNull();
    expect(client.ready({ ...job, cutDepth: 1 })).toBeNull();
    expect(client.ready({ ...job, components: {} })).toBeNull();
  });

  it('sends only the solids that changed and draws what the thread would draw', () => {
    const worker = fakeWorker();
    const client = createTechnicalViewClient(() => worker);
    const [a, b, c] = boxes(3) as [Entity, Entity, Entity];
    const results: number[] = [];
    const components = {};
    const job = { components, solids: [a, b], cutDepth: Infinity };
    client.request(job, (drawings) => {
      expect(drawings).toEqual(projectOnThread(job));
      results.push(drawings.length);
    });
    worker.reply(0);
    const moved = { ...b, position: [9, 9, 0] } as Entity;
    const next = { components, solids: [moved, c], cutDepth: Infinity };
    client.request(next, (drawings) => {
      expect(drawings).toEqual(projectOnThread(next));
      results.push(drawings.length);
    });
    worker.reply(1);
    expect(results).toEqual([2, 2]);
    expect(worker.requests[0]?.upserts.map((e) => e.id)).toEqual([a.id, b.id]);
    expect(worker.requests[0]?.components).toEqual({});
    expect(worker.requests[1]?.upserts.map((e) => e.id)).toEqual([b.id, c.id]);
    expect(worker.requests[1]?.removed).toEqual([a.id]);
    expect(worker.requests[1]?.components).toBeUndefined();
    expect(worker.requests[1]?.cutDepth).toBeNull();
  });

  it('drops the answer of a request a newer one replaced, and of a cancelled one', () => {
    const worker = fakeWorker();
    const client = createTechnicalViewClient(() => worker);
    const solids = boxes(2);
    const done = vi.fn();
    client.request({ components: {}, solids, cutDepth: 0.5 }, done);
    const cancel = client.request({ components: {}, solids: solids.slice(0, 1), cutDepth: 0.5 }, done);
    worker.reply(0);
    expect(done).not.toHaveBeenCalled();
    cancel();
    worker.reply(1);
    expect(done).not.toHaveBeenCalled();
    expect(worker.requests[0]?.cutDepth).toBe(0.5);
  });

  it('projects on the thread without a worker, and after the worker failed', () => {
    vi.useFakeTimers();
    const solids = boxes(2);
    const job = { components: {}, solids, cutDepth: Infinity };
    const without = vi.fn();
    createTechnicalViewClient(() => null).request(job, without);
    vi.runAllTimers();
    expect(without).toHaveBeenCalledWith(projectOnThread(job));

    const worker = fakeWorker();
    const client = createTechnicalViewClient(() => worker);
    const recovered = vi.fn();
    client.request(job, recovered);
    worker.fail();
    vi.runAllTimers();
    expect(worker.terminate).toHaveBeenCalled();
    expect(recovered).toHaveBeenCalledWith(projectOnThread(job));
  });

  it('the mirror reports a projection error instead of throwing', () => {
    const answer = new TechnicalViewMirror().answer({
      key: 4,
      upserts: [{ id: 'bad', kind: 'box' } as unknown as Entity],
      removed: [],
      order: ['bad'],
      cutDepth: null,
    });
    expect(answer.key).toBe(4);
  });
});
