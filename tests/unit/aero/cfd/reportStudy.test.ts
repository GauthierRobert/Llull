/** 12 CFD M3c: cfd_report states whether the grid study still describes the case and the flow surface (the Flow panel only displays it). */
import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { CadDocument } from '@core/model/types';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { ok } from './fixtures';
import { recordedSphere } from './resultFixtures';
import { portOf, recordedGridStudy, studyLevel, type StudyLevel } from './studyFixtures';

type StudyReport = { study?: { stale: boolean; staleReasons: string[] } };
const studyOf = (document: CadDocument, ctx: ExecutionContext): StudyReport['study'] =>
  (ok(document, 'cfd_report', { caseId: 'c1' }, ctx).data as StudyReport).study;

describe.each([
  ['without a kernel', null],
  ['with the Manifold kernel', 'manifold'],
] as const)('cfd_report study %s', (_name, which) => {
  let kernel: GeometryKernel | null = null;
  let doc: CadDocument;
  let ctx: ExecutionContext;
  beforeAll(async () => {
    kernel = which === null ? null : await createManifoldKernel();
    ({ doc, ctx } = recordedGridStudy(kernel));
  });

  it('reports a study as not stale right after it was recorded', () => {
    expect(studyOf(doc, ctx)).toEqual({ stale: false, staleReasons: [] });
  });

  it('lets a converging study on the recorded grid vouch for it, and a poor one veto it (audit C-18)', () => {
    const levelsOf = (h: readonly number[], cd: (h: number) => number): StudyLevel[] => h.map((cell) => studyLevel(cell, cd(cell)));
    const report = (levels: readonly StudyLevel[]): unknown => {
      const port = { ...ctx, kernel: null, cfdResults: portOf(levels) };
      const base = recordedSphere();
      const solved = ok(base.doc, 'record_cfd_results', { caseId: 'c1', resultsHash: levels[0]?.hash }, port).document;
      const studied = ok(solved, 'record_cfd_grid_study', { caseId: 'c1', resultsHashes: levels.map((level) => level.hash) }, port);
      return ok(studied.document, 'cfd_report', { caseId: 'c1' }, port).data;
    };
    // drag 0.5 + 4 h² N on 20 / 10 / 5 cells: exact GCI = 1.25 (f2 - f1) / f1 / (2² - 1) = 1.25 · 0.03 / 0.51 / 3 = 2.45 %
    const good = report(levelsOf([0.05, 0.1, 0.2], (h) => 0.5 + 4 * h * h)) as { gridCheck: { gci: number } };
    expect(good).toMatchObject({ trusted: true, reviewRequired: false, gridCheck: { resolved: true, basis: 'grid_study' } });
    expect(good.gridCheck.gci).toBeCloseTo((1.25 * 0.03) / 0.51 / 3, 6);
    // 0.5 + 4 h on 32 / 16 / 8 cells: first order, GCI = 1.25 · 0.125 / 0.625 = 25 %, not resolved although 32 cells pass the bare count
    expect(report(levelsOf([1 / 32, 1 / 16, 1 / 8], (h) => 0.5 + 4 * h))).toMatchObject({
      trusted: false,
      gridCheck: { resolved: false, basis: 'grid_study' },
      warnings: [{ code: 'CFD_GRID_NOT_CONVERGED' }],
    });
  });

  it('reports no study member when the case has none', () => {
    const slice = doc.cfd;
    if (slice === undefined) throw new Error('fixture has no cfd slice');
    const { studies: _studies, ...withoutStudies } = slice;
    expect(studyOf({ ...doc, cfd: withoutStudies }, ctx)).toBeUndefined();
  });

  it('reports the study stale with the reason when the case changed', () => {
    const changed = ok(doc, 'update_cfd_case', { caseId: 'c1', freestream: { speedMS: 3, alphaDeg: 0 } }).document;
    const study = studyOf(changed, ctx);
    expect(study?.stale).toBe(true);
    expect(study?.staleReasons.join(' ')).toContain('case changed');
  });

  it('reports the study stale when only the geometry moved (the case hash alone would not show it)', () => {
    const ballId = Object.keys(doc.entities)[0] as string;
    const moved = ok(doc, 'move_entities', { ids: [ballId], delta: [0.5, 0, 0] }, ctx).document;
    const study = studyOf(moved, ctx);
    expect(study?.stale).toBe(true);
    expect(study?.staleReasons.join(' ')).toContain('flow surface');
  });

  it('is read-only: the document is returned as is and not changed, also for a refusal', () => {
    const before = structuredClone(doc);
    const report = execute(doc, 'cfd_report', { caseId: 'c1' }, ctx);
    expect(report.rejected).toBeUndefined();
    expect(report.document).toBe(doc);
    expect(doc).toEqual(before);
    const refused = execute(doc, 'cfd_report', { caseId: 'zz' }, ctx);
    expect(refused.error?.code).toBe('CFD_CASE_NOT_FOUND');
    expect(refused.document).toBe(doc);
  });
});
