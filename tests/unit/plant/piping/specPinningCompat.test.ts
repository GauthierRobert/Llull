/**
 * Spec-pinning semantics are versioned (`plant.piping.specPinning`): a file saved before them keeps its derivation (a line resting on a newer draft is pinned TO that draft
 * on load), its history replays without pinning, and update_lines_to_spec never moves an explicit pin backwards. CS150 DN100 wall: sch 40 = 6.02 mm, sch 80 = 8.56 mm.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { PipeLine, PipeRun, PipingModel } from '@aec/plant/types';
import { deriveRun } from '@aec/plant/piping/routeParts';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { AT, permissivePort } from '../../../helpers/signedPlantDoc';
import { cs150Line } from './rteFixtures';

const signing: ExecutionContext = { ...defaultContext(), humanSignature: permissivePort };
const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;
let nonce = 0;
const approve = (doc: CadDocument): CadDocument => {
  const result = execute(doc, 'approve_pipe_spec', { specId: 'CS150', at: AT, confirmation: { nonce: `c${nonce++}` } }, signing);
  expect(result.rejected, result.summary).toBeUndefined();
  return result.document;
};
const heavier = (doc: CadDocument): CadDocument =>
  apply(doc, 'edit_pipe_spec', { specId: 'CS150', ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '80' } }] });
function wall(doc: CadDocument, runId: string): number {
  const run = piping(doc).runs[runId];
  const derived = run === undefined ? undefined : deriveRun(doc, run);
  if (derived === undefined || !derived.ok) throw new Error('run does not derive');
  return derived.parts.find((part) => part.kind === 'pipe')?.dims['wall'] ?? Number.NaN;
}
function routed(): { doc: CadDocument; lineId: string; runId: string } {
  const { doc, lineId } = cs150Line(100, '5001');
  const result = ok(doc, 'route_pipe', {
    lineId,
    from: { point: [0, 0, 0], direction: [1, 0, 0] },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 2000 },
    ],
  });
  return { doc: result.document, lineId, runId: result.affected.find((id) => id.startsWith('run-')) ?? '' };
}

/** The same document as a build without spec pinning would have saved it: no marker, no pins, no pinning flag in the approval ledger. */
function legacyJson(doc: CadDocument): string {
  const { specPinning: _marker, ...slice } = piping(doc);
  const strip = <T extends object>(item: T): T => {
    const { specRevision: _pin, ...rest } = item as T & { specRevision?: number };
    return rest as T;
  };
  const lines: Record<string, PipeLine> = Object.fromEntries(Object.entries(slice.lines).map(([id, line]) => [id, strip(line)]));
  const runs: Record<string, PipeRun> = Object.fromEntries(Object.entries(slice.runs).map(([id, run]) => [id, strip(run)]));
  const spec = doc.plant?.spec;
  const approvals = spec?.approvals?.map(({ pinning: _flag, ...entry }) => entry);
  const plant = {
    ...doc.plant,
    piping: { ...slice, lines, runs },
    ...(spec === undefined ? {} : { spec: { ...spec, ...(approvals === undefined ? {} : { approvals }) } }),
  };
  return serializeDocument({ ...doc, plant } as CadDocument);
}
const savedBefore = (doc: CadDocument): CadDocument => deserializeDocument(legacyJson(doc));

