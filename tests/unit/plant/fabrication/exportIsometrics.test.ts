/** S3P-DRW-07: isometrics by query / batch: one export_isometric drawing per selected line, byte-identical to the single-line command. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { cs150Document, rteJson } from '../piping/rteFixtures';
import { signingContext as signing } from '../../../helpers/signedPlantDoc';
import { boxOf, step } from '../../materials/support';

interface Batch {
  count: number;
  selected: string[];
  lines: Array<{ lineId: string; files: string[]; sheets: number; reviewRequired: boolean; warnings: number }>;
  files: Array<{ lineId: string; name: string; format: string; content: string; sha256: string }>;
  failed: Array<{ lineId: string; code: string; summary: string }>;
}

/** Three routed lines (P-1001 DN100 service P, CW-2001 DN80 service CW, an unrouted P-3001), a legacy pipe line U-1. */
function plant(): { doc: CadDocument; a: string; b: string; c: string } {
  const base = cs150Document();
  const make = (doc: CadDocument, service: string, sequence: string, dn: number, from?: string): [CadDocument, string] => {
    const next = apply(doc, 'create_pipeline', { service, sequence, spec: 'CS150', dn, ...(from === undefined ? {} : { from }) });
    return [next, next.plant?.piping?.lineOrder.at(-1) as string];
  };
  const [d1, a] = make(base, 'P', '1001', 100, 'tank T-1');
  const [d2, b] = make(d1, 'CW', '2001', 80);
  const [d3, c] = make(d2, 'P', '3001', 100);
  const routed = (doc: CadDocument, lineId: string, y: number): CadDocument =>
    apply(doc, 'route_pipe', {
      lineId,
      from: { point: [0, y, 0], direction: [1, 0, 0] },
      legs: [
        { direction: '+X', length: 3000 },
        { direction: '+Y', length: 1500 },
      ],
    });
  return { doc: routed(routed(d3, a, 0), b, 4000), a, b, c };
}

const one = (doc: CadDocument, lineId: string, extra: Record<string, unknown> = {}): Batch['files'] =>
  data<{ files: Batch['files'] }>(doc, 'export_isometric', { lineId, ...extra }).files;

