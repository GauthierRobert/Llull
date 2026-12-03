/** S3P-M11 work packages (FR-S3P-42, VC-S3P-37): define / assign / delete, the report quantities against the document takeoffs, the one-IWP check and the To Do List rows. */
import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { getConstruction } from '@aec/systems/construction/model';
import { constructionErrors } from '@aec/systems/construction/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { report, scene, type Scene } from './fixtures';

let s: Scene;
beforeAll(() => {
  s = scene();
});

const define = (doc: CadDocument, params: Record<string, unknown>): CadDocument => apply(doc, 'define_work_package', params);

/** Every installable object in one of two IWPs: the line + steel + slab + wall in the first, the electrical and HVAC in the second. */
function partitioned(): CadDocument {
  let doc = define(s.doc, { id: 'CWA-1', kind: 'cwa', name: 'Unit 100' });
  doc = define(doc, { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
  doc = define(doc, {
    id: 'IWP-A',
    kind: 'iwp',
    parentId: 'CWP-1',
    members: { systems: [s.line], objectIds: [...s.beamIds, s.slabId, s.wallId] },
  });
  const equipment = Object.values(doc.building?.elements ?? {})
    .filter((element) => element.category === 'equipment')
    .map((element) => element.id);
  return define(doc, {
    id: 'IWP-B',
    kind: 'iwp',
    parentId: 'CWP-1',
    members: { objectIds: [...equipment, s.cableId, s.ductId, ...(doc.systems?.electrical?.runOrder ?? [])] },
  });
}

describe('define_work_package', () => {
  it('defines a hierarchy and stores ids: a line number and a mark resolve to the line id and the element id', () => {
    const lineNumber = s.doc.plant?.piping?.lines[s.line]?.lineNumber as string;
    let doc = define(s.doc, { id: 'CWA-1', kind: 'cwa' });
    doc = define(doc, { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1', name: 'Rack piping' });
    const iwp = ok(doc, 'define_work_package', {
      id: 'IWP-1',
      kind: 'iwp',
      parentId: 'CWP-1',
      members: { systems: [lineNumber], objectIds: [s.wallId] },
    });
    expect(iwp.affected).toEqual(['IWP-1']);
    expect(iwp.data).toMatchObject({
      package: { id: 'IWP-1', kind: 'iwp', parentId: 'CWP-1', members: { systems: [s.line], objectIds: [s.wallId] } },
    });
    const slice = getConstruction(iwp.document);
    expect(slice.order).toEqual(['CWA-1', 'CWP-1', 'IWP-1']);
    expect(iwp.document.featureHistory.at(-1)?.name).toBe('define_work_package');
  });

  it('is pure: the input is untouched and the same call gives the same document', () => {
    const before = JSON.stringify(s.doc);
    const first = execute(s.doc, 'define_work_package', { id: 'IWP-1', kind: 'iwp', members: { objectIds: [s.wallId] } });
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(execute(s.doc, 'define_work_package', { id: 'IWP-1', kind: 'iwp', members: { objectIds: [s.wallId] } }).document).toEqual(
      first.document,
    );
  });

  it('refuses a reserved or duplicate id, a wrong parent and unknown members, leaving the document unchanged', () => {
    const doc = define(define(s.doc, { id: 'CWA-1', kind: 'cwa' }), { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
    expectRefusal(doc, 'define_work_package', { id: 'prototype', kind: 'cwa' }, 'CWP_ID_INVALID', 'id');
    expectRefusal(doc, 'define_work_package', { id: 'constructor', kind: 'cwa' }, 'CMD_RESERVED_ID');
    expectRefusal(doc, 'define_work_package', { id: '__proto__', kind: 'cwa' }, 'CMD_RESERVED_ID');
    expectRefusal(doc, 'define_work_package', { id: 'CWA-1', kind: 'cwa' }, 'CWP_ID_DUPLICATE', 'id');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', parentId: 'nothing' }, 'CWP_PARENT_INVALID', 'parentId');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', parentId: 'CWA-1' }, 'CWP_PARENT_INVALID');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'cwa', parentId: 'CWA-1' }, 'CWP_PARENT_INVALID');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', members: { spaceIds: ['nothing'] } }, 'CWP_SPACE_UNKNOWN');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', members: { systems: ['nothing'] } }, 'CWP_SYSTEM_UNKNOWN');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', members: { objectIds: ['nothing'] } }, 'CWP_OBJECT_UNKNOWN');
    expectRefusal(
      doc,
      'define_work_package',
      { id: 'X', kind: 'iwp', members: { objectIds: [s.line] } },
      'CWP_OBJECT_NOT_INSTALLABLE',
      'members.objectIds',
    );
    expectRefusal(doc, 'define_work_package', { id: '', kind: 'iwp' }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'define_work_package', { id: 'X', kind: 'iwp', members: { objectIds: ['constructor'] } }, 'CMD_RESERVED_ID');
  });

  it('refuses a system name shared by a pipe line and an HVAC system, and takes the id when it is exact', () => {
    const lineNumber = s.doc.plant?.piping?.lines[s.line]?.lineNumber as string;
    const clash = apply(s.doc, 'create_hvac_system', { id: 'AUX', name: lineNumber, type: 'supply' });
    const refused = expectRefusal(
      clash,
      'define_work_package',
      { id: 'X', kind: 'iwp', members: { systems: [lineNumber] } },
      'CWP_SYSTEM_AMBIGUOUS',
    );
    expect(refused.error?.ids).toEqual([s.line, 'AUX']);
    expect(ok(clash, 'define_work_package', { id: 'X', kind: 'iwp', members: { systems: ['AUX', 'AUX'] } }).data).toMatchObject({
      package: { members: { systems: ['AUX'] } },
    });
  });
});

