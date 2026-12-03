/** Designed (container) supports: steel members inside the support, derived with the run, loads, check, BOM, drawing, clash bodies (S3P-HSP-04). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { supportClashBodies } from '@aec/systems/supports/clashBodies';
import { getSupports } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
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

function scene(): { doc: CadDocument; runId: string } {
  const line = straightLine(cs150Document(), '1001', 0);
  const catalog = { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, HEA] };
  return { doc: apply(line.doc, 'import_support_catalog', { catalog }), runId: line.runId };
}

const GOAL = (runId: string): Record<string, unknown> => ({
  runId,
  alongMm: 5000,
  frame: 'goal_post',
  section: 'HEA200',
  widthMm: 2000,
  base: { kind: 'elevation', elevationMm: 0 },
});

interface Placed {
  support: {
    id: string;
    mark: string;
    loadN: number;
    momentNm: number;
    stressMpa: number;
    deflectionMm: number;
    utilisation: number;
    spanM: number;
    members: Array<{ name: string; role: string; lengthMm: number }>;
  };
}

describe('place_designed_support', () => {
  it('builds a goal post: two posts under a beam under the pipe, statics M = P L / 4', () => {
    const { doc, runId } = scene();
    const result = execute(doc, 'place_designed_support', GOAL(runId));
    const { support } = result.data as Placed;
    const pipeUnderside = 3000 - 114.3 / 2;
    expect(support.members.map((member) => [member.name, member.role])).toEqual([
      ['post-1', 'post'],
      ['post-2', 'post'],
      ['beam', 'beam'],
    ]);
    expect(support.members[0]?.lengthMm).toBeCloseTo(pipeUnderside - 190, 3);
    expect(support.members[2]?.lengthMm).toBeCloseTo(2000, 6);
    expect(support.spanM).toBeCloseTo(5, 6);
    expect(support.momentNm).toBeCloseTo((support.loadN * 2000) / 4 / 1000, 6);
    expect(support.stressMpa).toBeCloseTo((support.loadN * 500) / 389000, 6);
    expect(support.deflectionMm).toBeCloseTo((support.loadN * 2000 ** 3) / (48 * 210000 * 3.69e7), 9);
    expect(result.affected).toEqual([support.id, `${support.id}/body`]);
    expect(result.document.entities[`${support.id}/body`]).toBeDefined();
    expect(getSupports(result.document).designedOrder).toEqual([support.id]);
    expect(supportsErrors(result.document.systems?.supports)).toEqual([]);
  });

  it('builds a T post (pipe off the post) and a cantilever with M = P x reach', () => {
    const { doc, runId } = scene();
    const t = data<Placed>(doc, 'place_designed_support', { ...GOAL(runId), frame: 't_post', widthMm: 1000, eccentricityMm: 200 }).support;
    expect(t.members.map((member) => member.role)).toEqual(['post', 'beam']);
    expect(t.momentNm).toBeCloseTo((t.loadN * 200) / 1000, 6);
    const arm = data<Placed>(doc, 'place_designed_support', {
      runId,
      alongMm: 5000,
      frame: 'cantilever',
      section: 'HEA200',
      armMm: 600,
      side: 'right',
      base: { kind: 'elevation', elevationMm: 0 },
    }).support;
    expect(arm.members.map((member) => member.role)).toEqual(['post', 'arm']);
    expect(arm.members[1]?.lengthMm).toBeCloseTo(600, 6);
    expect(arm.momentNm).toBeCloseTo((arm.loadN * 600) / 1000, 6);
    const [E, I] = [210000, 3.69e7];
    const postMm = arm.members[0]?.lengthMm as number;
    expect(arm.deflectionMm).toBeCloseTo((arm.loadN * 600 ** 3) / (3 * E * I) + (arm.loadN * 600 ** 2 * (postMm + 190 / 2)) / (E * I), 9);
    expect(t.deflectionMm).toBeCloseTo(
      (t.loadN * 200 ** 3) / (3 * E * I) + (t.loadN * 200 ** 2 * ((t.members[0]?.lengthMm as number) + 190 / 2)) / (E * I),
      9,
    );
  });

  it('re-derives with the pipe: an insulation change shortens the posts and moves the body', () => {
    const { doc, runId } = scene();
    const placed = apply(doc, 'place_designed_support', GOAL(runId));
    const id = getSupports(placed).designedOrder[0] as string;
    const before = JSON.stringify(placed.entities[`${id}/body`]);
    const line = Object.values(placed.plant?.piping?.lines ?? {})[0]?.id as string;
    const insulated = apply(placed, 'update_pipeline', { lineId: line, designTempC: 90, insulation: { code: 'H', thickness: 'fromSpec' } });
    expect(JSON.stringify(insulated.entities[`${id}/body`])).not.toBe(before);
    const rows = data<{ designed: Array<{ loadN: number | null; note?: string }> }>(insulated, 'support_loads', {
      source: 'weight',
      contents: 'water',
    });
    expect(rows.designed[0]?.loadN).toBeNull();
    expect(
      data<{ designed: Array<{ loadN: number | null }> }>(insulated, 'support_loads', {
        source: 'weight',
        contents: 'water',
        insulationDensityKgM3: 100,
      }).designed[0]?.loadN,
    ).toBeGreaterThan(0);
  });

  it('reports loads, checks (overstress, deflection, missing section data), BOM, drawing and clash bodies', () => {
    const { doc, runId } = scene();
    const placed = apply(doc, 'place_designed_support', GOAL(runId));
    const id = getSupports(placed).designedOrder[0] as string;
    const loads = data<{ designed: Array<{ id: string; type: string; spanM: number }> }>(placed, 'support_loads', {
      source: 'weight',
      contents: 'water',
    });
    expect(loads.designed[0]).toMatchObject({ id, type: 'designed', spanM: 5 });
    expect(data<{ findings: unknown[] }>(placed, 'check_supports', {}).findings).toEqual([]);
    const weak = apply(doc, 'place_designed_support', { ...GOAL(runId), section: 'MQ-41-L', widthMm: 6000 });
    const codes = data<{ findings: Array<{ code: string }> }>(weak, 'check_supports', {}).findings.map((finding) => finding.code);
    expect(codes).toContain('HSP_DESIGNED_OVERSTRESS');
    expect(codes).toContain('HSP_DESIGNED_DEFLECTION');
    const bare = apply(doc, 'place_designed_support', { ...GOAL(runId), section: 'P1000-SI' });
    expect(data<{ findings: Array<{ code: string }> }>(bare, 'check_supports', {}).findings.map((finding) => finding.code)).toContain(
      'HSP_DESIGNED_SECTION_MISSING',
    );
    const bom = data<{ rows: Array<Record<string, unknown>>; totals: Array<{ component: string; count: number }> }>(
      placed,
      'support_bom',
      {},
    );
    const row = bom.rows.find((entry) => entry['type'] === 'designed') as {
      items: Array<{ lengthMm: number; massKg: number }>;
      totalMassKg: number;
    };
    expect(row.items).toHaveLength(3);
    expect(row.totalMassKg).toBeCloseTo(
      row.items.reduce((sum, item) => sum + item.massKg, 0),
      9,
    );
    expect(bom.totals.find((entry) => entry.component === 'HEA200 (member)')?.count).toBe(3);
    const sheets = data<{ sheets: Array<{ content: string; mark: string }>; skipped: unknown[] }>(placed, 'export_support_drawing', {
      supportId: 'DS-0001',
    });
    expect(sheets.sheets).toHaveLength(1);
    expect(sheets.sheets[0]?.content).toContain('DESIGNED SUPPORT DS-0001');
    expect(data<{ sheets: unknown[] }>(placed, 'export_support_drawing', { line: runId }).sheets).toHaveLength(1);
    const bodies = supportClashBodies(placed);
    expect(bodies.filter((body) => body.group === id).map((body) => body.id)).toEqual([`${id}/post-1`, `${id}/post-2`, `${id}/beam`]);
  });

  it('is pure and refuses bad input, and remove_designed_support releases the body', () => {
    const { doc, runId } = scene();
    const before = JSON.stringify(doc);
    execute(doc, 'place_designed_support', GOAL(runId));
    expect(JSON.stringify(doc)).toBe(before);
    const refuse = (params: Record<string, unknown>, code: string, source: CadDocument = doc): void =>
      void expectRefusal(source, 'place_designed_support', params, code);
    refuse({ ...GOAL(runId), runId: 'nope' }, 'HSP_LINE_UNKNOWN');
    refuse({ ...GOAL(runId), alongMm: 99999 }, 'HSP_LINE_UNKNOWN');
    refuse({ ...GOAL(runId), section: 'NOPE' }, 'HSP_DESIGNED_SECTION');
    refuse({ ...GOAL(runId), widthMm: undefined }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), armMm: 100 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), eccentricityMm: 5 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), frame: 't_post', widthMm: 100, eccentricityMm: 500 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), frame: 'cantilever', widthMm: undefined }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), frame: 'cantilever', widthMm: undefined, armMm: 300, eccentricityMm: 1 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...GOAL(runId), base: { kind: 'elevation', elevationMm: 5000 } }, 'HSP_REFERENCE_SIDE');
    refuse({ ...GOAL(runId), base: { kind: 'plane', plane: 'NOPE' } }, 'HSP_REFERENCE_UNKNOWN');
    refuse(GOAL(runId), 'HSP_UNITS_UNSUPPORTED', { ...doc, units: 'm' });
    const placed = apply(doc, 'place_designed_support', GOAL(runId));
    const id = getSupports(placed).designedOrder[0] as string;
    expectRefusal(placed, 'remove_designed_support', { supportId: 'NOPE' }, 'HSP_SUPPORT_UNKNOWN');
    const removed = execute(placed, 'remove_designed_support', { supportId: 'DS-0001' });
    expect(removed.document.entities[`${id}/body`]).toBeUndefined();
    expect(getSupports(removed.document).designedOrder).toEqual([]);
    expect(removed.affected).toContain(id);
  });

  it('rejects malformed designed records at load', () => {
    const { doc, runId } = scene();
    const placed = apply(doc, 'place_designed_support', GOAL(runId));
    const slice = placed.systems?.supports as unknown as Record<string, unknown>;
    const id = getSupports(placed).designedOrder[0] as string;
    const record = getSupports(placed).designed[id] as unknown as Record<string, unknown>;
    const withRecord = (change: Record<string, unknown>): string[] =>
      supportsErrors({ ...slice, designed: { [id]: { ...record, ...change } }, designedOrder: [id] });
    expect(withRecord({})).toEqual([]);
    expect(withRecord({ widthMm: undefined }).join()).toContain('needs widthMm');
    expect(withRecord({ id: 'x' }).length).toBeGreaterThan(0);
    expect(withRecord({ armMm: 5 }).join()).toContain('for a cantilever');
    expect(withRecord({ frame: 'cantilever', widthMm: undefined, armMm: 5, eccentricityMm: 1 }).join()).toContain('not for a cantilever');
    expect(withRecord({ frame: 'cantilever', widthMm: undefined }).join()).toContain('needs armMm');
    expect(withRecord({ eccentricityMm: 3 }).join()).toContain('only a T post');
    expect(withRecord({ widthMm: -1 }).length).toBeGreaterThan(0);
    expect(withRecord({ alongMm: 2e9 }).length).toBeGreaterThan(0);
    const second = { ...record, id: 'hdsg-77.1' };
    expect(
      supportsErrors({ ...slice, designed: { [id]: record, 'hdsg-77.1': second }, designedOrder: [id, 'hdsg-77.1'] }).join(),
    ).toContain('used twice');
    expect(supportsErrors({ ...slice, designed: { [id]: record }, designedOrder: [] }).join()).toContain('is missing');
  });
});
