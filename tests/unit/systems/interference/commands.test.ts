/** set_interference_aspects, run_interference_check, set_interference_status (VC-S3P-28, VC-S3P-29). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { type Scene, scene, withAspects } from './fixtures';
import type { CommandResult } from '@core/commands/types';
import { getInterference } from '@aec/systems/interference/store';
import { interferenceSliceErrors } from '@aec/systems/interference/validate';
import type { InterferenceRecord } from '@aec/systems/interference/model';

interface RunData {
  counts: { new: number; kept: number; resolved: number };
  bySeverity: { severe: number; clearance: number; optional: number };
  records: InterferenceRecord[];
  step: number;
}

type Checked = Scene & { result: CommandResult; run: RunData };

const checked = (): Checked => {
  const s = scene();
  const doc = withAspects(s.doc);
  const result = execute(doc, 'run_interference_check', {});
  return { ...s, doc: result.document, result, run: result.data as RunData };
};

describe('set_interference_aspects', () => {
  it('stores the settings, normalizes class pair keys and merges later calls', () => {
    const doc = apply(scene().doc, 'set_interference_aspects', {
      aspects: { maintenance: 'required' },
      clearanceMm: { 'member/equipment': 100, 'pipe/tray': 50 },
      localCheck: true,
    });
    const slice = getInterference(doc);
    expect(slice.aspects).toEqual({ physical: 'required', insulation: 'required', maintenance: 'required', operational: 'off' });
    expect(slice.clearanceMm).toEqual({ 'equipment/member': 100, 'pipe/tray': 50 });
    expect(slice.localCheck).toBe(true);
    const merged = apply(doc, 'set_interference_aspects', { clearanceMm: { 'tray/pipe': 0 }, aspects: { physical: 'optional' } });
    expect(getInterference(merged).clearanceMm).toEqual({ 'equipment/member': 100 });
    expect(getInterference(merged).aspects.physical).toBe('optional');
    expect(getInterference(merged).localCheck).toBe(true);
  });

  it('refuses an invalid clearance rule and leaves the document alone', () => {
    const { doc } = scene();
    expectRefusal(doc, 'set_interference_aspects', { clearanceMm: { equipment: 100 } }, 'ICK_CLEARANCE_INVALID', 'clearanceMm.equipment');
    expectRefusal(doc, 'set_interference_aspects', { clearanceMm: { 'equipment/member': -1 } }, 'ICK_CLEARANCE_INVALID');
  });

  it('is a no-op when nothing changes and is pure', () => {
    const doc = withAspects(scene().doc);
    const before = JSON.stringify(doc);
    const result = execute(doc, 'set_interference_aspects', { clearanceMm: { 'equipment/member': 100 } });
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('run_interference_check', () => {
  it('finds one severe, one clearance and one optional record, one per pair (VC-S3P-28)', () => {
    const { run, through, near, tray, pump, result } = checked();
    expect(run.counts).toEqual({ new: 3, kept: 0, resolved: 0 });
    expect(run.bySeverity).toEqual({ severe: 1, clearance: 1, optional: 1 });
    const bySeverity = Object.fromEntries(run.records.map((record) => [record.severity, record]));
    expect(bySeverity['severe']?.pair).toEqual([pump, through].sort());
    expect(bySeverity['clearance']?.pair).toEqual([pump, near].sort());
    expect(bySeverity['optional']?.pair).toEqual([pump, tray].sort());
    expect(bySeverity['optional']?.aspects).toEqual(['physical', 'maintenance']);
    expect(result.affected).toEqual(run.records.map((record) => record.id));
    expect(result.summary).toContain('1 severe, 1 clearance, 1 optional');
    expect(result.summary).toContain('P-301');
  });

  it('puts the record id in the key format and stores the slice', () => {
    const { run, doc, pump, through } = checked();
    const severe = run.records[0] as InterferenceRecord;
    expect(severe.id).toBe(`${[pump, through].sort().join('|')}|physical/physical`);
    expect(getInterference(doc).records[severe.id]).toEqual(severe);
    expect(getInterference(doc).lastRunStep).toBe(1);
  });

  it('reports nothing for an aspect that is off and hides the zone when maintenance is off', () => {
    const { doc } = scene();
    const off = withAspects(doc, { aspects: { maintenance: 'off' }, clearanceMm: { 'equipment/member': 100 } });
    expect(data<RunData>(off, 'run_interference_check', {}).bySeverity).toEqual({ severe: 1, clearance: 1, optional: 0 });
    const noRule = apply(doc, 'set_interference_aspects', {});
    expect(data<RunData>(noRule, 'run_interference_check', {}).bySeverity).toEqual({ severe: 1, clearance: 0, optional: 2 });
  });

  it('turns maintenance hits severe when the aspect is required', () => {
    const doc = withAspects(scene().doc, { aspects: { maintenance: 'required' } });
    expect(data<RunData>(doc, 'run_interference_check', {}).bySeverity).toEqual({ severe: 3, clearance: 0, optional: 0 });
  });

  it('limits the run to the scope and leaves other records alone', () => {
    const { doc, tray, pump } = checked();
    const moved = apply(doc, 'move_building_element', { elementIds: [tray], delta: [0, -1000] });
    const scoped = execute(moved, 'run_interference_check', { scope: [pump] });
    expect((scoped.data as RunData).counts).toEqual({ new: 0, kept: 2, resolved: 1 });
    const other = execute(moved, 'run_interference_check', { scope: ['nothing'] });
    expect((other.data as RunData).counts).toEqual({ new: 0, kept: 0, resolved: 0 });
    expect(Object.values(getInterference(other.document).records).filter((record) => record.state === 'resolved')).toHaveLength(0);
  });

  it('refuses a scope without object ids', () => {
    expectRefusal(checked().doc, 'run_interference_check', { scope: [''] }, 'ICK_SCOPE_EMPTY', 'scope');
  });

  it('is pure and replays to the same records (VC-S3P-29 determinism)', () => {
    const s = scene();
    const doc = withAspects(s.doc);
    const before = JSON.stringify(doc);
    const first = execute(doc, 'run_interference_check', {});
    expect(JSON.stringify(doc)).toBe(before);
    const second = execute(doc, 'run_interference_check', {});
    expect(second.document).toEqual(first.document);
  });

  it('reports a clean model without records', () => {
    const result = execute(withAspects(scene().doc, {}), 'run_interference_check', { scope: ['none'] });
    expect(result.summary).toContain('0 new');
    expect(result.affected).toEqual([]);
  });
});

describe('set_interference_status', () => {
  it('refuses accepting without a reason, then keeps the decision across a re-run (VC-S3P-29)', () => {
    const { doc, run } = checked();
    const severe = run.records[0] as InterferenceRecord;
    expectRefusal(doc, 'set_interference_status', { recordId: severe.id, action: 'none' }, 'ICK_REASON_REQUIRED', 'reason');
    expectRefusal(doc, 'set_interference_status', { recordId: severe.id, action: 'none', reason: '   ' }, 'ICK_REASON_REQUIRED');
    const accepted = apply(doc, 'set_interference_status', { recordId: severe.id, action: 'none', reason: 'bolted by design' });
    expect(getInterference(accepted).records[severe.id]).toMatchObject({ action: 'none', reason: 'bolted by design', state: 'new' });
    const rerun = data<RunData>(accepted, 'run_interference_check', {});
    expect(rerun.counts).toEqual({ new: 0, kept: 3, resolved: 0 });
    expect(rerun.records.find((record) => record.severity === 'severe')).toMatchObject({ action: 'none', state: 'kept' });
  });

  it('sets edit without a reason and clears an earlier reason', () => {
    const { doc, run } = checked();
    const id = (run.records[1] as InterferenceRecord).id;
    const noted = apply(doc, 'set_interference_status', { recordId: id, action: 'edit', reason: 'shift the member' });
    const cleared = apply(noted, 'set_interference_status', { recordId: id, action: 'undefined' });
    expect(getInterference(cleared).records[id]).not.toHaveProperty('reason');
    expect(getInterference(cleared).records[id]?.action).toBe('undefined');
  });

  it('refuses an unknown or resolved record', () => {
    const { doc, run, tray } = checked();
    expectRefusal(doc, 'set_interference_status', { recordId: 'nope', action: 'edit' }, 'ICK_RECORD_UNKNOWN', 'recordId');
    const moved = apply(doc, 'move_building_element', { elementIds: [tray], delta: [0, -1000] });
    const resolved = data<RunData>(moved, 'run_interference_check', {}).records.find(
      (record) => record.state === 'resolved',
    ) as InterferenceRecord;
    const after = apply(moved, 'run_interference_check', {});
    expectRefusal(after, 'set_interference_status', { recordId: resolved.id, action: 'edit' }, 'ICK_RECORD_RESOLVED');
    void run;
  });

  it('is pure', () => {
    const { doc, run } = checked();
    const before = JSON.stringify(doc);
    execute(doc, 'set_interference_status', { recordId: (run.records[0] as InterferenceRecord).id, action: 'edit' });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('interference lifecycle (VC-S3P-29)', () => {
  it('resolves the moved tray record, finds it again as new after moving back, and survives save / load', () => {
    const { doc, tray } = checked();
    const moved = apply(doc, 'move_building_element', { elementIds: [tray], delta: [0, -1000] });
    const second = execute(moved, 'run_interference_check', {});
    expect((second.data as RunData).counts).toEqual({ new: 0, kept: 2, resolved: 1 });
    expect((second.data as RunData).bySeverity).toEqual({ severe: 1, clearance: 1, optional: 0 });
    const back = apply(second.document, 'move_building_element', { elementIds: [tray], delta: [0, 1000] });
    const third = data<RunData>(back, 'run_interference_check', {});
    expect(third.counts).toEqual({ new: 1, kept: 2, resolved: 0 });
    const loaded = deserializeDocument(serializeDocument(second.document));
    expect(getInterference(loaded)).toEqual(getInterference(second.document));
  });

  it('validates the stored slice', () => {
    const { doc } = checked();
    const slice = JSON.parse(JSON.stringify(getInterference(doc))) as Record<string, unknown>;
    expect(interferenceSliceErrors(undefined)).toEqual([]);
    expect(interferenceSliceErrors(slice)).toEqual([]);
    expect(interferenceSliceErrors('x')).toEqual(['systems.interference: Invalid input: expected object, received string']);
    const firstKey = Object.keys(slice['records'] as object)[0] as string;
    const broken = (path: string[], value: unknown): string => {
      const copy = structuredClone(slice);
      let node: Record<string, unknown> = copy;
      for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
      node[path[path.length - 1] as string] = value;
      return interferenceSliceErrors(copy).join('\n');
    };
    const record = (...rest: string[]): string[] => ['records', firstKey, ...rest];
    expect(broken(['version'], 2)).toContain('.version');
    expect(broken(['aspects'], { physical: 'x' })).toContain('aspects');
    expect(broken(['clearanceMm'], { equipment: 1 })).toContain('clearanceMm');
    expect(broken(['localCheck'], 'yes')).toContain('localCheck');
    expect(broken(['lastRunStep'], -1)).toContain('lastRunStep');
    expect(broken(['records'], [])).toContain('records');
    expect(broken(record(), 3)).toContain('records.');
    expect(broken(record('id'), 'x')).toContain('must equal its key');
    expect(broken(record('pair'), ['a'])).toContain('.pair');
    expect(broken(record('aspects'), ['x', 'y'])).toContain('.aspects');
    expect(broken(record('severity'), 'big')).toContain('.severity');
    expect(broken(record('state'), 'old')).toContain('.state');
    expect(broken(record('action'), 'zzz')).toContain('.action');
    expect(broken(['clearanceMm'], { 'member/equipment': 100 })).toContain('classes sorted');
    const reserved = structuredClone(slice);
    reserved['records'] = JSON.parse(`{"__proto__": ${JSON.stringify((slice['records'] as Record<string, unknown>)[firstKey])}}`);
    expect(interferenceSliceErrors(reserved).join()).toContain('reserved key');
    expect(broken(['extra'], 1)).toContain('extra');
    expect(broken(record('pair'), ['z', 'a'])).toContain('ids must be sorted');
    expect(broken(record('aspects'), ['maintenance', 'physical'])).toContain('ASPECTS order');
    expect(broken(record('lastStep'), 0)).toContain('must not precede');
    expect(broken(record('reason'), 4)).toContain('.reason');
    expect(broken(record('firstStep'), 'a')).toContain('.firstStep');
    expect(broken(record('action'), 'none')).toContain('required when the action is none');
  });

  it('refuses to load a file with a malformed slice', () => {
    const { doc } = checked();
    const raw = JSON.parse(serializeDocument(doc)) as { document: { systems: { interference: Record<string, unknown> } } };
    raw.document.systems.interference['version'] = 7;
    expect(() => deserializeDocument(JSON.stringify(raw))).toThrow(/systems.interference.version/);
  });
});