describe('assign_work_package', () => {
  it('adds, removes and replaces members, and a repeat or a removal of a non-member changes nothing', () => {
    const base = define(s.doc, { id: 'IWP-1', kind: 'iwp' });
    const added = ok(base, 'assign_work_package', { packageId: 'IWP-1', members: { objectIds: [s.wallId, s.slabId] } });
    expect(added.affected).toEqual(['IWP-1']);
    expect(added.data).toMatchObject({ added: { objectIds: [s.wallId, s.slabId] }, removed: { objectIds: [] } });
    const again = ok(added.document, 'assign_work_package', { packageId: 'IWP-1', members: { objectIds: [s.wallId] } });
    expect(again.affected).toEqual([]);
    expect(again.document).toBe(added.document);
    const removed = ok(added.document, 'assign_work_package', { packageId: 'IWP-1', mode: 'remove', members: { objectIds: [s.wallId] } });
    expect(getConstruction(removed.document).packages['IWP-1']?.members.objectIds).toEqual([s.slabId]);
    expect(
      ok(removed.document, 'assign_work_package', { packageId: 'IWP-1', mode: 'remove', members: { objectIds: [s.wallId] } }).affected,
    ).toEqual([]);
    const replaced = ok(removed.document, 'assign_work_package', { packageId: 'IWP-1', mode: 'replace', members: { systems: [s.line] } });
    expect(getConstruction(replaced.document).packages['IWP-1']?.members).toEqual({ spaceIds: [], systems: [s.line], objectIds: [] });
    const cleared = ok(replaced.document, 'assign_work_package', { packageId: 'IWP-1', mode: 'replace', members: {} });
    expect(getConstruction(cleared.document).packages['IWP-1']?.members).toEqual({ spaceIds: [], systems: [], objectIds: [] });
  });

  it('is pure', () => {
    const base = define(s.doc, { id: 'IWP-1', kind: 'iwp' });
    const before = JSON.stringify(base);
    const first = execute(base, 'assign_work_package', { packageId: 'IWP-1', members: { objectIds: [s.wallId] } });
    expect(JSON.stringify(base)).toBe(before);
    expect(execute(base, 'assign_work_package', { packageId: 'IWP-1', members: { objectIds: [s.wallId] } }).document).toEqual(
      first.document,
    );
  });

  it('exclusive moves explicit objects out of the other IWPs so each stays in exactly one', () => {
    let doc = define(s.doc, { id: 'IWP-1', kind: 'iwp', members: { objectIds: [s.wallId, s.slabId] } });
    doc = define(doc, { id: 'IWP-2', kind: 'iwp' });
    const moved = ok(doc, 'assign_work_package', { packageId: 'IWP-2', exclusive: true, members: { objectIds: [s.wallId] } });
    expect(moved.affected).toEqual(['IWP-2', 'IWP-1']);
    expect(moved.data).toMatchObject({ takenFrom: [{ packageId: 'IWP-1', objectIds: [s.wallId] }] });
    expect(getConstruction(moved.document).packages['IWP-1']?.members.objectIds).toEqual([s.slabId]);
    const shared = ok(doc, 'assign_work_package', { packageId: 'IWP-2', members: { objectIds: [s.wallId] } });
    expect(report(shared.document).counts['CWP_DOUBLE_ASSIGNED']).toBe(1);
  });

  it('drops a member whose object is gone by the id as given, and refuses unknown packages, empty input and unknown members', () => {
    const doc = define(s.doc, { id: 'IWP-1', kind: 'iwp', members: { objectIds: [s.runId] } });
    const gone = apply(doc, 'delete_pipe_run', { runId: s.runId });
    const dropped = ok(gone, 'assign_work_package', { packageId: 'IWP-1', mode: 'remove', members: { objectIds: [s.runId] } });
    expect(dropped.affected).toEqual(['IWP-1']);
    expect(getConstruction(dropped.document).packages['IWP-1']?.members.objectIds).toEqual([]);
    expectRefusal(doc, 'assign_work_package', { packageId: 'nothing', members: { objectIds: [s.wallId] } }, 'CWP_UNKNOWN', 'packageId');
    expectRefusal(doc, 'assign_work_package', { packageId: 'IWP-1', members: {} }, 'CWP_MEMBERS_EMPTY', 'members');
    expectRefusal(doc, 'assign_work_package', { packageId: 'IWP-1', mode: 'remove', members: { spaceIds: [] } }, 'CWP_MEMBERS_EMPTY');
    expectRefusal(doc, 'assign_work_package', { packageId: 'IWP-1', members: { objectIds: ['nothing'] } }, 'CWP_OBJECT_UNKNOWN');
    expectRefusal(doc, 'assign_work_package', { packageId: 'IWP-1', members: { systems: ['nothing'] } }, 'CWP_SYSTEM_UNKNOWN');
  });
});

