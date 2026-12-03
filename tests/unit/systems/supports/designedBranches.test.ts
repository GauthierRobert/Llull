/** Designed supports: queries by line, unresolved supports after an edit, unknown loads, drawings of every frame, BOM without a mass (S3P-HSP-04). */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { getSupports } from '@aec/systems/supports/model';
import { apply, data } from '../../../helpers/commandAssertions';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { STRUT_CATALOG, straightLine } from './trapezeFixtures';

const HEA = {
  type: 'HEA200',
  heightMm: 190,
  ratedLoadN: 1e6,
  source: 'maker',
  sectionModulusMm3: 389000,
  inertiaMm4: 3.69e7,
  elasticModulusMpa: 210000,
  allowableStressMpa: 160,
  weightKgPerM: 42.3,
};

function scene(): { doc: CadDocument; runId: string; lineNumber: string } {
  const line = straightLine(cs150Document(), '1001', 0);
  const doc = apply(line.doc, 'import_support_catalog', { catalog: { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, HEA] } });
  const lineNumber = Object.values(doc.plant?.piping?.lines ?? {})[0]?.lineNumber as string;
  return { doc, runId: line.runId, lineNumber };
}
const base = { kind: 'elevation', elevationMm: 0 };
const place = (doc: CadDocument, params: Record<string, unknown>): CadDocument =>
  apply(doc, 'place_designed_support', { section: 'HEA200', alongMm: 5000, base, ...params });

describe('designed support surfaces', () => {
  it('filters by line, reports every frame in loads, BOM totals and drawings', () => {
    const { doc, runId, lineNumber } = scene();
    let placed = place(doc, { runId, frame: 'goal_post', widthMm: 2000 });
    placed = place(placed, { runId, frame: 't_post', widthMm: 1000, eccentricityMm: 100, alongMm: 2000 });
    placed = place(placed, { runId, frame: 'cantilever', armMm: 500, side: 'left', alongMm: 8000 });
    const loads = data<{ designed: Array<{ frame: string; reactionsN: number[] }> }>(placed, 'support_loads', {
      source: 'weight',
      contents: 'empty',
      line: lineNumber,
    });
    expect(loads.designed.map((row) => row.frame).sort()).toEqual(['cantilever', 'goal_post', 't_post']);
    expect(loads.designed.find((row) => row.frame === 'goal_post')?.reactionsN).toHaveLength(2);
    const sheets = data<{ sheets: Array<{ content: string }> }>(placed, 'export_support_drawing', { line: lineNumber, format: 'dxf' });
    expect(sheets.sheets).toHaveLength(3);
    const svg = data<{ sheets: Array<{ content: string }> }>(placed, 'export_support_drawing', { format: 'svg' });
    expect(svg.sheets.every((sheet) => sheet.content.includes('<svg'))).toBe(true);
    const bom = data<{ totals: Array<{ component: string; count: number; lengthMm: number }> }>(placed, 'support_bom', {
      line: lineNumber,
    });
    const member = bom.totals.find((row) => row.component === 'HEA200 (member)');
    expect(member?.count).toBe(3 + 2 + 2);
  });

  it('reports an insulated line without insulation density as an unknown load, in the check and the drawing', () => {
    const { doc, runId } = scene();
    let placed = place(doc, { runId, frame: 'goal_post', widthMm: 2000 });
    const lineId = Object.values(placed.plant?.piping?.lines ?? {})[0]?.id as string;
    placed = apply(placed, 'update_pipeline', { lineId, designTempC: 90, insulation: { code: 'H', thickness: 'fromSpec' } });
    const findings = data<{ findings: Array<{ code: string }> }>(placed, 'check_supports', {}).findings.map((finding) => finding.code);
    expect(findings).toContain('HSP_LOAD_UNKNOWN');
    const sheet = data<{ sheets: Array<{ content: string }> }>(placed, 'export_support_drawing', { format: 'svg' });
    expect(sheet.sheets[0]?.content).toContain('load unknown');
    const bom = data<{ rows: Array<{ type: string; totalMassKg: number | null }> }>(placed, 'support_bom', {});
    expect(bom.rows.find((row) => row.type === 'designed')?.totalMassKg).toBeGreaterThan(0);
  });

  it('a section without a mass per metre gives a BOM without mass, and unresolved supports are reported by every surface', () => {
    const { doc, runId } = scene();
    const bare = place(doc, { runId, frame: 'goal_post', widthMm: 2000, section: 'P1000-SI' });
    const bom = data<{ rows: Array<{ type: string; totalMassKg: number | null }> }>(bare, 'support_bom', {});
    expect(bom.rows.find((row) => row.type === 'designed')?.totalMassKg).toBeNull();
    const placed = place(doc, { runId, frame: 'goal_post', widthMm: 2000 });
    const slice = getSupports(placed);
    const id = slice.designedOrder[0] as string;
    const moved = {
      ...placed,
      systems: {
        ...placed.systems,
        supports: { ...slice, designed: { [id]: { ...slice.designed[id], base: { kind: 'elevation', elevationMm: 9000 } } } },
      },
    } as CadDocument;
    const loads = data<{ designed: Array<{ loadN: number | null; note?: string }> }>(moved, 'support_loads', {
      source: 'weight',
      contents: 'water',
    });
    expect(loads.designed[0]).toMatchObject({ loadN: null });
    expect(loads.designed[0]?.note).toContain('HSP_REFERENCE_SIDE');
    const check = data<{ findings: Array<{ code: string }> }>(moved, 'check_supports', {});
    expect(check.findings.map((finding) => finding.code)).toContain('HSP_REFERENCE_SIDE');
    const sheets = data<{ sheets: unknown[]; skipped: Array<{ code: string }> }>(moved, 'export_support_drawing', {});
    expect(sheets.skipped[0]?.code).toBe('HSP_REFERENCE_SIDE');
    expect(data<{ rows: unknown[] }>(moved, 'support_bom', {}).rows.filter((row) => (row as { type: string }).type === 'designed')).toEqual(
      [],
    );
  });
});
