/** check_spaces, set_ex_rating, check_hazardous_areas, the To Do provider and the interference aspects of attached spaces (FR-S3P-22..24, VC-S3P-20). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getSpaces } from '@aec/systems/spaces/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { box, equipmentScene, type SpaceRow } from './fixtures';

interface Finding {
  code: string;
  severity: string;
  spaceId: string;
  objectIds: string[];
  message: string;
}
interface Checked {
  findings: Finding[];
  counts: { total: number; errors: number; byCode: Record<string, number> };
}

const KEEP_OUT = { name: 'KO-1', kind: 'keep_out', box: box([14000, 1000, 0], [16000, 3000, 3000]) };
const ESCAPE = { name: 'ESC-1', kind: 'escape', box: box([5500, 0, 0], [6500, 6000, 2200]) };

describe('check_spaces', () => {
  const scene = apply(apply(equipmentScene(), 'define_space', KEEP_OUT), 'define_space', ESCAPE);

  it('reports the keep-out and escape violations of SC-S3P-06', () => {
    const result = data<Checked>(scene, 'check_spaces', {});
    expect(result.counts).toEqual({ total: 2, errors: 2, byCode: { SPC_KEEP_OUT_VIOLATED: 1, SPC_ESCAPE_OBSTRUCTED: 1 } });
    const keepOut = result.findings.find((finding) => finding.code === 'SPC_KEEP_OUT_VIOLATED');
    expect(keepOut?.message).toContain('SK-201');
    expect(keepOut?.severity).toBe('error');
    expect(result.findings.find((finding) => finding.code === 'SPC_ESCAPE_OBSTRUCTED')?.message).toContain('V-201');
  });

  it('is pure and refuses a non-mm document', () => {
    const before = JSON.stringify(scene);
    execute(scene, 'check_spaces', {});
    expect(JSON.stringify(scene)).toBe(before);
    expectRefusal({ ...scene, units: 'm' }, 'check_spaces', {}, 'SPC_UNITS_UNSUPPORTED');
  });

  it('has no findings without spaces, for area spaces, and when the objects only touch', () => {
    expect(data<Checked>(equipmentScene(), 'check_spaces', {}).counts.total).toBe(0);
    const area = apply(equipmentScene(), 'define_space', { name: 'A', kind: 'area', box: box([0, 0, 0], [20000, 6000, 6000]) });
    expect(data<Checked>(area, 'check_spaces', {}).counts.total).toBe(0);
    const touching = apply(equipmentScene(), 'define_space', { name: 'T', kind: 'keep_out', box: box([15500, 0, 0], [17000, 6000, 3000]) });
    expect(data<Checked>(touching, 'check_spaces', {}).counts.total).toBe(0);
  });

  it('never reports the host of an attached space, but reports another object inside it', () => {
    const attached = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      kind: 'maintenance',
      offset: [0, 0, 0],
      size: [3000, 3000, 3000],
    });
    expect(data<Checked>(attached, 'check_spaces', {}).counts.total).toBe(0);
    const crowded = apply(attached, 'attach_space', {
      objectId: 'V-201',
      kind: 'keep_out',
      offset: [-3000, 0, 0],
      size: [4000, 2000, 1000],
    });
    const result = data<Checked>(crowded, 'check_spaces', {});
    expect(result.counts.byCode).toEqual({ SPC_KEEP_OUT_VIOLATED: 1 });
    expect(result.findings[0]?.message).toContain('P-201');
    expect(result.findings[0]?.objectIds).toHaveLength(2);
  });

  it('reports an attached space whose host was deleted as SPC_HOST_MISSING', () => {
    const attached = execute(equipmentScene(), 'attach_space', {
      objectId: 'TK-201',
      offset: [0, 0, 0],
      kind: 'maintenance',
      size: [1000, 1000, 1000],
    });
    const space = getSpaces(attached.document).spaces[(attached.data as { space: SpaceRow }).space.id];
    const gone = apply(attached.document, 'delete_building_element', { elementIds: [space?.attachedTo?.objectId] });
    const result = data<Checked>(gone, 'check_spaces', {});
    expect(result.counts.byCode).toEqual({ SPC_HOST_MISSING: 1 });
    expect(result.findings[0]?.severity).toBe('warning');
  });

  it('feeds the To Do List only when spaces exist', () => {
    const todo = data<{ total: number; counts: { byCode: Record<string, number> } }>(scene, 'todo_list', { disciplines: ['spaces'] });
    expect(todo.counts.byCode).toEqual({ SPC_KEEP_OUT_VIOLATED: 1, SPC_ESCAPE_OBSTRUCTED: 1 });
    expect(data<{ total: number }>(equipmentScene(), 'todo_list', { disciplines: ['spaces'] }).total).toBe(0);
    expect(data<{ total: number }>({ ...scene, units: 'm' }, 'todo_list', { disciplines: ['spaces'] }).total).toBe(0);
  });
});

describe('set_ex_rating and check_hazardous_areas (IEC 60079-14)', () => {
  const zone = (n: 0 | 1 | 2, gasGroup = 'IIA', tClass = 'T1'): Record<string, unknown> => ({
    name: `Z${n}`,
    kind: 'hazardous',
    box: box([0, 0, 0], [3000, 4000, 3000]),
    hazard: { zone: n, gasGroup, tClass },
  });
  const rated = (
    n: 0 | 1 | 2,
    rating: { category: number; gasGroup: string; tClass: string },
    gasGroup = 'IIA',
    tClass = 'T1',
  ): CadDocument => {
    const doc = apply(equipmentScene(), 'define_space', zone(n, gasGroup, tClass));
    return apply(doc, 'set_ex_rating', { objectIds: ['P-201'], ...rating });
  };
  const findings = (doc: CadDocument): Finding[] => data<Checked>(doc, 'check_hazardous_areas', {}).findings;

  it('flags unrated equipment inside a hazardous space (and only that equipment)', () => {
    const doc = apply(equipmentScene(), 'define_space', zone(2));
    const result = findings(doc);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ code: 'SPC_HAZARD_RATING', severity: 'warning' });
    expect(result[0]?.message).toContain('P-201');
    expect(result[0]?.message).toContain('no Ex rating');
  });

  it('applies the category rule per zone', () => {
    expect(findings(rated(0, { category: 1, gasGroup: 'IIA', tClass: 'T1' }))).toEqual([]);
    expect(findings(rated(0, { category: 2, gasGroup: 'IIC', tClass: 'T6' }))[0]?.message).toContain('needs');
    expect(findings(rated(1, { category: 2, gasGroup: 'IIA', tClass: 'T1' }))).toEqual([]);
    expect(findings(rated(1, { category: 3, gasGroup: 'IIA', tClass: 'T1' }))).toHaveLength(1);
    expect(findings(rated(2, { category: 3, gasGroup: 'IIA', tClass: 'T1' }))).toEqual([]);
  });

  it('applies the gas group order IIC > IIB > IIA and the T-class order', () => {
    expect(findings(rated(2, { category: 3, gasGroup: 'IIC', tClass: 'T1' }, 'IIB'))).toEqual([]);
    expect(findings(rated(2, { category: 3, gasGroup: 'IIB', tClass: 'T1' }, 'IIB'))).toEqual([]);
    expect(findings(rated(2, { category: 3, gasGroup: 'IIA', tClass: 'T1' }, 'IIB'))[0]?.message).toContain('does not cover');
    expect(findings(rated(2, { category: 3, gasGroup: 'IIA', tClass: 'T4' }, 'IIA', 'T3'))).toEqual([]);
    expect(findings(rated(2, { category: 3, gasGroup: 'IIA', tClass: 'T2' }, 'IIA', 'T3'))[0]?.message).toContain('hotter');
    const multi = findings(rated(0, { category: 3, gasGroup: 'IIA', tClass: 'T1' }, 'IIC', 'T6'));
    expect(multi).toHaveLength(1);
    expect(multi[0]?.message.split(';')).toHaveLength(3);
  });

  it('ignores equipment outside the space and unrated non-equipment, and checks rated objects of any kind', () => {
    const doc = apply(equipmentScene(), 'define_space', { ...zone(2), box: box([14000, 0, 0], [16000, 4000, 3000]) });
    expect(findings(doc).map((finding) => finding.message.split(' ')[0])).toEqual(['SK-201']);
    expect(data<Checked>(equipmentScene(), 'check_hazardous_areas', {}).counts.total).toBe(0);
  });

  it('is pure, reaches the To Do List and refuses a non-mm document', () => {
    const doc = apply(equipmentScene(), 'define_space', zone(1));
    const before = JSON.stringify(doc);
    execute(doc, 'check_hazardous_areas', {});
    expect(JSON.stringify(doc)).toBe(before);
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'todo_list', { disciplines: ['spaces'] }).counts.byCode).toEqual({
      SPC_HAZARD_RATING: 1,
    });
    expectRefusal({ ...doc, units: 'm' }, 'check_hazardous_areas', {}, 'SPC_UNITS_UNSUPPORTED');
  });

  it('set_ex_rating stores the rating by element id, overwrites, is atomic and pure', () => {
    const base = equipmentScene();
    const before = JSON.stringify(base);
    const result = execute(base, 'set_ex_rating', { objectIds: ['P-201', 'V-201'], category: 2, gasGroup: 'IIB', tClass: 'T4' });
    expect(JSON.stringify(base)).toBe(before);
    expect(result.affected).toHaveLength(2);
    expect(Object.values(getSpaces(result.document).ratings)).toEqual([
      { category: 2, gasGroup: 'IIB', tClass: 'T4' },
      { category: 2, gasGroup: 'IIB', tClass: 'T4' },
    ]);
    const again = apply(result.document, 'set_ex_rating', { objectIds: ['P-201'], category: 1, gasGroup: 'IIC', tClass: 'T6' });
    expect(getSpaces(again).ratings[result.affected[0] as string]?.category).toBe(1);
    expectRefusal(
      base,
      'set_ex_rating',
      { objectIds: ['P-201', 'nope'], category: 2, gasGroup: 'IIB', tClass: 'T4' },
      'SPC_OBJECT_UNKNOWN',
    );
    expectRefusal(base, 'set_ex_rating', { objectIds: [], category: 2, gasGroup: 'IIB', tClass: 'T4' }, 'SPC_RATING_INVALID');
    const byId = apply(base, 'set_ex_rating', { objectIds: [result.affected[0]], category: 3, gasGroup: 'IIA', tClass: 'T1' });
    expect(Object.keys(getSpaces(byId).ratings)).toEqual([result.affected[0]]);
  });
});

describe('interference aspects of attached spaces (FR-S3P-23)', () => {
  const maintenance = apply(equipmentScene(), 'attach_space', {
    objectId: 'P-201',
    kind: 'maintenance',
    offset: [3500, 0, 0],
    size: [2000, 1000, 1200],
  });
  const aspects = { maintenance: 'required', operational: 'required' } as const;
  type Records = { records: Array<{ pair: string[]; aspects: string[]; severity: string }> };
  const run = (doc: typeof maintenance): Records['records'] =>
    data<Records>(apply(doc, 'set_interference_aspects', { aspects }), 'run_interference_check', {}).records.filter(
      (record) => record.aspects.includes('maintenance') || record.aspects.includes('operational'),
    );

  it('an object in an attached maintenance space is a maintenance x physical hit against the host', () => {
    const records = run(maintenance);
    expect(records).toHaveLength(1);
    expect(records[0]?.aspects).toEqual(['physical', 'maintenance']);
    expect(records[0]?.severity).toBe('severe');
    expect(records[0]?.pair).toHaveLength(2);
  });

  it('an operation space gives the operational aspect; the host never hits itself; a fixed space is not an aspect', () => {
    const operation = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      kind: 'operation',
      offset: [3500, 0, 0],
      size: [2000, 1000, 1200],
    });
    expect(run(operation)[0]?.aspects).toEqual(['physical', 'operational']);
    const hostOnly = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      offset: [0, 0, 0],
      kind: 'maintenance',
      size: [3000, 3000, 3000],
    });
    expect(run(hostOnly)).toEqual([]);
    const fixed = apply(equipmentScene(), 'define_space', {
      name: 'M',
      kind: 'maintenance',
      box: box([5000, 1000, 0], [7000, 3000, 2000]),
    });
    expect(run(fixed)).toEqual([]);
    const off = data<Records>(maintenance, 'run_interference_check', {}).records.filter((record) => record.aspects.includes('maintenance'));
    expect(off.every((record) => record.severity !== 'severe')).toBe(true);
  });

  it('the local check after an edit sees a moved host drive its space into another object', () => {
    const armed = apply(maintenance, 'set_interference_aspects', { aspects, localCheck: true });
    const hostId = getSpaces(armed).spaceOrder.map((id) => getSpaces(armed).spaces[id]?.attachedTo?.objectId)[0] as string;
    const away = apply(armed, 'move_building_element', { elementIds: [hostId], delta: [0, 20000] });
    expect(data<Records>(away, 'run_interference_check', {}).records.filter((record) => record.aspects.includes('maintenance'))).toEqual(
      [],
    );
    const back = execute(away, 'move_building_element', { elementIds: [hostId], delta: [0, -20000] });
    expect(back.summary).toContain('local interference check');
  });
});