describe('delete_work_package', () => {
  it('deletes a leaf, refuses a package with children and an unknown id', () => {
    const doc = define(define(s.doc, { id: 'CWA-1', kind: 'cwa' }), { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
    expectRefusal(doc, 'delete_work_package', { id: 'CWA-1' }, 'CWP_HAS_CHILDREN', 'id');
    expectRefusal(doc, 'delete_work_package', { id: 'nothing' }, 'CWP_UNKNOWN');
    const removed = ok(doc, 'delete_work_package', { id: 'CWP-1' });
    expect(removed.affected).toEqual(['CWP-1']);
    expect(getConstruction(removed.document).order).toEqual(['CWA-1']);
    const before = JSON.stringify(doc);
    execute(doc, 'delete_work_package', { id: 'CWP-1' });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('work_package_report', () => {
  it('sums over the IWPs to the document takeoffs when every object is in exactly one IWP (VC-S3P-37)', () => {
    const doc = partitioned();
    const result = report(doc);
    expect(result.partition.equal).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.partition.iwps).toBe(2);
    const piping = data<{ totalPipeMm: number; counts: Record<string, number> }>(doc, 'piping_takeoff', {});
    const lines = data<{ lines: Array<{ key: string; group: string; unit: string; material: string; quantity: number }> }>(
      doc,
      'quantity_takeoff',
      {},
    ).lines;
    const kg = lines.filter((line) => line.group === 'member' && line.unit === 'kg').reduce((sum, line) => sum + line.quantity, 0);
    const concrete = lines
      .filter((line) => line.unit === 'm3' && line.material.includes('concrete'))
      .reduce((sum, line) => sum + line.quantity, 0);
    const cables = data<{ cables: Array<{ lengthM: number }> }>(doc, 'electrical_takeoff', {}).cables.reduce(
      (sum, row) => sum + row.lengthM,
      0,
    );
    const ducts = data<{ totalSheetM2: number }>(doc, 'hvac_takeoff', {}).totalSheetM2;
    const sum = result.partition.iwpSum;
    expect(sum['pipeLengthM']).toBeCloseTo(piping.totalPipeMm / 1000, 9);
    expect(sum['welds']).toBe(
      (piping.counts['buttWelds'] ?? 0) + (piping.counts['branchWelds'] ?? 0) + (piping.counts['socketWelds'] ?? 0),
    );
    expect(sum['steelMassKg']).toBeCloseTo(kg, 2);
    expect(sum['concreteM3']).toBeCloseTo(concrete, 6);
    expect(sum['cableLengthM']).toBeCloseTo(cables, 9);
    expect(sum['ductAreaM2']).toBeCloseTo(ducts, 9);
    expect(result.partition.documentTotal).toEqual(sum);
    const [first, second] = [result.packages.find((row) => row.id === 'IWP-A'), result.packages.find((row) => row.id === 'IWP-B')];
    expect(first?.quantities['steelMassKg']).toBeCloseTo(kg, 2);
    expect(second?.quantities['cableLengthM']).toBeCloseTo(cables, 9);
  });

  it('rolls quantities up the hierarchy, each object once, and narrows rows to a package and its subtree', () => {
    const doc = partitioned();
    const all = report(doc);
    const cwa = all.packages.find((row) => row.id === 'CWA-1');
    expect(cwa?.objectCount).toBe(all.installable.count);
    expect(cwa?.quantities).toEqual(all.partition.documentTotal);
    const narrowed = report(doc, { packageId: 'IWP-A', includeObjects: true });
    expect(narrowed.packages.map((row) => row.id)).toEqual(['IWP-A']);
    expect(narrowed.packages[0]?.objectIds).toContain(s.slabId);
    expect(narrowed.findings).toEqual(all.findings);
    expect(report(doc, { packageId: 'CWP-1' }).packages.map((row) => row.id)).toEqual(['CWP-1', 'IWP-A', 'IWP-B']);
  });

  it('reports CWP_UNASSIGNED for an object in no IWP and CWP_DOUBLE_ASSIGNED for one in two, and todo_list shows the rows', () => {
    const partial = define(s.doc, { id: 'IWP-1', kind: 'iwp', members: { objectIds: [s.wallId, s.slabId] } });
    const result = report(partial);
    expect(result.partition.equal).toBe(false);
    expect(result.counts['CWP_UNASSIGNED']).toBe(result.installable.count - 2);
    expect(result.findings.find((finding) => finding.code === 'CWP_UNASSIGNED' && finding.objectIds.includes(s.runId))).toBeDefined();
    const doubled = define(partial, { id: 'IWP-2', kind: 'iwp', members: { objectIds: [s.wallId] } });
    const twice = report(doubled).findings.filter((finding) => finding.code === 'CWP_DOUBLE_ASSIGNED');
    expect(twice).toEqual([expect.objectContaining({ objectIds: [s.wallId], packageIds: ['IWP-1', 'IWP-2'] })]);
    const todo = data<{ rows: Array<{ code: string; discipline: string; fixCommand?: string; objectIds: string[] }> }>(
      doubled,
      'todo_list',
      { disciplines: ['construction'] },
    );
    expect(todo.rows.length).toBe(report(doubled).findings.length);
    expect(todo.rows.every((row) => row.discipline === 'construction' && row.fixCommand === 'assign_work_package')).toBe(true);
    const fixed = apply(doubled, 'assign_work_package', { packageId: 'IWP-2', mode: 'remove', members: { objectIds: [s.wallId] } });
    expect(report(fixed).findings.filter((finding) => finding.code === 'CWP_DOUBLE_ASSIGNED')).toEqual([]);
  });

  it('follows the model: a space package re-reads its contents after a move, a deleted object is reported missing, a broken run is flagged stale', () => {
    let doc = apply(s.doc, 'define_space', { name: 'AREA-1', kind: 'area', box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] } });
    doc = define(doc, { id: 'IWP-S', kind: 'iwp', members: { spaceIds: ['AREA-1'] } });
    const inside = report(doc, { includeObjects: true }).packages[0];
    expect(inside?.objectIds).toContain(s.wallId);
    const moved = apply(doc, 'move_building_element', { elementIds: [s.wallId], delta: [50000, 50000] });
    expect(report(moved, { includeObjects: true }).packages[0]?.objectIds).not.toContain(s.wallId);
    const byName = define(s.doc, { id: 'IWP-N', kind: 'iwp', members: { systems: [s.line], objectIds: [s.runId] } });
    const gone = apply(byName, 'delete_pipe_run', { runId: s.runId });
    const missing = report(gone).findings.filter((finding) => finding.code === 'CWP_MEMBER_MISSING');
    expect(missing).toEqual([expect.objectContaining({ packageIds: ['IWP-N'], objectIds: [s.runId] })]);
    const spaceId = getConstruction(doc).packages['IWP-S']?.members.spaceIds?.[0] as string;
    const deletedSpace = apply(doc, 'delete_space', { spaceId: 'AREA-1' });
    expect(report(deletedSpace).findings.filter((finding) => finding.code === 'CWP_MEMBER_MISSING')).toEqual([
      expect.objectContaining({ packageIds: ['IWP-S'], objectIds: [spaceId] }),
    ]);
    const todo = data<{ rows: Array<{ code: string; state: string }> }>(gone, 'todo_list', { disciplines: ['construction'] });
    expect(todo.rows.find((row) => row.code === 'CWP_MEMBER_MISSING')?.state).toBe('inconsistent');
  });

  it('follows a re-route: the length of a pipe run in a package changes when its end is moved', () => {
    const doc = define(s.doc, { id: 'IWP-P', kind: 'iwp', members: { systems: [s.line] } });
    const before = report(doc).packages[0]?.quantities['pipeLengthM'] as number;
    const pump = Object.values(doc.building?.elements ?? {}).find(
      (element) => element.category === 'equipment' && element.mark === 'V-101',
    );
    const moved = apply(doc, 'update_equipment_parameters', { equipment: 'V-101', set: { location: [7500, 3000] } });
    expect(pump).toBeDefined();
    expect(report(moved).packages[0]?.quantities['pipeLengthM']).not.toBe(before);
  });

  it('leaves an unrouted cable out of the sums and flags it CWP_QUANTITY_STALE with the command that fixes it', () => {
    const cable = apply(s.doc, 'import_cable_list', {
      rows: [
        {
          tag: 'C-102',
          odMm: 20,
          bendFactor: 12,
          segregation: 'lv_power',
          from: { equipment: 'MCC-1', point: [30000, 0, 500] },
          to: { equipment: 'PM-101', point: [50000, 15000, 1000] },
        },
      ],
    });
    const ids = Object.keys(cable.systems?.electrical?.cables ?? {});
    const doc = define(cable, { id: 'IWP-S', kind: 'iwp', members: { objectIds: [ids.at(-1) as string] } });
    const stale = report(doc).findings.filter((finding) => finding.code === 'CWP_QUANTITY_STALE');
    expect(stale.map((finding) => finding.objectIds[0])).toEqual([ids.at(-1)]);
    const todo = data<{ rows: Array<{ code: string; fixCommand?: string }> }>(doc, 'todo_list', { disciplines: ['construction'] });
    expect(todo.rows.filter((row) => row.code === 'CWP_QUANTITY_STALE').map((row) => row.fixCommand)).toEqual(['route_cables']);
    const fixed = apply(doc, 'route_cables', { all: true });
    expect(report(fixed).findings.filter((finding) => finding.code === 'CWP_QUANTITY_STALE')).toEqual([]);
  });

  it('refuses an unknown package, answers on an empty document and never throws on hostile input', () => {
    expectRefusal(s.doc, 'work_package_report', { packageId: 'nothing' }, 'CWP_UNKNOWN', 'packageId');
    expectRefusal(s.doc, 'work_package_report', { packageId: 'constructor' }, 'CMD_RESERVED_ID');
    expectRefusal(s.doc, 'work_package_report', { packageId: 'prototype' }, 'CWP_UNKNOWN');
    const none = report(s.doc);
    expect(none.packages).toEqual([]);
    expect(none.partition.equal).toBe(false);
    expect(none.counts['CWP_UNASSIGNED']).toBe(none.installable.count);
  });
});

describe('generate_work_packages with names over the id bound', () => {
  it('refuses a space or line name that makes an id or name longer than 512 characters, so a saved file always loads', () => {
    const long = apply(s.doc, 'define_space', {
      name: 'A'.repeat(600),
      kind: 'area',
      box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] },
    });
    expectRefusal(long, 'generate_work_packages', { by: 'space', prefix: 'P' }, 'CWP_GENERATE_INVALID');
    const edge = apply(s.doc, 'define_space', {
      name: 'B'.repeat(510),
      kind: 'area',
      box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] },
    });
    expectRefusal(edge, 'generate_work_packages', { by: 'space', prefix: 'PP' }, 'CWP_GENERATE_INVALID');
    const fine = apply(s.doc, 'define_space', {
      name: 'C'.repeat(100),
      kind: 'area',
      box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] },
    });
    const made = ok(fine, 'generate_work_packages', { by: 'space', prefix: 'P' });
    expect(deserializeDocument(serializeDocument(made.document)).systems?.construction?.order).toEqual(made.affected);
  });
});

