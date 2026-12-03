/**
 * S3P-PIP-09: a spec break that keeps the line number. CS150 pipe sch 40 DN100 wall 6.02 mm, the same spec with sch 80 (CS150X) wall 8.56 mm (ASME B36.10M): the two
 * specs differ in the pipe wall only, so a run on CS150X is told apart from a run on the line spec CS150 by its wall and its catalogue keys.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { PipingModel } from '@aec/plant/types';
import { plantEntityProperties } from '@aec/plant/display/properties';
import { deriveRun } from '@aec/plant/piping/routeParts';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { AT, permissivePort } from '../../../helpers/signedPlantDoc';
import { cs150Line, headerScene, rteJson } from './rteFixtures';

const signing: ExecutionContext = { ...defaultContext(), humanSignature: permissivePort };
const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;

function twoRuns(): { doc: CadDocument; lineId: string; a: string; b: string } {
  const { doc, lineId } = cs150Line(100, '6001');
  const withX = apply(doc, 'import_pipe_spec', {
    spec: {
      ...rteJson('spec_cs150.json'),
      id: 'CS150X',
      components: rteJson<{ components: Array<Record<string, unknown>> }>('spec_cs150.json').components.map((c) =>
        c['id'] === 'P-BW' ? { ...c, schedule: '80' } : c,
      ),
    },
  });
  const first = ok(withX, 'route_pipe', {
    lineId,
    from: { point: [0, 0, 0], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 1500 },
    ],
  });
  const second = ok(first.document, 'route_pipe', {
    lineId,
    from: { point: [0, 6000, 0], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 1500 },
    ],
  });
  return {
    doc: second.document,
    lineId,
    a: first.affected.find((id) => id.startsWith('run-')) ?? '',
    b: second.affected.find((id) => id.startsWith('run-')) ?? '',
  };
}

function wall(doc: CadDocument, runId: string): number {
  const run = piping(doc).runs[runId];
  const derived = run === undefined ? undefined : deriveRun(doc, run);
  if (derived === undefined || !derived.ok) throw new Error('run does not derive');
  const found = derived.parts.find((part) => part.kind === 'pipe')?.dims['wall'];
  if (found === undefined) throw new Error('no wall');
  return found;
}

describe('set_run_spec', () => {
  it('derives one run with another spec, keeps the line number and the other runs, and reports the break', () => {
    const { doc, lineId, a, b } = twoRuns();
    const before = JSON.stringify(doc);
    const lineNumber = piping(doc).lines[lineId]?.lineNumber;
    const result = ok(doc, 'set_run_spec', { runId: b, spec: 'CS150X' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual([b]);
    expect(result.data).toMatchObject({
      runId: b,
      lineId,
      lineNumber,
      spec: 'CS150X',
      specBreak: true,
      specRevision: 1,
      rederivedRuns: [b],
    });
    expect(result.summary).toContain('spec break, line number kept');
    const next = result.document;
    expect(piping(next).lines[lineId]?.lineNumber).toBe(lineNumber);
    expect(piping(next).runs[b]?.spec).toBe('CS150X');
    expect(wall(next, a)).toBeCloseTo(6.02, 2);
    expect(wall(next, b)).toBeCloseTo(8.56, 2);
    const keys = (derived: { parts: readonly { catalogueKey: string }[] }): string[] =>
      derived.parts.map((part) => part.catalogueKey.split('/')[0] as string);
    const runB = deriveRun(next, piping(next).runs[b] as never);
    expect(runB.ok && new Set(keys(runB))).toEqual(new Set(['CS150X']));
    const check = data<{ issues: Array<{ code: string; severity: string; ids: string[]; detail: { specs: Record<string, string[]> } }> }>(
      next,
      'check_piping',
      {},
    );
    const spec = check.issues.find((issue) => issue.code === 'RTE_SPEC_BREAK');
    expect(spec).toMatchObject({ severity: 'info', ids: [lineId, a, b], detail: { specs: { CS150: [a], CS150X: [b] } } });
  });

  it('removes the break with spec null or the line spec, and is a no-op when nothing changes', () => {
    const { doc, lineId, b } = twoRuns();
    const broken = apply(doc, 'set_run_spec', { runId: b, spec: 'CS150X' });
    const cleared = ok(broken, 'set_run_spec', { runId: b, spec: null });
    expect(piping(cleared.document).runs[b]?.spec).toBeUndefined();
    expect(cleared.summary).toContain('break removed');
    expect(wall(cleared.document, b)).toBeCloseTo(6.02, 2);
    expect(apply(broken, 'set_run_spec', { runId: b, spec: 'CS150' }).plant?.piping?.runs[b]?.spec).toBeUndefined();
    const again = execute(broken, 'set_run_spec', { runId: b, spec: 'CS150X' });
    expect(again.document).toBe(broken);
    expect(again.summary).toContain('no-op');
    expect(execute(doc, 'set_run_spec', { runId: b, spec: null }).document).toBe(doc);
    expect(piping(cleared.document).lines[lineId]?.spec).toBe('CS150');
  });

  it('refuses an unknown run, spec or revision, and a spec that cannot build the run (atomic)', () => {
    const { doc, b } = twoRuns();
    expectRefusal(doc, 'set_run_spec', { runId: 'run-none', spec: 'CS150X' }, 'RTE_UNKNOWN_RUN');
    expectRefusal(doc, 'set_run_spec', { runId: b, spec: 'NOPE' }, 'RTE_SPEC_UNKNOWN');
    expectRefusal(doc, 'set_run_spec', { runId: b, spec: 'CS150X', revision: 7 }, 'RTE_SPEC_UNKNOWN');
    const broken = apply(doc, 'edit_pipe_spec', { specId: 'CS150X', ops: [{ op: 'removeComponent', id: 'E90-LR' }] });
    expectRefusal(broken, 'set_run_spec', { runId: b, spec: 'CS150X' }, 'RTE_SPEC_NO_COMPONENT');
  });

  it('a branch off a spec-break run inherits its spec', () => {
    const s = headerScene();
    const withX = apply(s.doc, 'import_pipe_spec', { spec: { ...rteJson('spec_cs150.json'), id: 'CS150X' } });
    const header = apply(withX, 'set_run_spec', { runId: s.headerId, spec: 'CS150X' });
    const added = ok(header, 'add_branch', { runId: s.headerId, at: { point: [4000, 0, 3000] }, dn: 100, to: { portId: s.tieC } });
    const branchId = added.affected[0] as string;
    expect(piping(added.document).runs[branchId]?.spec).toBe('CS150X');
  });

  it('survives a save and load, and the loader refuses a malformed break', () => {
    const { doc, b } = twoRuns();
    const next = apply(doc, 'set_run_spec', { runId: b, spec: 'CS150X', revision: 1 });
    expect(piping(deserializeDocument(serializeDocument(next))).runs[b]).toMatchObject({ spec: 'CS150X', specRevision: 1 });
    const raw = JSON.parse(JSON.stringify(piping(next))) as { runs: Record<string, Record<string, unknown>> };
    expect(pipingErrors(raw)).toEqual([]);
    const run = raw.runs[b] as Record<string, unknown>;
    run['spec'] = '';
    expect(pipingErrors(raw).join()).toContain('.spec must be a spec id');
    run['spec'] = 'CS150X';
    run['specRevision'] = 0;
    expect(pipingErrors(raw).join()).toContain('specRevision');
    delete run['spec'];
    run['specRevision'] = 2;
    expect(pipingErrors(raw).join()).toContain('needs a spec');
  });

  it('approving a newer revision of the break spec pins the run and marks it out of date; update_lines_to_spec moves it', () => {
    const { doc, lineId, b } = twoRuns();
    const approve = (d: CadDocument, nonce: string): ReturnType<typeof execute> =>
      execute(d, 'approve_pipe_spec', { specId: 'CS150X', at: AT, confirmation: { nonce } }, signing);
    const first = approve(apply(doc, 'set_run_spec', { runId: b, spec: 'CS150X' }), 'n1');
    expect(first.rejected, first.summary).toBeUndefined();
    const edited = apply(first.document, 'edit_pipe_spec', {
      specId: 'CS150X',
      ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '160' } }],
    });
    const second = approve(edited, 'n2');
    expect(second.rejected, second.summary).toBeUndefined();
    const next = second.document;
    expect(piping(next).runs[b]?.specRevision).toBe(1);
    expect(second.data).toMatchObject({ staleRunSpecs: [{ runId: b, lineId, pinnedRevision: 1 }], staleRuns: [b] });
    expect(wall(next, b)).toBeCloseTo(8.56, 2);
    const stale = data<{ issues: Array<{ code: string; ids: string[]; detail: Record<string, unknown> }> }>(
      next,
      'check_piping',
      {},
    ).issues.filter((issue) => issue.code === 'RTE_SPEC_REVISION_STALE');
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({
      ids: [b, lineId],
      detail: { specId: 'CS150X', pinnedRevision: 1, currentRevision: 2, specBreak: true },
    });
    const dry = ok(next, 'update_lines_to_spec', { lineIds: [lineId], dryRun: true });
    expect(dry.data).toMatchObject({ lines: [], runSpecs: [{ runId: b, specId: 'CS150X', fromRevision: 1, toRevision: 2 }] });
    const moved = ok(next, 'update_lines_to_spec', { lineIds: [lineId] });
    expect(piping(moved.document).runs[b]?.specRevision).toBeUndefined();
    expect(wall(moved.document, b)).toBeGreaterThan(8.56);
    expect(moved.affected).toContain(b);
  });

  it('the consumers read the run spec: properties, and the PCF names it on each component of the break run while the header keeps the line spec', () => {
    const { doc, lineId, a, b } = twoRuns();
    const next = apply(doc, 'set_run_spec', { runId: b, spec: 'CS150X' });
    const partOf = (runId: string): string => piping(next).entityIds[runId]?.[0] as string;
    expect(plantEntityProperties(next, partOf(b))).toMatchObject({
      spec: 'CS150X',
      line: piping(next).lines[lineId]?.lineNumber,
      odMm: 114.3,
    });
    expect(plantEntityProperties(next, partOf(a))).toMatchObject({ spec: 'CS150' });
    const files = data<{ files: Array<{ content: string }> }>(next, 'export_pcf', { lineIds: [lineId] }).files;
    const text = files[0]?.content ?? '';
    expect(text).toMatch(/^ {4}PIPING-SPEC CS150X$/m);
    expect(text).toMatch(/^ {4}PIPING-SPEC CS150$/m);
    const plain = data<{ files: Array<{ content: string }> }>(doc, 'export_pcf', { lineIds: [lineId] }).files[0]?.content ?? '';
    expect(plain).not.toContain('CS150X');
  });
});
