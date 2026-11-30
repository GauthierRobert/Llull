/**
 * VNV-M3b per-level progress of run_convergence_study: the runner reports "level i of n: meshing / solving / done" (coarsest level first) through the
 * host's `onJobEvent` / `onProgress`, the done report carrying the level's element count and the quantity; `createExchangeProgress` turns them into
 * `/live` `progress` events (subject = the analysis, step / total) and `ended`. A fake FE port: CalculiX and Netgen are not needed.
 */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import type { LiveProgressReport } from '@protocol/liveSync';
import type { FeArtifactStore } from '../src/fea/artifactStore';
import type { StudyRefusal } from '@cae/index';
import { caeHooks, type CaeHooks } from '../src/fea/caeHooks';
import { runConvergenceStudy } from '../src/fea/feaConvergence';
import { createExchangeProgress } from '../src/exchangeProgress';
import type { JobEvent } from '../src/native/jobEvent';

const LEVELS = [
  { index: 0, controls: { globalSize: 1 }, h: 1 },
  { index: 1, controls: { globalSize: 2 }, h: 2 },
  { index: 2, controls: { globalSize: 4 }, h: 4 },
];

const caseDoc = {
  analysis: { cases: { an: { meshSummary: { elements: { tet4: 120 }, meshHash: 'm' }, results: { resultsHash: 'r' } } } },
} as unknown as CadDocument;

const store = { get: (hash: string) => (hash === 'm' ? { kind: 'fe_mesh' } : { kind: 'fe_results' }) } as unknown as FeArtifactStore;

const ok: FeaToolResult = { summary: 'ok', affected: [], isError: false };

function hooks(): CaeHooks {
  return {
    ...caeHooks,
    planStudy: () =>
      ({ refinement: 'h', quantity: { kind: 'probe' }, ratio: 2, levels: LEVELS }) as unknown as ReturnType<CaeHooks['planStudy']>,
    isStudyRefusal: (value: object): value is StudyRefusal => false && 'code' in value,
    levelDocumentOf: () => caseDoc,
    levelReading: (_doc, _id, _plan, run) => 10 + run.index,
    studyParams: () => ({ quantity: {} }),
  };
}

function host(onJobEvent: (event: JobEvent) => void, lines: string[]): FeaHost {
  return { getDoc: () => caseDoc, applyCommand: () => ok, onJobEvent, onProgress: (line) => lines.push(line) };
}

const options = { quantity: { kind: 'probe' } };

describe('run_convergence_study progress', () => {
  it('reports every level mesh, solve and done in order, coarsest first, with the element count and the quantity', async () => {
    const events: JobEvent[] = [];
    const lines: string[] = [];
    const result = await runConvergenceStudy(
      'an',
      options,
      host((event) => events.push(event), lines),
      { store, hooks: hooks(), mesh: () => Promise.resolve(ok), solve: () => Promise.resolve(ok) },
    );
    expect(result.isError).toBe(false);
    expect(events.map((event) => event.message)).toEqual(
      [1, 2, 3].flatMap((i) => ['meshing', 'solving', 'done'].map((phase) => `level ${i} of 3: ${phase}`)),
    );
    expect(events.every((event) => event.op === 'run_convergence_study' && event.subject === 'an' && event.total === 3)).toBe(true);
    expect(events.map((event) => event.step)).toEqual([0, 0, 1, 1, 1, 2, 2, 2, 3]);
    const firstDone = events[2];
    expect(firstDone?.values).toMatchObject({ level: 1, levels: 3, size: 4, elements: 120, value: 12 });
    expect(lines[2]).toContain('level 1 of 3: done');
  });

  it('a level that fails stops the reports: no done for it', async () => {
    const events: JobEvent[] = [];
    const result = await runConvergenceStudy(
      'an',
      options,
      host((event) => events.push(event), []),
      { store, hooks: hooks(), mesh: () => Promise.resolve(ok), solve: () => Promise.resolve({ ...ok, isError: true }) },
    );
    expect(result.isError).toBe(true);
    expect(events.map((event) => event.stage)).toEqual(['meshing', 'solving']);
  });

  it('is published as throttled live progress events of the analysis and ends', async () => {
    const seen: LiveProgressReport[] = [];
    let clock = 0;
    const progress = createExchangeProgress(
      'run_convergence_study',
      (report) => seen.push(report),
      () => (clock += 10),
    );
    await runConvergenceStudy('an', options, host(progress.onJobEvent, []), {
      store,
      hooks: hooks(),
      mesh: () => Promise.resolve(ok),
      solve: () => Promise.resolve(ok),
    });
    progress.settle();
    const running = seen.filter((report) => report.state === 'running');
    expect(running.length).toBeLessThan(9);
    expect(running.length).toBeGreaterThan(0);
    expect(running[0]).toMatchObject({ subject: 'an', total: 3, command: 'run_convergence_study' });
    expect(running[running.length - 1]).toMatchObject({ message: 'level 3 of 3: done', step: 3, fraction: 1 });
    expect(seen[seen.length - 1]).toMatchObject({ state: 'ended' });
  });
});
