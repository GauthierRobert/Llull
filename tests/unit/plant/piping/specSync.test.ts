/**
 * S3P-MDL-05 / S3P-REF-03: Synchronize Model with Catalog for routed lines. Approving a new spec revision pins the lines to the revision they were derived with
 * (no silent re-derivation), marks them out of date, and `update_lines_to_spec` (dry run first) moves them. CS150 DN100: pipe wall sch 40 = 6.02 mm (ASME B36.10M),
 * sch 80 = 8.56 mm.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { PipingModel } from '@aec/plant/types';
import { deriveRun } from '@aec/plant/piping/routeParts';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { AT, permissivePort } from '../../../helpers/signedPlantDoc';
import { cs150Line } from './rteFixtures';

const signing: ExecutionContext = { ...defaultContext(), humanSignature: permissivePort };
const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;
const approve = (doc: CadDocument): CadDocument => {
  const result = execute(doc, 'approve_pipe_spec', { specId: 'CS150', at: AT, confirmation: { nonce: `n${Math.random()}` } }, signing);
  expect(result.rejected, result.summary).toBeUndefined();
  return result.document;
};
/** The pipe wall of the derived run (the first pipe piece). */
function pipeWall(doc: CadDocument, runId: string): number {
  const run = piping(doc).runs[runId];
  const derived = run === undefined ? undefined : deriveRun(doc, run);
  if (derived === undefined || !derived.ok) throw new Error('run does not derive');
  const wall = derived.parts.find((part) => part.kind === 'pipe')?.dims['wall'];
  if (wall === undefined) throw new Error('no pipe wall');
  return wall;
}

function routedAndApproved(): { doc: CadDocument; lineId: string; runId: string } {
  const { doc, lineId } = cs150Line(100, '5001');
  const routed = ok(doc, 'route_pipe', {
    lineId,
    from: { point: [0, 0, 0], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 2000 },
    ],
  });
  return { doc: approve(routed.document), lineId, runId: routed.affected.find((id) => id.startsWith('run-')) ?? '' };
}

const heavier = (doc: CadDocument): CadDocument =>
  apply(doc, 'edit_pipe_spec', { specId: 'CS150', ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '80' } }] });

