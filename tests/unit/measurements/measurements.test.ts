/** EN7 stored measurements: add / delete / list / report, associativity, dangling refs, units, purity, persistence and load refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { migrateRetiredCalls } from '@core/commands/persistence/retiredCommands';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { MAX_MEASUREMENTS } from '@core/model/measurements';
import { apply, data, expectRefusal, ok } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

interface Row {
  id: string;
  name: string;
  kind: string;
  value: number | null;
  unit: string;
  status: string;
  display: string;
  vector?: number[];
  problem?: string;
}
const rows = (doc: CadDocument): Row[] => data<{ measurements: Row[] }>(doc, 'list_measurements', {}).measurements;

function scene(): { doc: CadDocument; a: string; b: string; circle: string; line1: string; line2: string; rect: string } {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [10, 0, 0] });
  doc = apply(doc, 'draw_arc', { center: [0, 0], radius: 3 });
  doc = apply(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [4, 0],
    ],
  });
  doc = apply(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [0, 4],
    ],
  });
  doc = apply(doc, 'draw_rectangle', { width: 4, height: 5 });
  const [a, b, circle, line1, line2, rect] = doc.order as [string, string, string, string, string, string];
  return { doc, a, b, circle, line1, line2, rect };
}

const addOf = (doc: CadDocument, params: unknown): { doc: CadDocument; id: string } => {
  const result = ok(doc, 'add_measurement', params);
  return { doc: result.document, id: (result.data as { measurementId: string }).measurementId };
};

describe('add_measurement', () => {
  it('stores each kind with a step-scoped id and reads its value', () => {
    const s = scene();
    let doc = s.doc;
    const specs: Array<[Record<string, unknown>, number]> = [
      [{ kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }] }, 10],
      [{ kind: 'distance', refs: [{ point: [0, 0, 0] }, { point: [3, 4, 0] }] }, 5],
      [{ kind: 'angle', refs: [{ entityId: s.line1 }, { entityId: s.line2 }] }, 90],
      [{ kind: 'angle', refs: [{ point: [0, 0, 0] }, { point: [1, 0, 0] }, { point: [1, 1, 0] }] }, 45],
      [{ kind: 'area', refs: [{ entityId: s.rect }] }, 20],
      [{ kind: 'perimeter', refs: [{ entityId: s.rect }] }, 18],
      [{ kind: 'radius', refs: [{ entityId: s.circle }] }, 3],
      [{ kind: 'point', refs: [{ point: [3, 4, 0] }], label: 'P' }, 5],
    ];
    for (const [params] of specs) doc = addOf(doc, params).doc;
    const read = rows(doc);
    expect(read.map((row) => row.kind)).toEqual(specs.map(([params]) => params['kind']));
    read.forEach((row, index) => {
      expect(row.status).toBe('ok');
      expect(row.value).toBeCloseTo(specs[index]![1], 9);
      expect(row.id).toMatch(/^msr-\d+\.1$/);
    });
    expect(read[7]).toMatchObject({ name: 'P', vector: [3, 4, 0], unit: 'mm' });
    expect(read[2]!.unit).toBe('°');
    expect(read[4]!.unit).toBe('mm²');
    expect(Object.keys(doc.measurements ?? {})).toEqual(read.map((row) => row.id));
  });

  it('is pure and leaves affected empty', () => {
    const s = scene();
    expectPure(s.doc, () => execute(s.doc, 'add_measurement', { kind: 'radius', refs: [{ entityId: s.circle }] }));
    expect(execute(s.doc, 'add_measurement', { kind: 'radius', refs: [{ entityId: s.circle }] }).affected).toEqual([]);
  });

  it('refuses a wrong number of refs, unknown entities, unmeasurable refs and the limit', () => {
    const s = scene();
    expectRefusal(s.doc, 'add_measurement', { kind: 'distance', refs: [{ entityId: s.a }] }, 'MSR_REFS', 'refs');
    expectRefusal(s.doc, 'add_measurement', { kind: 'point', refs: [] }, 'MSR_REFS');
    expectRefusal(s.doc, 'add_measurement', { kind: 'area', refs: [{ entityId: 'ghost' }] }, 'MSR_REF_UNKNOWN');
    expectRefusal(s.doc, 'add_measurement', { kind: 'area', refs: [{ entityId: s.line1 }] }, 'MSR_INVALID');
    expectRefusal(s.doc, 'add_measurement', { kind: 'area', refs: [{ point: [0, 0, 0] }] }, 'MSR_INVALID');
    expectRefusal(s.doc, 'add_measurement', { kind: 'radius', refs: [{ entityId: s.rect }] }, 'MSR_INVALID');
    expectRefusal(s.doc, 'add_measurement', { kind: 'angle', refs: [{ entityId: s.line1 }, { entityId: s.a }] }, 'MSR_INVALID');
    expectRefusal(s.doc, 'add_measurement', { kind: 'angle', refs: [{ entityId: s.line1 }, { entityId: 'ghost' }] }, 'MSR_REF_UNKNOWN');
    expectRefusal(
      s.doc,
      'add_measurement',
      { kind: 'angle', refs: [{ point: [0, 0, 0] }, { point: [0, 0, 0] }, { point: [1, 0, 0] }] },
      'MSR_INVALID',
    );
    expectRefusal(
      s.doc,
      'add_measurement',
      { kind: 'angle', refs: [{ point: [0, 0, 0] }, { entityId: 'ghost' }, { point: [1, 0, 0] }] },
      'MSR_REF_UNKNOWN',
    );
    const full = {
      ...s.doc,
      measurements: Object.fromEntries(
        Array.from({ length: MAX_MEASUREMENTS }, (_, k) => [`m${k}`, { id: `m${k}`, kind: 'point', refs: [{ point: [0, 0, 0] }] }]),
      ),
    } as unknown as CadDocument;
    expectRefusal(full, 'add_measurement', { kind: 'point', refs: [{ point: [0, 0, 0] }] }, 'MSR_LIMIT');
    expect(execute(s.doc, 'add_measurement', { kind: 'distance', refs: [{ entityId: s.a }] }).document).toBe(s.doc);
  });

  it('rejects invalid params through the schema (extra refs, non-finite point)', () => {
    const s = scene();
    const bad = execute(s.doc, 'add_measurement', { kind: 'point', refs: [{ point: [0, 0] }] });
    expect(bad.document).toBe(s.doc);
    expect(bad.summary).toContain('rejected');
  });
});

describe('associativity, dangling refs and units', () => {
  it('updates the value when a referenced entity moves', () => {
    const s = scene();
    const { doc, id } = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }] });
    expect(rows(doc)[0]!.value).toBeCloseTo(10, 9);
    const moved = apply(doc, 'move_entities', { ids: [s.b], delta: [5, 0, 0] });
    expect(rows(moved)[0]).toMatchObject({ id, status: 'ok' });
    expect(rows(moved)[0]!.value).toBeCloseTo(15, 9);
  });

  it('follows a rotated line (angle changes by 45 degrees with rotate_entity)', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'angle', refs: [{ entityId: s.line1 }, { entityId: s.line2 }] });
    expect(rows(doc)[0]!.value).toBeCloseTo(90, 9);
    const turned = apply(doc, 'rotate_entity', { id: s.line2, delta: [0, 0, -Math.PI / 4] });
    expect(rows(turned)[0]!.value).toBeCloseTo(45, 9);
  });

  it('follows a resized shape (area)', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'area', refs: [{ entityId: s.circle }] });
    const bigger = { ...doc, entities: { ...doc.entities, [s.circle]: { ...doc.entities[s.circle], radius: 6 } } } as CadDocument;
    expect(rows(bigger)[0]!.value).toBeCloseTo(Math.PI * 36, 9);
  });

  it('flags a deleted entity as dangling and never throws; the report still lists it', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }] });
    const gone = apply(doc, 'delete_entities', { ids: [s.b] });
    expect(rows(gone)[0]).toMatchObject({ status: 'dangling', value: null, display: 'dangling' });
    expect(rows(gone)[0]!.problem).toContain(s.b);
    const list = execute(gone, 'list_measurements', {});
    expect(list.summary).toContain('1 dangling or invalid');
    expect(data<{ text: string }>(gone, 'list_measurements', { format: 'csv' }).text).toContain('dangling');
  });

  it('flags a reference that is no longer measurable as invalid', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'area', refs: [{ entityId: s.rect }] });
    const open = { ...doc, entities: { ...doc.entities, [s.rect]: { ...doc.entities[s.circle], id: s.rect } } } as CadDocument;
    expect(rows(open)[0]!.status).toBe('ok');
    const line = { ...doc, entities: { ...doc.entities, [s.rect]: doc.entities[s.line1] } } as CadDocument;
    expect(rows(line)[0]).toMatchObject({ status: 'invalid', value: null });
  });

  it('labels values with the document units and display precision', () => {
    const s = scene();
    let { doc } = addOf(s.doc, { kind: 'distance', refs: [{ point: [0, 0, 0] }, { point: [1, 0, 0] }] });
    doc = addOf(doc, { kind: 'area', refs: [{ entityId: s.rect }] }).doc;
    doc = apply(doc, 'set_units', { units: 'cm', displayPrecision: 1 });
    expect(rows(doc).map((row) => [row.unit, row.display])).toEqual([
      ['cm', '1.0 cm'],
      ['cm²', '20.0 cm²'],
    ]);
  });
});

describe('history replay and lifecycle', () => {
  it('replay after suppressing the creator keeps the measurement as dangling; a live add on a missing entity is still refused', () => {
    const s = scene();
    const { doc, id } = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }] });
    const creator = doc.featureHistory[1]!.id;
    const suppressed = apply(doc, 'set_step_suppressed', { stepId: creator, suppressed: true });
    const replayed = apply(suppressed, 'replay_history', {});
    expect(replayed.measurements?.[id]).toBeDefined();
    expect(rows(replayed)[0]).toMatchObject({ id, status: 'dangling' });
    expectRefusal(suppressed, 'add_measurement', { kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }] }, 'MSR_REF_UNKNOWN');
  });

  it('refuses instance-array member refs (not entities of the document)', () => {
    const s = scene();
    expectRefusal(s.doc, 'add_measurement', { kind: 'point', refs: [{ entityId: `${s.a}#0` }] }, 'MSR_REF_UNKNOWN');
  });
});

describe('delete_measurement and list_measurements', () => {
  it('dedupes ids, lists unknown ids as MSR_UNKNOWN and caps the summary rows', () => {
    const s = scene();
    let doc = s.doc;
    const ids: string[] = [];
    for (let k = 0; k < 22; k += 1) {
      const added = addOf(doc, { kind: 'radius', refs: [{ entityId: s.circle }] });
      doc = added.doc;
      ids.push(added.id);
    }
    expectRefusal(doc, 'list_measurements', { ids: ['ghost'] }, 'MSR_UNKNOWN', 'ids');
    expect(execute(doc, 'list_measurements', {}).summary).toContain('… 2 more');
    const result = execute(doc, 'delete_measurement', { ids: [ids[0]!, ids[0]!] });
    expect((result.data as { deleted: string[] }).deleted).toEqual([ids[0]]);
    expect(Object.keys(result.document.measurements ?? {})).toHaveLength(21);
  });

  it('deletes by id, drops the slice when empty, and refuses unknown ids atomically', () => {
    const s = scene();
    const one = addOf(s.doc, { kind: 'radius', refs: [{ entityId: s.circle }] });
    const two = addOf(one.doc, { kind: 'perimeter', refs: [{ entityId: s.rect }] });
    expectRefusal(two.doc, 'delete_measurement', { ids: [one.id, 'ghost'] }, 'MSR_UNKNOWN', 'ids');
    const after = apply(two.doc, 'delete_measurement', { ids: [one.id] });
    expect(Object.keys(after.measurements ?? {})).toEqual([two.id]);
    const none = apply(after, 'delete_measurement', { ids: [two.id] });
    expect('measurements' in none).toBe(false);
    expectPure(two.doc, () => execute(two.doc, 'delete_measurement', { ids: [one.id] }));
  });

  it('lists only the requested ids and is read-only', () => {
    const s = scene();
    const one = addOf(s.doc, { kind: 'radius', refs: [{ entityId: s.circle }] });
    const two = addOf(one.doc, { kind: 'perimeter', refs: [{ entityId: s.rect }], label: 'edge' });
    const result = execute(two.doc, 'list_measurements', { ids: [two.id] });
    expect(result.document).toBe(two.doc);
    expect((result.data as { measurements: Row[] }).measurements.map((row) => row.name)).toEqual(['edge']);
    expect(rows(createEmptyDocument())).toEqual([]);
    expect(execute(createEmptyDocument(), 'list_measurements', {}).summary).toBe('list_measurements: 0 measurement(s).');
  });
});

describe('list_measurements { format } (the report, formerly measurement_report)', () => {
  const populated = (): { doc: CadDocument; ids: string[] } => {
    const s = scene();
    const one = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { point: [0, 0, 5] }], label: 'gap, "A" | B' });
    const two = addOf(one.doc, { kind: 'area', refs: [{ entityId: s.rect }], label: '=HYPERLINK("x")' });
    const three = addOf(two.doc, { kind: 'point', refs: [{ point: [1, 2, 3] }] });
    return { doc: three.doc, ids: [one.id, two.id, three.id] };
  };
  const report = (doc: CadDocument, params: object): { format: string; text: string; fileName: string; count: number } =>
    data(doc, 'list_measurements', { format: 'csv', ...params });

  it('adds no report text without a format, and keeps the rows next to the report with one', () => {
    const { doc, ids } = populated();
    const plain = data<Record<string, unknown>>(doc, 'list_measurements', {});
    expect(Object.keys(plain).sort()).toEqual(['measurements', 'units']);
    const result = execute(doc, 'list_measurements', { format: 'markdown' });
    expect(result.summary).toContain('3 measurement(s) (markdown report)');
    expect(result.data).toMatchObject({ format: 'markdown', count: 3, units: doc.units });
    expect((result.data as { measurements: Row[] }).measurements.map((row) => row.id)).toEqual(ids);
  });

  it('rejects an unknown format and runs a recorded measurement_report call as list_measurements csv', () => {
    const { doc } = populated();
    expect(execute(doc, 'list_measurements', { format: 'xlsx' }).rejected).toBe(true);
    expect(migrateRetiredCalls({ command: 'measurement_report', params: { ids: ['m'] } })).toEqual({
      command: 'list_measurements',
      params: { ids: ['m'], format: 'csv' },
    });
    expect(migrateRetiredCalls({ command: 'measurement_report', params: { format: 'json' } })).toEqual({
      command: 'list_measurements',
      params: { format: 'json' },
    });
    expect(execute(doc, 'measurement_report', {}).rejected).toBe(true);
  });

  it('writes csv by default with quoted cells and neutralised formulas', () => {
    const { doc, ids } = populated();
    const result = report(doc, {});
    expect(result).toMatchObject({ format: 'csv', fileName: 'measurements.csv', count: 3 });
    const lines = result.text.trimEnd().split('\r\n');
    expect(lines[0]).toBe('name,id,kind,value,unit,refs,status');
    expect(lines[1]).toBe(`"gap, ""A"" | B",${ids[0]},distance,5.000,mm,${doc.order[0]}; (0.000 0.000 5.000),ok`);
    expect(lines[2]!.startsWith(`"'=HYPERLINK(""x"")",${ids[1]},area,20.000,mm²,`)).toBe(true);
    expect(lines[3]).toBe(`${ids[2]},${ids[2]},point,(1.000 2.000 3.000),mm,(1.000 2.000 3.000),ok`);
  });

  it('quotes multi-line labels in csv and keeps markdown on one row per measurement', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'radius', refs: [{ entityId: s.circle }], label: 'a\nb\r\nc' });
    expect(report(doc, {}).text).toContain('"a\nb\r\nc",');
    const lines = report(doc, { format: 'markdown' }).text.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('a b c');
  });

  it('does not prefix formula-like cells outside csv', () => {
    const s = scene();
    const { doc } = addOf(s.doc, { kind: 'radius', refs: [{ entityId: s.circle }], label: '=SUM(A1)' });
    expect(report(doc, { format: 'markdown' }).text).toContain('| =SUM(A1) |');
    expect(report(doc, { format: 'json' }).text).toContain('"name": "=SUM(A1)"');
  });

  it('writes markdown with escaped pipes', () => {
    const { doc } = populated();
    const text = report(doc, { format: 'markdown' }).text.split('\n');
    expect(text[0]).toBe('| name | id | kind | value | unit | refs | status |');
    expect(text[1]).toBe('| --- | --- | --- | --- | --- | --- | --- |');
    expect(text[2]).toContain('gap, "A" \\| B');
    expect(report(doc, { format: 'markdown' }).fileName).toBe('measurements.md');
  });

  it('writes json with full-precision values and filters by ids', () => {
    const { doc, ids } = populated();
    const result = report(doc, { format: 'json', ids: [ids[2]!, ids[0]!] });
    const parsed = JSON.parse(result.text) as Array<{ id: string; value: number; display?: string }>;
    expect(parsed.map((row) => row.id)).toEqual([ids[0], ids[2]]);
    expect(parsed[0]!.value).toBe(5);
    expect(parsed[0]!.display).toBeUndefined();
    expect(result.fileName).toBe('measurements.json');
  });

  it('refuses unknown ids and reports an empty table for an empty document', () => {
    const { doc } = populated();
    expectRefusal(doc, 'list_measurements', { ids: ['ghost'], format: 'csv' }, 'MSR_UNKNOWN', 'ids');
    expect(report(createEmptyDocument(), {})).toMatchObject({ count: 0, text: 'name,id,kind,value,unit,refs,status\r\n' });
    expectPure(doc, () => execute(doc, 'list_measurements', { format: 'csv' }));
  });
});

describe('persistence', () => {
  it('round-trips and keeps dangling measurements', () => {
    const s = scene();
    let { doc } = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { entityId: s.b }], label: 'span' });
    doc = apply(doc, 'delete_entities', { ids: [s.b] });
    const text = serializeDocument(doc);
    const loaded = deserializeDocument(text);
    expect(loaded.measurements).toEqual(doc.measurements);
    expect(serializeDocument(loaded)).toBe(text);
  });

  it('refuses malformed measurements on load', () => {
    const s = scene();
    const { doc, id } = addOf(s.doc, { kind: 'distance', refs: [{ entityId: s.a }, { point: [1, 2, 3] }] });
    const envelope = (patch: (m: Record<string, unknown>, all: Record<string, unknown>) => void): string => {
      const copy = JSON.parse(serializeDocument(doc)) as { document: { measurements: Record<string, Record<string, unknown>> } };
      patch(copy.document.measurements[id]!, copy.document.measurements);
      return JSON.stringify(copy);
    };
    const bad: Array<[string, string]> = [
      ['kind must be one of', envelope((m) => (m['kind'] = 'volume'))],
      ['whose id is', envelope((m) => (m['id'] = 'other'))],
      ['refs must be a list of 2..2', envelope((m) => (m['refs'] = [{ entityId: 'x' }]))],
      ['refs must be a list of 2..2', envelope((m) => (m['refs'] = 'nope'))],
      ['must be an object', envelope((m) => (m['refs'] = [{ entityId: 'x' }, 7]))],
      ['must be exactly {entityId} or {point}', envelope((m) => (m['refs'] = [{ entityId: 'x' }, { entityId: 'y', point: [0, 0, 0] }]))],
      ['entityId must be a non-empty string', envelope((m) => (m['refs'] = [{ entityId: '' }, { point: [0, 0, 0] }]))],
      ['point must be 3 finite numbers', envelope((m) => (m['refs'] = [{ entityId: 'x' }, { point: [0, 0, null] }]))],
      [
        'point must be 3 finite numbers',
        envelope((m) => (m['refs'] = [{ entityId: 'x' }, { point: [0, 0, 1] }])).replace('[0,0,1]', '[0,0,1e999]'),
      ],
      ['must match', envelope((m, all) => Object.defineProperty(all, '__proto__', { value: { ...m, id: '__proto__' }, enumerable: true }))],
      ['is not a measurement field', envelope((m) => (m['value'] = 3))],
      ['label must be a string', envelope((m) => (m['label'] = 5))],
      ['must match', envelope((m, all) => (all['constructor'] = { ...m, id: 'constructor' }))],
      [
        'must be an object keyed by measurement id',
        envelope((_m, all) => Object.keys(all).forEach((k) => delete all[k])).replace('"measurements":{}', '"measurements":[]'),
      ],
    ];
    for (const [message, text] of bad) expect(() => deserializeDocument(text), message).toThrow(message);
  });

  it('refuses more measurements than the limit', () => {
    const doc = createEmptyDocument();
    const many = Object.fromEntries(
      Array.from({ length: MAX_MEASUREMENTS + 1 }, (_, k) => [`m${k}`, { id: `m${k}`, kind: 'point', refs: [{ point: [0, 0, 0] }] }]),
    );
    const text = serializeDocument({ ...doc, measurements: many } as unknown as CadDocument);
    expect(() => deserializeDocument(text)).toThrow('limit');
  });
});