describe('a file saved before spec pinning keeps its semantics until adopt_spec_pinning', () => {
  it('derives an unpinned line with the newest revision, draft included, and load_document says what adopt_spec_pinning would do', () => {
    const { doc, lineId, runId } = routed();
    const loaded = savedBefore(heavier(approve(doc)));
    expect(piping(loaded).specPinning).toBeUndefined();
    expect(piping(loaded).lines[lineId]?.specRevision).toBeUndefined();
    expect(wall(loaded, runId)).toBeCloseTo(8.56, 2);
    const message = execute(createEmptyDocument(), 'load_document', { json: legacyJson(heavier(approve(doc))) }).summary;
    expect(message).toContain('Warning: piping: 1 line(s) and 0 spec-break run(s) are derived with a DRAFT spec revision');
    expect(message).toContain('adopt_spec_pinning');
    expect(execute(createEmptyDocument(), 'load_document', { json: legacyJson(approve(doc)) }).summary).not.toContain('Warning: piping');
    expect(execute(createEmptyDocument(), 'load_document', { json: serializeDocument(heavier(approve(doc))) }).summary).not.toContain(
      'Warning: piping',
    );
  });

  it('approving in a legacy document does not pin (a newer revision keeps driving the line)', () => {
    const { doc, lineId, runId } = routed();
    const loaded = savedBefore(heavier(approve(doc)));
    const approved = approve(loaded);
    expect(piping(approved).lines[lineId]?.specRevision).toBeUndefined();
    expect(piping(approved).specPinning).toBeUndefined();
    expect(approved.plant?.spec?.approvals?.every((entry) => entry.pinning === undefined)).toBe(true);
    expect(wall(approved, runId)).toBeCloseTo(8.56, 2);
  });

  it('adopt_spec_pinning pins the draft users to the draft (geometry kept), turns pinning on, and is a recorded step', () => {
    const { doc, lineId, runId } = routed();
    const withBreak = apply(doc, 'set_run_spec', { runId, spec: 'CS150' });
    expect(piping(withBreak).runs[runId]?.spec).toBeUndefined();
    const loaded = savedBefore(heavier(approve(doc)));
    const adopted = ok(loaded, 'adopt_spec_pinning', {});
    expect(adopted.affected).toContain(lineId);
    expect(adopted.data).toMatchObject({ lines: [{ lineId, revision: 2 }], runs: [] });
    expect(piping(adopted.document).specPinning).toBe(1);
    expect(piping(adopted.document).lines[lineId]?.specRevision).toBe(2);
    expect(wall(adopted.document, runId)).toBeCloseTo(8.56, 2);
    const info = data<{ issues: Array<{ code: string; ids: string[] }> }>(adopted.document, 'check_piping', {}).issues;
    expect(info.find((issue) => issue.code === 'RTE_SPEC_DRAFT_PINNED')?.ids).toEqual([lineId]);
    const again = execute(adopted.document, 'adopt_spec_pinning', {});
    expect(again.document).toBe(adopted.document);
    expect(again.summary).toContain('no-op');
    expect(execute(loaded, 'adopt_spec_pinning', {}).document).not.toBe(loaded);
    const replayed = execute(adopted.document, 'replay_history', {}, signing);
    expect(replayed.rejected, replayed.summary).toBeUndefined();
    expect(piping(replayed.document).specPinning).toBe(1);
    expect(piping(replayed.document).lines[lineId]?.specRevision).toBe(2);
    expect(wall(replayed.document, runId)).toBeCloseTo(8.56, 2);
    const back = ok(adopted.document, 'update_lines_to_spec', { lineIds: [lineId], revision: 1 });
    expect(wall(back.document, runId)).toBeCloseTo(6.02, 2);
  });

  it('adopt_spec_pinning also pins a spec-break run that a newer draft drives', () => {
    const { doc, lineId, runId } = routed();
    const loaded = savedBefore(heavier(approve(apply(doc, 'set_run_spec', { runId, spec: 'CS150', revision: 1 }))));
    const adopted = ok(loaded, 'adopt_spec_pinning', {});
    expect(adopted.data).toMatchObject({ lines: [{ lineId, revision: 2 }], runs: [{ runId, revision: 2 }] });
    expect(piping(adopted.document).runs[runId]?.specRevision).toBe(2);
  });

  it('A2: load then replay_history gives the same pin and the same wall', () => {
    const { doc, lineId, runId } = routed();
    const loaded = savedBefore(heavier(approve(doc)));
    const replayed = execute(loaded, 'replay_history', {}, signing);
    expect(replayed.rejected, replayed.summary).toBeUndefined();
    expect(piping(replayed.document).specPinning).toBeUndefined();
    expect(piping(replayed.document).lines[lineId]?.specRevision).toBeUndefined();
    expect(wall(replayed.document, runId)).toBeCloseTo(wall(loaded, runId), 6);
  });

  it('B: with a draft r3 after the approval, load and replay agree', () => {
    const { doc, runId } = routed();
    const r3 = apply(heavier(approve(heavier(approve(doc)))), 'edit_pipe_spec', {
      specId: 'CS150',
      ops: [{ op: 'updateComponent', id: 'P-BW', changes: { schedule: '160' } }],
    });
    const loaded = savedBefore(r3);
    const replayed = execute(loaded, 'replay_history', {}, signing);
    expect(replayed.rejected, replayed.summary).toBeUndefined();
    expect(wall(replayed.document, runId)).toBeCloseTo(wall(loaded, runId), 6);
    expect(wall(loaded, runId)).toBeGreaterThan(8.56);
    expect(piping(replayed.document).specPinning).toBeUndefined();
  });

  it('D: load, approve, replay: same pin (none), no stale line; the same after adopt_spec_pinning', () => {
    const { doc, lineId, runId } = routed();
    const loaded = savedBefore(heavier(approve(doc)));
    const approved = approve(loaded);
    const replayed = execute(approved, 'replay_history', {}, signing);
    expect(replayed.rejected, replayed.summary).toBeUndefined();
    expect(piping(replayed.document).lines[lineId]?.specRevision).toBeUndefined();
    expect(wall(replayed.document, runId)).toBeCloseTo(wall(approved, runId), 6);
    const stale = (d: CadDocument): boolean =>
      data<{ issues: Array<{ code: string }> }>(d, 'check_piping', {}).issues.some((issue) => issue.code === 'RTE_SPEC_REVISION_STALE');
    expect(stale(replayed.document)).toBe(false);
    const adoptedFirst = approve(ok(loaded, 'adopt_spec_pinning', {}).document);
    expect(piping(adoptedFirst).lines[lineId]?.specRevision).toBe(2);
    const again = execute(adoptedFirst, 'replay_history', {}, signing);
    expect(piping(again.document).lines[lineId]?.specRevision).toBe(2);
    expect(wall(again.document, runId)).toBeCloseTo(wall(adoptedFirst, runId), 6);
    expect(stale(again.document)).toBe(stale(adoptedFirst));
  });

  it('replays a new document to the same pins, and a fully approved legacy file without pinning', () => {
    const { doc, lineId, runId } = routed();
    const live = approve(heavier(approve(doc)));
    expect(piping(live).lines[lineId]?.specRevision).toBe(1);
    expect(live.plant?.spec?.approvals?.every((entry) => entry.pinning === 1)).toBe(true);
    const again = execute(live, 'replay_history', {}, signing);
    expect(piping(again.document).lines[lineId]?.specRevision).toBe(1);
    expect(wall(again.document, runId)).toBeCloseTo(6.02, 2);
    const legacy = savedBefore(live);
    expect(wall(legacy, runId)).toBeCloseTo(8.56, 2);
    const replayed = execute(legacy, 'replay_history', {}, signing);
    expect(piping(replayed.document).lines[lineId]?.specRevision).toBeUndefined();
    expect(wall(replayed.document, runId)).toBeCloseTo(8.56, 2);
  });

  it('the loader accepts the marker 1 only', () => {
    const { doc } = routed();
    const raw = JSON.parse(JSON.stringify(piping(doc))) as Record<string, unknown>;
    expect(pipingErrors(raw)).toEqual([]);
    expect(pipingErrors({ ...raw, specPinning: 2 })[0]).toContain('specPinning');
    expect(pipingErrors({ ...raw, specPinning: undefined })).toEqual([]);
  });
});

