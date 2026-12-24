/**
 * 12 CFD M3b+ per-sample solve progress: `POST /exchange cfd_solve` publishes each drag sample of the (fake) solver as a `/live` `progress` event
 * (subject = the case, step / total, Cd and drag in `values`, an ETA that is an upper bound), `ended` when the tool settles, and never a document
 * change; the unit of the publisher covers no-total, ETA floors and silence.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LiveProgressReport } from '@protocol/liveSync';
import type { ComputeRunner } from '../src/native/computeJob';
import { createExchangeProgress } from '../src/live/exchangeProgress';
import { fakeRunner, sphereModel } from './cfdTestSupport';
import { parseSseFrame } from './sseTestHelpers';

const shared = vi.hoisted(() => ({ runner: null as ComputeRunner | null }));

vi.mock('../src/native/computeJob', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/native/computeJob')>();
  return {
    ...actual,
    createComputeRunner: (...args: Parameters<typeof actual.createComputeRunner>) => shared.runner ?? actual.createComputeRunner(...args),
  };
});

let cache = '';
let server: Server;
let base = '';
let live: typeof import('../src/live/liveDocument');
let stopAll: () => number;

beforeAll(async () => {
  cache = mkdtempSync(path.join(tmpdir(), 'llull-cfd-progress-'));
  vi.stubEnv('LLULL_FEA_CACHE', cache);
  const { app } = await import('../src/index');
  live = await import('../src/live/liveDocument');
  stopAll = (await import('../src/cfd/flowSolve'))._stopAllCfdSolves;
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterEach(() => {
  stopAll();
  shared.runner = null;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(cache, { recursive: true, force: true });
});

interface Frame {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

async function subscribe(): Promise<{ frames: Frame[]; close: () => void }> {
  const controller = new AbortController();
  const response = await fetch(`${base}/live`, { signal: controller.signal });
  const frames: Frame[] = [];
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += new TextDecoder().decode(value);
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) if (part.includes('event: ')) frames.push(parseSseFrame(part));
      }
    } catch {
      // closed by the test
    }
  })();
  return { frames, close: () => controller.abort() };
}

describe('POST /exchange cfd_solve streams its samples to /live', () => {
  it('publishes one running event per drag sample with the case, step, total and Cd, then ended; no document change', async () => {
    live.setLiveDoc(sphereModel().doc);
    const before = live.getLiveSnapshot().seq;
    shared.runner = fakeRunner({ samples: 4 });
    const subscriber = await subscribe();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const answer = await fetch(`${base}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'cfd_solve', params: { caseId: 're100' }, client: 'cli' }),
    });
    expect(((await answer.json()) as { isError: boolean }).isError).toBe(false);
    await vi.waitFor(() =>
      expect(subscriber.frames.filter((frame) => frame.event === 'progress' && frame.data['state'] === 'ended')).toHaveLength(1),
    );
    subscriber.close();
    const progress = subscriber.frames.filter((frame) => frame.event === 'progress');
    const running = progress.filter((frame) => frame.data['state'] === 'running');
    // samples inside one 200 ms window are folded into the latest one, which is flushed before `ended`
    expect(running.length).toBeGreaterThanOrEqual(1);
    expect(running.length).toBeLessThanOrEqual(4);
    expect(running[0]?.data['step']).toBe(40);
    expect(running[running.length - 1]?.data['step']).toBe(160);
    expect(
      running.every((frame) => frame.data['command'] === 'cfd_solve' && frame.data['subject'] === 're100' && frame.data['total'] === 200),
    ).toBe(true);
    const last = running[running.length - 1];
    expect((last?.data['values'] as { cd: number }).cd).toBeCloseTo(1.4);
    expect(last?.data['values']).toMatchObject({ dragN: 0.47, change: 0.012 });
    expect(last?.data['message']).toContain('averaging');
    expect(last?.data['fraction']).toBeCloseTo(0.8);
    expect(new Set(progress.map((frame) => frame.data['jobId'])).size).toBe(1);
    expect(progress[progress.length - 1]?.data['state']).toBe('ended');
    // the result is the command event of record_cfd_results; progress events carry no seq or state hash
    expect(progress.every((frame) => frame.data['seq'] === undefined && frame.data['stateHash'] === undefined)).toBe(true);
    expect(live.getLiveSnapshot().seq).toBe(before + 1);
  });
});

describe('createExchangeProgress', () => {
  const run = (events: Parameters<ReturnType<typeof createExchangeProgress>['onJobEvent']>[0][]): LiveProgressReport[] => {
    const seen: LiveProgressReport[] = [];
    let clock = 0;
    const progress = createExchangeProgress(
      'cfd_solve',
      (report) => seen.push(report),
      () => clock,
    );
    events.forEach((event) => {
      clock += 1000;
      progress.onJobEvent(event);
    });
    progress.settle();
    return seen;
  };
  const sample = (step: number, total: number): Parameters<ReturnType<typeof createExchangeProgress>['onJobEvent']>[0] => ({
    op: 'cfd_solve',
    subject: 'c',
    stage: 'solve',
    message: 'm',
    step,
    total,
    values: { cd: 1 },
  });

  it('gives an upper-bound ETA once the share is above the floor, none before it, none without a total, none at the end', () => {
    const seen = run([sample(1, 1000), sample(100, 1000), sample(5, 0), sample(1000, 1000)]);
    const running = seen.filter((report) => report.state === 'running');
    expect(running.map((report) => (report.state === 'running' ? report.etaMs : 'x'))).toEqual([null, 2000 * 9, null, null]);
    expect(running.map((report) => (report.state === 'running' ? report.fraction : 'x'))).toEqual([0.001, 0.1, null, 1]);
    expect(seen[seen.length - 1]).toMatchObject({ state: 'ended' });
  });

  it('says nothing when the tool reported nothing, and keeps one job id per tool call', () => {
    expect(run([])).toEqual([]);
    const [first, second] = [run([sample(1, 2)]), run([sample(1, 2)])];
    expect(first[0]?.jobId).not.toBe(second[0]?.jobId);
  });

  it('sends at most one event per 200 ms, keeps the latest sample of a window and flushes it before ended', () => {
    const seen: LiveProgressReport[] = [];
    let clock = 0;
    const progress = createExchangeProgress(
      'cfd_solve',
      (report) => seen.push(report),
      () => clock,
    );
    [0, 50, 100, 150, 250].forEach((at, k) => {
      clock = at;
      progress.onJobEvent(sample(k + 1, 10));
    });
    expect(seen.map((report) => (report.state === 'running' ? report.step : 'ended'))).toEqual([1, 5]);
    clock = 300;
    progress.onJobEvent(sample(6, 10));
    clock = 310;
    progress.onJobEvent(sample(7, 10));
    progress.settle();
    expect(seen.map((report) => (report.state === 'running' ? report.step : 'ended'))).toEqual([1, 5, 7, 'ended']);
  });
});