describe('spec revision sync of routed lines', () => {
  it('a single revision never pins a line and a draft revision does not drive a line next to an approved one', () => {
    const { doc, lineId, runId } = routedAndApproved();
    expect(piping(doc).lines[lineId]?.specRevision).toBeUndefined();
    const wall = pipeWall(doc, runId);
    const drafted = heavier(doc);
    expect(pipeWall(drafted, runId)).toBe(wall);
    const issues = data<{ issues: Array<{ code: string }> }>(drafted, 'check_piping', {}).issues;
    expect(issues.some((issue) => issue.code === 'RTE_SPEC_REVISION_STALE')).toBe(false);
  });

  it('approving r2 pins the line to r1, lists the stale line and run in the approval data, and re-derives nothing', () => {
    const { doc, lineId, runId } = routedAndApproved();
    const wall = pipeWall(doc, runId);
    const result = execute(heavier(doc), 'approve_pipe_spec', { specId: 'CS150', at: AT, confirmation: { nonce: 'r2' } }, signing);
    expect(result.rejected, result.summary).toBeUndefined();
    const next = result.document;
    expect(piping(next).lines[lineId]?.specRevision).toBe(1);
    expect(pipeWall(next, runId)).toBe(wall);
    expect(result.summary).toContain('routed line(s)');
    expect(result.data).toMatchObject({ staleLines: [{ lineId, pinnedRevision: 1, runIds: [runId] }], staleRuns: [runId] });
    const found = data<{ issues: Array<{ code: string; ids: string[]; severity: string }> }>(next, 'check_piping', {}).issues.filter(
      (issue) => issue.code === 'RTE_SPEC_REVISION_STALE',
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', ids: [lineId, runId] });
    const todo = data<{ rows: Array<{ code: string; state: string; fixCommand?: string }> }>(next, 'todo_list', {}).rows.find(
      (row) => row.code === 'RTE_SPEC_REVISION_STALE',
    );
    expect(todo).toMatchObject({ state: 'out_of_date', fixCommand: 'update_lines_to_spec' });
  });

  it('update_lines_to_spec dry run lists the parts that change and changes nothing; the update re-derives and clears the mark', () => {
    const { doc, lineId, runId } = routedAndApproved();
    const next = approve(heavier(doc));
    const before = JSON.stringify(next);
    const dry = ok(next, 'update_lines_to_spec', { lineIds: [lineId], dryRun: true });
    expect(JSON.stringify(next)).toBe(before);
    expect(dry.document).toBe(next);
    expect(dry.affected).toEqual([]);
    const preview = dry.data as {
      dryRun: boolean;
      lines: Array<{ fromRevision: number; toRevision: number }>;
      impact: Array<{ runId: string; parts: Array<{ kind: string; changes: string[] }> }>;
      changedParts: number;
    };
    expect(preview.dryRun).toBe(true);
    expect(preview.lines).toMatchObject([{ fromRevision: 1, toRevision: 2 }]);
    expect(preview.impact[0]?.runId).toBe(runId);
    expect(preview.impact[0]?.parts.some((part) => part.kind === 'pipe' && part.changes.includes('wall'))).toBe(true);
    expect(preview.changedParts).toBeGreaterThan(0);
    const updated = ok(next, 'update_lines_to_spec', { lineIds: [lineId] });
    expect(updated.rejected).toBeUndefined();
    expect(updated.affected).toContain(lineId);
    expect(updated.affected).toContain(runId);
    expect(piping(updated.document).lines[lineId]?.specRevision).toBeUndefined();
    expect(pipeWall(updated.document, runId)).toBeCloseTo(8.56, 2);
    const again = data<{ issues: Array<{ code: string }> }>(updated.document, 'check_piping', {}).issues;
    expect(again.some((issue) => issue.code === 'RTE_SPEC_REVISION_STALE')).toBe(false);
    const idle = execute(updated.document, 'update_lines_to_spec', { all: true });
    expect(idle.document).toBe(updated.document);
    expect(idle.summary).toContain('already on the target');
  });

  it('all: true takes every stale line; an explicit revision (a draft) is a choice, never a default', () => {
    const { doc, lineId, runId } = routedAndApproved();
    const wall = pipeWall(doc, runId);
    const drafted = heavier(doc);
    const explicit = ok(drafted, 'update_lines_to_spec', { lineIds: [lineId], revision: 2 });
    expect(piping(explicit.document).lines[lineId]?.specRevision).toBe(2);
    expect(pipeWall(explicit.document, runId)).toBeCloseTo(8.56, 2);
    expect(explicit.summary).toContain('draft, explicit');
    const forward = execute(explicit.document, 'update_lines_to_spec', { lineIds: [lineId] });
    expect(forward.document).toBe(explicit.document);
    const back = ok(explicit.document, 'update_lines_to_spec', { lineIds: [lineId], revision: 1 });
    expect(piping(back.document).lines[lineId]?.specRevision).toBeUndefined();
    expect(pipeWall(back.document, runId)).toBe(wall);
    const approvedNext = approve(drafted);
    const swept = ok(approvedNext, 'update_lines_to_spec', { all: true });
    expect(swept.affected).toContain(lineId);
    expect(pipeWall(swept.document, runId)).toBeCloseTo(8.56, 2);
  });

  it('survives a save and load with the pin, and the loader refuses a malformed pin', () => {
    const { doc, lineId } = routedAndApproved();
    const next = approve(heavier(doc));
    const loaded = deserializeDocument(serializeDocument(next));
    expect(piping(loaded).lines[lineId]?.specRevision).toBe(1);
    const raw = JSON.parse(JSON.stringify(piping(next))) as { lines: Record<string, Record<string, unknown>> };
    expect(pipingErrors(raw)).toEqual([]);
    (raw.lines[lineId] as Record<string, unknown>)['specRevision'] = 0;
    expect(pipingErrors(raw)[0]).toContain('specRevision');
  });

  it('refuses invalid targets with stable codes and leaves the document alone', () => {
    const { doc, lineId } = routedAndApproved();
    expectRefusal(doc, 'update_lines_to_spec', {}, 'RTE_UPDATE_LINES_INVALID');
    expectRefusal(doc, 'update_lines_to_spec', { lineIds: [lineId], all: true }, 'RTE_UPDATE_LINES_INVALID');
    expectRefusal(doc, 'update_lines_to_spec', { all: true, revision: 1 }, 'RTE_UPDATE_LINES_INVALID');
    expectRefusal(doc, 'update_lines_to_spec', { lineIds: ['line-nope'] }, 'RTE_UNKNOWN_LINE');
    expectRefusal(doc, 'update_lines_to_spec', { lineIds: [lineId], revision: 9 }, 'RTE_SPEC_UNKNOWN');
  });

  it('refuses atomically when a run cannot derive with the revision, and the dry run reports it as blocked', () => {
    const { doc, lineId } = routedAndApproved();
    const broken = apply(doc, 'edit_pipe_spec', { specId: 'CS150', ops: [{ op: 'removeComponent', id: 'E90-LR' }] });
    const refused = expectRefusal(broken, 'update_lines_to_spec', { lineIds: [lineId], revision: 2 }, 'RTE_SPEC_NO_COMPONENT');
    expect(refused.summary).toContain('run');
    const dry = ok(broken, 'update_lines_to_spec', { lineIds: [lineId], revision: 2, dryRun: true });
    expect(dry.data).toMatchObject({ blocked: { code: 'RTE_SPEC_NO_COMPONENT' }, impact: [] });
    expect(dry.summary).toContain('BLOCKED');
  });

  it('reads spec-table insulation again from the new revision and renumbers a line that followed the template (a note when the row is gone)', () => {
    const { doc, lineId } = cs150Line(100, '7001');
    const insulated = apply(doc, 'update_pipeline', { lineId, designTempC: 90, insulation: { code: 'H', thickness: 'fromSpec' } });
    const routed = apply(insulated, 'route_pipe', {
      lineId,
      from: { point: [0, 0, 0], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 3000 }],
    });
    const first = approve(routed);
    const row = { code: 'H', dnMax: 100, tempMaxC: 100, thicknessMm: 45, material: 'mineral wool' };
    const next = approve(apply(first, 'edit_pipe_spec', { specId: 'CS150', ops: [{ op: 'setInsulationRow', row }] }));
    const was = piping(next).lines[lineId];
    expect(was?.specRevision).toBe(1);
    expect(was?.insulation?.thicknessMm).toBe(30);
    const dry = ok(next, 'update_lines_to_spec', { lineIds: [lineId], dryRun: true });
    const entry = (
      dry.data as {
        lines: Array<{
          lineNumber: string;
          lineNumberAfter: string;
          insulationBefore: { thicknessMm: number };
          insulationAfter: { thicknessMm: number };
        }>;
      }
    ).lines[0];
    expect(entry).toMatchObject({
      lineNumber: was?.lineNumber,
      insulationBefore: { thicknessMm: 30 },
      insulationAfter: { thicknessMm: 45 },
    });
    expect(entry?.lineNumberAfter).toContain('45');
    expect(dry.summary).toContain(`renumbered ${was?.lineNumber} -> ${entry?.lineNumberAfter}`);
    expect(dry.summary).toContain('insulation 30 -> 45 mm');
    const updated = ok(next, 'update_lines_to_spec', { lineIds: [lineId] });
    expect(updated.summary).toContain('renumbered');
    const line = piping(updated.document).lines[lineId];
    expect(line?.insulation).toMatchObject({ thicknessMm: 45, source: 'spec' });
    expect(line?.lineNumber).toContain('45');
    const gone = approve(
      apply(next, 'edit_pipe_spec', {
        specId: 'CS150',
        ops: [
          { op: 'removeInsulationRow', code: 'H', dnMax: 100, tempMaxC: 100 },
          { op: 'removeInsulationRow', code: 'H', dnMax: 100, tempMaxC: 200 },
          { op: 'removeInsulationRow', code: 'H', dnMax: 150, tempMaxC: 200 },
        ],
      }),
    );
    const kept = ok(gone, 'update_lines_to_spec', { lineIds: [lineId] });
    expect((kept.data as { notes: string[] }).notes[0]).toContain('insulation not re-read');
    expect(piping(kept.document).lines[lineId]?.insulation?.thicknessMm).toBe(30);
  });
});
