/**
 * Plant 12 S3P findings F-01 / F-02 (SC-S3P-11): the line list lists every pipeline of the document, assigned as a plant object or not, and the nozzle schedule
 * names the line connected to a nozzle by `create_pipeline from / to` and by the end ports of its runs.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { pumpToVessel, routedPumpToVessel, SC01_LEGS } from '../piping/rteFixtures';

interface Report {
  total: number;
  method: string;
  rows: Array<Record<string, unknown>>;
  totals: Record<string, number>;
}
const report = (doc: CadDocument, params: Record<string, unknown>): Report => data<Report>(doc, 'plant_report', params);

const hierarchy = (doc: CadDocument): CadDocument =>
  apply(doc, 'define_plant_hierarchy', {
    nodes: [
      { code: 'S1', kind: 'site', name: 'Site 1' },
      { code: 'P1', kind: 'plant', name: 'Plant', parent: 'S1' },
      { code: 'U10', kind: 'unit', name: 'Unit', parent: 'P1', properties: { areaNumber: '1' } },
    ],
  });

describe('line_list lists every pipeline of the document (F-01)', () => {
  it('lists a routed line no plant object stands for, with its size, spec, ends, length and bends', () => {
    const { doc, line } = routedPumpToVessel();
    const list = report(doc, { kind: 'line_list' });
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({
      tag: '100-P-1001-CS150',
      className: null,
      nominalSize: 100,
      fluidCode: 'P',
      spec: 'CS150',
      from: 'P-101:N2',
      to: 'V-101:N1',
      fromStatus: 'resolved',
      toStatus: 'resolved',
      straights: 5,
      bends: 4,
      hierarchy: null,
      unverified: false,
      id: line,
    });
    expect(list.rows[0]?.['lengthM']).toBeGreaterThan(0);
    expect(list.totals).toMatchObject({ lines: 1, bends: 4 });
    expectPure(doc, () => execute(doc, 'plant_report', { kind: 'line_list' }));
  });

  it('lists a line once when it is assigned a plant object (the object wins), and only in whole-plant reports when unassigned', () => {
    const { doc, line } = routedPumpToVessel();
    const classified = apply(
      apply(hierarchy(doc), 'load_plant_class_library', { library: 'llull-default-process' }),
      'assign_plant_object',
      { target: line, className: 'ProcessLine', hierarchy: 'U10', properties: { fluidCode: 'P', spec: 'CS150' } },
    );
    const list = report(classified, { kind: 'line_list' });
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ className: 'ProcessLine', hierarchy: 'S1/P1/U10' });
    const unassigned = hierarchy(doc);
    expect(report(unassigned, { kind: 'line_list' }).total).toBe(1);
    expect(report(unassigned, { kind: 'line_list', hierarchy: 'U10' }).total).toBe(0);
  });

  it('puts assigned and unassigned lines in natural tag order and counts both in the totals', () => {
    const { doc } = routedPumpToVessel();
    const second = apply(doc, 'create_pipeline', { service: 'W', sequence: '200', spec: 'CS150', dn: 100 });
    const list = report(second, { kind: 'line_list' });
    expect(list.rows.map((row) => row['tag'])).toEqual(['100-P-1001-CS150', '100-W-200-CS150']);
    expect(list.rows[1]).toMatchObject({ lengthM: null, straights: null, from: null, fromStatus: 'unset' });
    expect(list.totals['lines']).toBe(2);
  });

  it('reports an end that names nothing as unresolved and a line with no pipeline of the document as an empty list', () => {
    const { doc } = routedPumpToVessel();
    const edited = apply(doc, 'create_pipeline', { service: 'X', sequence: '1', spec: 'CS150', dn: 100, from: 'NOPE-1', to: 'BL-IN' });
    const row = report(edited, { kind: 'line_list' }).rows.find((entry) => entry['tag'] === '100-X-1-CS150');
    expect(row).toMatchObject({ fromStatus: 'unresolved', toStatus: 'batteryLimit' });
    expect(
      report(apply(doc, 'delete_pipe_run', { runId: (doc.plant?.piping?.runOrder ?? [])[0] as string }), { kind: 'line_list' }).total,
    ).toBe(1);
    expect(report(pumpToVessel(), { kind: 'line_list' })).toMatchObject({ total: 0, rows: [] });
  });
});

describe('nozzle_schedule names the line connected to a nozzle (F-02)', () => {
  it('names the unassigned line from create_pipeline from / to with the flow direction and the routed line id', () => {
    const { doc, line } = routedPumpToVessel();
    const rows = report(doc, { kind: 'nozzle_schedule' }).rows;
    expect(rows.map((row) => [row['key'], row['line'], row['flowDirection'], row['lineId']])).toEqual([
      ['P-101/N2', '100-P-1001-CS150', 'SOURCE', line],
      ['V-101/N1', '100-P-1001-CS150', 'SINK', line],
    ]);
  });

  it('names the line from the end ports of its run when the line carries no from / to', () => {
    const base = pumpToVessel();
    const created = ok(base, 'create_pipeline', { service: 'P', sequence: '1001', spec: 'CS150', dn: 100 });
    const line = created.affected[0] as string;
    const routed = apply(created.document, 'route_pipe', {
      lineId: line,
      from: { portId: 'P-101:N2' },
      to: { portId: 'V-101:N1' },
      legs: SC01_LEGS,
    });
    const rows = report(routed, { kind: 'nozzle_schedule' }).rows;
    expect(rows.map((row) => [row['line'], row['flowDirection']])).toEqual([
      ['100-P-1001-CS150', 'SOURCE'],
      ['100-P-1001-CS150', 'SINK'],
    ]);
    expect(report(base, { kind: 'nozzle_schedule' }).rows.map((row) => row['line'])).toEqual([null, null]);
  });
});