describe('export_isometrics', () => {
  it('draws every line that has piping with all: true, byte-identical to export_isometric, and changes nothing', () => {
    const { doc, a, b } = plant();
    const before = JSON.stringify(doc);
    const result = ok(doc, 'export_isometrics', { all: true, style: 'final' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual([]);
    const batch = result.data as Batch;
    expect(batch.selected).toEqual([a, b]);
    expect(batch.count).toBe(2);
    expect(batch.failed).toEqual([]);
    expect(batch.lines.map((line) => line.lineId)).toEqual([a, b]);
    expect(batch.lines.every((line) => line.reviewRequired && line.sheets === 1)).toBe(true);
    for (const lineId of [a, b]) {
      const expected = one(doc, lineId, { style: 'final' });
      const got = batch.files.filter((file) => file.lineId === lineId).map(({ lineId: _line, ...file }) => file);
      expect(got).toEqual(expected);
      expect(got.length).toBeGreaterThan(0);
    }
    expect(result.summary).toContain('2 of 2 line(s) drawn');
  });

  it('selects by lineIds, by query members, and with several formats', () => {
    const { doc, a, b } = plant();
    expect(data<Batch>(doc, 'export_isometrics', { lineIds: [b, b] }).selected).toEqual([b]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { service: 'CW' } }).selected).toEqual([b]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { spec: 'CS150', minDn: 90 } }).selected).toEqual([a]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { maxDn: 80 } }).selected).toEqual([b]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { from: 'TANK' } }).selected).toEqual([a]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { lineNumber: '*-2001*' } }).selected).toEqual([b]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { lineNumber: '???-P-1001*' } }).selected).toEqual([a]);
    expectRefusal(doc, 'export_isometrics', { query: { lineNumber: '??1001*' } }, 'ISO_LINE_NOT_FOUND');
    const both = data<Batch>(doc, 'export_isometrics', { lineIds: [a], formats: ['svg', 'dxf'] });
    expect(both.files.map((file) => file.format)).toEqual(['svg', 'dxf']);
  });

  it('lists a line that cannot be drawn in failed and still draws the others', () => {
    const { doc, a, c } = plant();
    const result = ok(doc, 'export_isometrics', { lineIds: [c, a] });
    const batch = result.data as Batch;
    expect(batch.count).toBe(1);
    expect(batch.failed).toMatchObject([{ lineId: c, code: 'ISO_NO_PIPING' }]);
    expect(batch.lines.map((line) => line.lineId)).toEqual([a]);
    expect(result.summary).toContain('1 of 2 line(s) drawn');
    expect(result.summary).toContain('ISO_NO_PIPING');
  });

  it('refuses a missing or ambiguous selection, a query with no match and an empty document', () => {
    const { doc, a } = plant();
    expectRefusal(doc, 'export_isometrics', {}, 'ISO_PARAM_INVALID');
    expectRefusal(doc, 'export_isometrics', { all: true, lineIds: [a] }, 'ISO_PARAM_INVALID');
    expectRefusal(doc, 'export_isometrics', { all: true, query: {} }, 'ISO_PARAM_INVALID');
    expectRefusal(doc, 'export_isometrics', { query: { service: 'NOPE' } }, 'ISO_LINE_NOT_FOUND');
    expectRefusal(cs150Document(), 'export_isometrics', { all: true }, 'ISO_LINE_NOT_FOUND');
    expect(execute(doc, 'export_isometrics', { lineIds: [a], paper: 'B7' }).rejected).toBe(true);
  });

  it('refuses a batch that would draw more than 200 lines', () => {
    const { doc } = plant();
    const many = Array.from({ length: 201 }, (_, k) => `L${k}`);
    expect(execute(doc, 'export_isometrics', { lineIds: many }).rejected).toBe(true);
  });

  it('selects legacy pipe lines by number pattern only, and asks the export gate once for the whole batch', () => {
    const { doc } = plant();
    const level = apply(doc, 'add_level', { name: 'Grade', elevation: 0 });
    const withLegacy = apply(level, 'add_pipe_run', {
      points: [
        [0, 0, 5000],
        [4000, 0, 5000],
      ],
      dn: 100,
      line: 'U-77',
    });
    expect(data<Batch>(withLegacy, 'export_isometrics', { query: { lineNumber: 'U-*' } }).selected).toEqual(['U-77']);
    expectRefusal(withLegacy, 'export_isometrics', { query: { lineNumber: 'U-*', service: 'P' } }, 'ISO_LINE_NOT_FOUND');
    expect(data<Batch>(withLegacy, 'export_isometrics', { all: true }).selected).toHaveLength(3);
    const record = { id: 'secret', designation: 'X', specs: [], licence: 'company-proprietary', exportMarking: { regime: 'ITAR' } };
    const marked = boxOf(step(withLegacy, 'define_material_record', record), 'secret').doc;
    expectRefusal(marked, 'export_isometrics', { all: true }, 'MAT_EXPORT_CONTROLLED');
    const signed = execute(marked, 'export_isometrics', { all: true, confirmExportControlled: { nonce: 'x' } }, signing);
    expect(signed.rejected, signed.summary).toBeUndefined();
    expect((signed.data as Batch).count).toBe(3);
  });

  it('matches line-number patterns in linear time (no ReDoS) and with the usual wildcard meaning', () => {
    const { doc, a } = plant();
    for (const stars of [22, 100, 199]) {
      const started = performance.now();
      const result = execute(doc, 'export_isometrics', { query: { lineNumber: `${'*'.repeat(stars)}Q` } });
      expect(result.error?.code).toBe('ISO_LINE_NOT_FOUND');
      expect(performance.now() - started).toBeLessThan(2000);
    }
    const hostile = `${'*?'.repeat(90)}Z`;
    const started = performance.now();
    expect(execute(doc, 'export_isometrics', { query: { lineNumber: hostile } }).error?.code).toBe('ISO_LINE_NOT_FOUND');
    expect(performance.now() - started).toBeLessThan(2000);
    expect(data<Batch>(doc, 'export_isometrics', { query: { lineNumber: '**P**1001**' } }).selected).toEqual([a]);
    expect(data<Batch>(doc, 'export_isometrics', { query: { lineNumber: '*' } }).selected).toHaveLength(2);
    expect(execute(doc, 'export_isometrics', { query: { lineNumber: 'x'.repeat(201) } }).rejected).toBe(true);
    expectRefusal(doc, 'export_isometrics', { query: { lineNumber: 'P-1001' } }, 'ISO_LINE_NOT_FOUND');
  });

  it('query.spec also matches the spec of a spec-break run', () => {
    const { doc, a, b } = plant();
    const other = apply(doc, 'import_pipe_spec', { spec: { ...rteJson('spec_cs150.json'), id: 'CS150X' } });
    const run = other.plant?.piping?.runOrder.find((id) => other.plant?.piping?.runs[id]?.lineId === b) as string;
    const broken = apply(other, 'set_run_spec', { runId: run, spec: 'CS150X' });
    expect(data<Batch>(broken, 'export_isometrics', { query: { spec: 'CS150X' } }).selected).toEqual([b]);
    expect(data<Batch>(broken, 'export_isometrics', { query: { spec: 'CS150' } }).selected).toEqual([a, b]);
  });
});