describe('schedule and progress (INT-06)', () => {
  it('derives the percentage complete from the installation progress (not the design approval) and judges lateness as of a date, never from a clock', () => {
    let doc = define(s.doc, {
      id: 'IWP-1',
      kind: 'iwp',
      members: { objectIds: [s.wallId, s.slabId] },
      plannedStart: '2026-01-05',
      plannedEnd: '2026-02-27',
    });
    const open = report(doc).packages[0] as unknown as {
      schedule: { percentComplete: number; objectsApproved: number; late: boolean; plannedEnd: string };
    };
    expect(open.schedule).toMatchObject({ percentComplete: 0, objectsApproved: 0, late: false, plannedEnd: '2026-02-27' });
    doc = apply(doc, 'set_installation_progress', { objectIds: [s.wallId], installed: true });
    const half = report(doc, { asOf: '2026-03-01' });
    expect((half.packages[0] as unknown as { schedule: { percentComplete: number; late: boolean } }).schedule).toMatchObject({
      percentComplete: 50,
      late: true,
    });
    expect(half.findings.find((finding) => finding.code === 'CWP_LATE')?.packageIds).toEqual(['IWP-1']);
    expect(report(doc, { asOf: '2026-02-27' }).findings.some((finding) => finding.code === 'CWP_LATE')).toBe(false);
    expect(report(doc).findings.some((finding) => finding.code === 'CWP_LATE')).toBe(false);
    const done = apply(doc, 'set_installation_progress', { objectIds: [s.slabId], installed: true });
    expect(report(done, { asOf: '2026-03-01' }).findings.some((finding) => finding.code === 'CWP_LATE')).toBe(false);
  });

  it('piping, duct and cable packages reach 100 % once installed; design approval of the line counts as objectsApproved and never as progress', () => {
    let doc = define(s.doc, { id: 'IWP-P', kind: 'iwp', members: { systems: [s.line] } });
    doc = define(doc, { id: 'IWP-D', kind: 'iwp', members: { objectIds: [s.ductId, s.cableId] } });
    doc = apply(doc, 'set_object_status', { objectIds: [s.line], state: 'approved', role: 'reviewer', reason: 'checked' });
    type Row = { id: string; schedule: { percentComplete: number; objectsApproved: number; objectsInstalled: number } };
    const rows = (d: CadDocument): Row[] => report(d).packages as unknown as Row[];
    expect(rows(doc).find((row) => row.id === 'IWP-P')?.schedule).toMatchObject({
      objectsApproved: 1,
      objectsInstalled: 0,
      percentComplete: 0,
    });
    const piped = ok(doc, 'set_installation_progress', { packageId: 'IWP-P', installed: true });
    expect(piped.affected).toEqual([s.runId]);
    const full = piped.document;
    expect(rows(full).find((row) => row.id === 'IWP-P')?.schedule.percentComplete).toBe(100);
    const wired = apply(full, 'set_installation_progress', { objectIds: [s.ductId, s.cableId], installed: true });
    expect(rows(wired).find((row) => row.id === 'IWP-D')?.schedule.percentComplete).toBe(100);
    expect(ok(wired, 'set_installation_progress', { packageId: 'IWP-D', installed: true }).affected).toEqual([]);
    const undone = ok(wired, 'set_installation_progress', { objectIds: [s.ductId], installed: false });
    expect(undone.affected).toEqual([s.ductId]);
    expect(rows(undone.document).find((row) => row.id === 'IWP-D')?.schedule.percentComplete).toBe(50);
  });

  it('drops installed ids whose object is gone and says so', () => {
    const doc = apply(define(s.doc, { id: 'IWP-P', kind: 'iwp', members: { systems: [s.line] } }), 'set_installation_progress', {
      objectIds: [s.wallId, s.cableId],
      installed: true,
    });
    const gone = {
      ...doc,
      building: {
        ...doc.building,
        elements: Object.fromEntries(Object.entries(doc.building?.elements ?? {}).filter(([id]) => id !== s.wallId)),
      },
    } as unknown as CadDocument;
    const next = ok(gone, 'set_installation_progress', { objectIds: [s.cableId], installed: false });
    expect(next.affected).toEqual([s.cableId, s.wallId]);
    expect((next.data as { dropped: string[] }).dropped).toEqual([s.wallId]);
    expect(getConstruction(next.document).installed).toBeUndefined();
    const again = ok(gone, 'set_installation_progress', { objectIds: [s.cableId], installed: true });
    expect(again.affected).toEqual([s.wallId]);
  });

  it('set_installation_progress is pure and refuses bad input with stable codes', () => {
    const doc = define(s.doc, { id: 'IWP-P', kind: 'iwp', members: { systems: [s.line] } });
    const before = JSON.stringify(doc);
    execute(doc, 'set_installation_progress', { packageId: 'IWP-P', installed: true });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'set_installation_progress', { installed: true }, 'CWP_PROGRESS_INVALID');
    expectRefusal(doc, 'set_installation_progress', { objectIds: [s.runId], packageId: 'IWP-P', installed: true }, 'CWP_PROGRESS_INVALID');
    expectRefusal(doc, 'set_installation_progress', { packageId: 'nothing', installed: true }, 'CWP_UNKNOWN');
    expectRefusal(doc, 'set_installation_progress', { objectIds: ['ghost'], installed: true }, 'CWP_OBJECT_UNKNOWN', 'objectIds');
  });

  it('rolls the percentage up the hierarchy over the union of the objects', () => {
    let doc = define(define(s.doc, { id: 'CWA-1', kind: 'cwa' }), { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
    doc = define(doc, { id: 'IWP-1', kind: 'iwp', parentId: 'CWP-1', members: { objectIds: [s.wallId, s.slabId] } });
    doc = apply(doc, 'set_installation_progress', { objectIds: [s.slabId], installed: true });
    const rows = report(doc).packages as unknown as Array<{ id: string; schedule: { percentComplete: number } }>;
    expect(rows.map((row) => row.schedule.percentComplete)).toEqual([50, 50, 50]);
  });

  it('set_work_package_schedule sets, repeats as a no-op, clears, and refuses a wrong schedule; asOf must be a date', () => {
    const base = define(s.doc, { id: 'IWP-1', kind: 'iwp' });
    const set = ok(base, 'set_work_package_schedule', { packageId: 'IWP-1', plannedStart: '2026-01-05', plannedEnd: '2026-02-27' });
    expect(set.affected).toEqual(['IWP-1']);
    expect(
      ok(set.document, 'set_work_package_schedule', { packageId: 'IWP-1', plannedStart: '2026-01-05', plannedEnd: '2026-02-27' }).affected,
    ).toEqual([]);
    const cleared = ok(set.document, 'set_work_package_schedule', { packageId: 'IWP-1', clear: true });
    expect(getConstruction(cleared.document).packages['IWP-1']?.plannedStart).toBeUndefined();
    const before = JSON.stringify(base);
    execute(base, 'set_work_package_schedule', { packageId: 'IWP-1', plannedStart: '2026-01-05', plannedEnd: '2026-02-27' });
    expect(JSON.stringify(base)).toBe(before);
    expectRefusal(base, 'set_work_package_schedule', { packageId: 'nothing', clear: true }, 'CWP_UNKNOWN');
    expectRefusal(
      base,
      'set_work_package_schedule',
      { packageId: 'IWP-1', plannedStart: '2026-03-01', plannedEnd: '2026-02-27' },
      'CWP_SCHEDULE_INVALID',
    );
    expectRefusal(
      base,
      'set_work_package_schedule',
      { packageId: 'IWP-1', plannedStart: '2026-02-30', plannedEnd: '2026-03-27' },
      'CWP_SCHEDULE_INVALID',
    );
    expectRefusal(base, 'set_work_package_schedule', { packageId: 'IWP-1', plannedStart: '2026-01-05' }, 'CWP_SCHEDULE_INVALID');
    expectRefusal(base, 'set_work_package_schedule', { packageId: 'IWP-1' }, 'CWP_SCHEDULE_INVALID');
    expectRefusal(base, 'set_work_package_schedule', { packageId: 'IWP-1', clear: true, plannedEnd: '2026-03-01' }, 'CWP_SCHEDULE_INVALID');
    expectRefusal(base, 'define_work_package', { id: 'X', kind: 'iwp', plannedStart: '2026-01-05' }, 'CWP_SCHEDULE_INVALID');
    expectRefusal(base, 'work_package_report', { asOf: 'tomorrow' }, 'CWP_SCHEDULE_INVALID', 'asOf');
  });
});

describe('generate_work_packages (rule-generated packages)', () => {
  it('by discipline: one IWP per discipline with the installable objects of the moment, so the partition is complete (no CWP_UNASSIGNED)', () => {
    const made = ok(s.doc, 'generate_work_packages', { by: 'discipline', prefix: 'U100' });
    const ids = made.affected;
    expect(ids.slice(0, 2)).toEqual(['U100', 'U100-CWP']);
    expect(ids.slice(2)).toEqual(['U100-piping', 'U100-hvac', 'U100-electrical', 'U100-structure', 'U100-equipment']);
    const result = report(made.document);
    expect(result.partition.equal).toBe(true);
    expect(result.findings).toEqual([]);
    expect(getConstruction(made.document).packages['U100-CWP']?.parentId).toBe('U100');
  });

  it('by system: one IWP per pipe line and HVAC system, following the model; by space: one per area / zone', () => {
    const bySystem = ok(s.doc, 'generate_work_packages', { by: 'system', prefix: 'SYS', withHierarchy: false });
    expect(bySystem.affected.length).toBe(2);
    expect(getConstruction(bySystem.document).packages[bySystem.affected[0] as string]?.parentId).toBeUndefined();
    const spaced = apply(s.doc, 'define_space', {
      name: 'AREA-1',
      kind: 'area',
      box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] },
    });
    const bySpace = ok(spaced, 'generate_work_packages', { by: 'space', prefix: 'SP' });
    expect(bySpace.affected).toEqual(['SP', 'SP-CWP', 'SP-AREA-1']);
    expect(report(bySpace.document).packages.find((row) => row.id === 'SP-AREA-1')?.objectCount).toBeGreaterThan(0);
  });

  it('onlyUnassigned leaves out what an IWP already has; refuses an id in use, a clash, nothing to group and reserved prefixes, document unchanged', () => {
    const first = define(s.doc, { id: 'IWP-WALL', kind: 'iwp', members: { objectIds: [s.wallId] } });
    const made = ok(first, 'generate_work_packages', { by: 'discipline', prefix: 'G' });
    expect(report(made.document).findings.filter((finding) => finding.code === 'CWP_DOUBLE_ASSIGNED')).toEqual([]);
    expectRefusal(
      made.document,
      'generate_work_packages',
      { by: 'discipline', prefix: 'G', onlyUnassigned: false },
      'CWP_GENERATE_INVALID',
      'prefix',
    );
    expectRefusal(s.doc, 'generate_work_packages', { by: 'space', prefix: 'X' }, 'CWP_GENERATE_INVALID');
    expectRefusal(s.doc, 'generate_work_packages', { by: 'discipline', prefix: 'prototype' }, 'CWP_GENERATE_INVALID');
    const twin = apply(
      apply(s.doc, 'define_space', { name: 'A B', kind: 'area', box: { min: [0, 0, 0], max: [1, 1, 1] } }),
      'define_space',
      { name: 'A_B', kind: 'area', box: { min: [2, 2, 2], max: [3, 3, 3] } },
    );
    expectRefusal(twin, 'generate_work_packages', { by: 'space', prefix: 'T' }, 'CWP_GENERATE_INVALID');
    expectRefusal(s.doc, 'generate_work_packages', { by: 'planet', prefix: 'X' }, 'CMD_INVALID_PARAMS');
    const before = JSON.stringify(s.doc);
    execute(s.doc, 'generate_work_packages', { by: 'discipline', prefix: 'U' });
    expect(JSON.stringify(s.doc)).toBe(before);
  });
});