describe('update_lines_to_spec never moves a pin backwards without an explicit revision', () => {
  it('leaves a line pinned to a draft alone under all: true and lineIds', () => {
    const { doc, lineId, runId } = routed();
    const drafted = heavier(approve(doc));
    const pinned = apply(drafted, 'update_lines_to_spec', { lineIds: [lineId], revision: 2 });
    for (const params of [{ all: true }, { lineIds: [lineId] }]) {
      const result = execute(pinned, 'update_lines_to_spec', params);
      expect(result.document).toBe(pinned);
      expect(result.summary).toContain('nothing changed');
    }
    expect(wall(pinned, runId)).toBeCloseTo(8.56, 2);
  });

  it('leaves a spec-break run pinned to a draft alone', () => {
    const { doc, lineId, runId } = routed();
    const drafted = heavier(approve(doc));
    const broken = apply(drafted, 'set_run_spec', { runId, spec: 'CS150', revision: 2 });
    const result = execute(broken, 'update_lines_to_spec', { lineIds: [lineId] });
    expect(result.document).toBe(broken);
    expect(piping(broken).runs[runId]?.specRevision).toBe(2);
  });
});

describe('purity of the commands that pin and move', () => {
  it('approve_pipe_spec that pins and update_lines_to_spec leave their input untouched', () => {
    const { doc } = routed();
    const drafted = heavier(approve(doc));
    const before = JSON.stringify(drafted);
    const approved = execute(drafted, 'approve_pipe_spec', { specId: 'CS150', at: AT, confirmation: { nonce: 'p1' } }, signing);
    expect(approved.rejected, approved.summary).toBeUndefined();
    expect(JSON.stringify(drafted)).toBe(before);
    expect(approved.document).not.toBe(drafted);
    const stale = approved.document;
    const staleBefore = JSON.stringify(stale);
    const moved = ok(stale, 'update_lines_to_spec', { all: true });
    expect(JSON.stringify(stale)).toBe(staleBefore);
    expect(moved.document).not.toBe(stale);
  });
});
