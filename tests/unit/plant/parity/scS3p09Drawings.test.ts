/**
 * Gap 12 S3P-M7, SC-S3P-09: two drawing volumes over the SC-RTE-01 scene, a piping-plan view style with line and tag labels; nothing changed -> nothing out of date and
 * byte-identical SVG; P-101 moved 100 mm -> only AREA-A out of date with one revision cloud; an unknown label field is refused (VC-S3P-31..33). Plan corrections: P-101 is a
 * legacy block, so it is moved with move_building_element; the key plan names its drawing; the pipe rule adds elevations; the no-op update is asserted by its summary (a plan step drops the data of a no-op). The run has two horizontal levels (CL EL +2500
 * and +4000; the spec text "+3000" did not match the plan route).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { actualOf, expectRow, loadScenarioPlan, runScenarioPlan, type PlanReport, type ScenarioPlan } from './planHarness';

let plan: ScenarioPlan;
let report: PlanReport;
const STEP = { labelBad: 11, create: 13, refresh: 14, update: 15, move: 16, refreshAfter: 17, updateAfter: 18, keyPlan: 19 };

beforeAll(() => {
  plan = loadScenarioPlan('sc-s3p-09-volume-drawings.json');
  report = runScenarioPlan(plan);
});

/** The document after the first `count` plan steps (for the byte-identity comparisons). */
function docAfter(count: number): CadDocument {
  const run = execute(createEmptyDocument(), 'build_project', { actions: plan.actions.slice(0, count), onError: 'continue' });
  return run.document;
}

describe('SC-S3P-09 volume drawings', () => {
  it('every step succeeds except the unknown label field and the no-op update (nothing to regenerate)', () => {
    const failed = report.steps
      .map((step, index) => ({ index, step }))
      .filter(({ step }) => !step.ok)
      .map(({ index }) => index);
    expect(failed).toEqual([STEP.labelBad, STEP.update]);
  });

  it('asserts every value row of the plan (VC-S3P-31 / 32)', () => {
    for (const row of plan.expected.filter((candidate) => candidate.relation === undefined)) expectRow(report, row);
    expect(actualOf(report, { step: STEP.create, path: 'data.drawings[*].name' })).toEqual(['AREA-A plan', 'AREA-B plan']);
    expect(actualOf(report, { step: STEP.create, path: 'data.drawings' })).toHaveLength(2);
  });

  it('only AREA-A changes: its revision is 1 with one cloud and its svg changed, AREA-B is untouched and byte-identical (VC-S3P-31 / 32)', () => {
    const before = docAfter(STEP.create + 1);
    const after = docAfter(STEP.updateAfter + 1);
    const [a0, b0] = Object.values(before.systems?.drawings?.drawings ?? {});
    const [a1, b1] = Object.values(after.systems?.drawings?.drawings ?? {});
    expect(a1).toMatchObject({ name: 'AREA-A plan', revision: 1 });
    expect(a1?.clouds).toHaveLength(1);
    expect(a1?.svgHash).not.toBe(a0?.svgHash);
    expect(b1).toEqual(b0);
    expect(actualOf(report, { step: STEP.create, path: 'data.drawings[*].svgSha256' })).toEqual([a0?.svgHash, b0?.svgHash]);
    expect(actualOf(report, { step: STEP.updateAfter, path: 'data.regenerated[0].svgSha256' })).toBe(a1?.svgHash);
  });

  it('regenerating without a change gives the same svg bytes (VC-S3P-31)', () => {
    const doc = docAfter(STEP.create + 1);
    const hashes = ['AREA-A plan', 'AREA-B plan'].map((name) => {
      const out = execute(doc, 'export_volume_drawing', { drawingId: name }).data as {
        matchesRecord: boolean;
        files: Array<{ sha256: string }>;
      };
      expect(out.matchesRecord).toBe(true);
      return out.files[0]?.sha256;
    });
    const again = ['AREA-A plan', 'AREA-B plan'].map(
      (name) =>
        (execute(docAfter(STEP.update + 1), 'export_volume_drawing', { drawingId: name }).data as { files: Array<{ sha256: string }> })
          .files[0]?.sha256,
    );
    expect(again).toEqual(hashes);
  });

  it('labels the line, its centreline levels and the equipment tags (VC-S3P-33)', () => {
    const labels = actualOf(report, { step: STEP.create, path: 'data.drawings[*].labels' }) as string[][];
    expect([...new Set(labels.flat())].sort()).toEqual(['100-P-1001-CS150', 'CL EL +2500', 'CL EL +4000', 'P-101', 'V-101']);
    expect(labels[0]).toContain('P-101');
    expect(labels[1]).toContain('V-101');
  });

  it('the key plan shows both volumes and the nozzle schedule lists the pump nozzle', () => {
    expect(actualOf(report, { step: STEP.keyPlan, path: 'data.drawing.keyPlanVolumes' })).toBe(2);
    const doc = execute(docAfter(STEP.keyPlan), 'create_volume_drawings', {
      volume: 'AREA-B',
      viewStyle: 'piping_plan',
      views: ['elevation'],
      reports: ['nozzle_schedule', 'bom'],
    }).document;
    const svg =
      (execute(doc, 'export_volume_drawing', { drawingId: 'AREA-B elevation south' }).data as { files: Array<{ content: string }> })
        .files[0]?.content ?? '';
    expect(svg).toContain('V-101');
    expect(svg).toContain('CL150');
    expect(svg).toContain('100-P-1001-CS150 DN100');
  });

  it('the DN that decides single or double line is hashed even when no label names it', () => {
    const doc = docAfter(STEP.create + 1);
    const piping = doc.plant?.piping;
    const lineId = Object.keys(piping?.lines ?? {})[0] as string;
    const smaller = {
      ...doc,
      plant: { ...doc.plant, piping: { ...piping, lines: { ...piping?.lines, [lineId]: { ...piping?.lines[lineId], dn: 50 } } } },
    } as unknown as CadDocument;
    const out = (execute(smaller, 'refresh_drawings', {}).data as { outOfDate: Array<{ name: string }> }).outOfDate.map((row) => row.name);
    expect(out).toEqual(['AREA-A plan', 'AREA-B plan']);
  });
});