describe('the construction slice in the document', () => {
  it('survives save and load and rejects a malformed slice with its path', () => {
    const doc = partitioned();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(getConstruction(loaded)).toEqual(getConstruction(doc));
    const good = getConstruction(doc);
    expect(constructionErrors(good)).toEqual([]);
    expect(constructionErrors(undefined)).toEqual([]);
    const pkg = good.packages['IWP-A'];
    expect(constructionErrors({ ...good, packages: { ...good.packages, 'IWP-A': { ...pkg, parentId: 'GONE' } } })[0]).toContain(
      'does not exist',
    );
    expect(constructionErrors({ ...good, packages: { ...good.packages, 'IWP-A': { ...pkg, parentId: 'CWA-1' } } })[0]).toContain(
      'hangs under',
    );
    expect(
      constructionErrors({ ...good, packages: { ...good.packages, 'CWA-1': { ...good.packages['CWA-1'], parentId: 'IWP-A' } } }).length,
    ).toBeGreaterThan(0);
    expect(constructionErrors({ ...good, order: ['CWA-1'] }).length).toBeGreaterThan(0);
    expect(
      constructionErrors({ version: 1, packages: { constructor: { id: 'constructor', kind: 'cwa', members: {} } }, order: ['constructor'] })
        .length,
    ).toBeGreaterThan(0);
    expect(constructionErrors({ version: 1, packages: {}, order: [], extra: 1 }).length).toBeGreaterThan(0);
    expect(constructionErrors({ version: 2, packages: {}, order: [] }).length).toBeGreaterThan(0);
  });
});
