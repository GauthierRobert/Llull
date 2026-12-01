/** PHY-06 contact_field: status / pressure / slip of the slave faces as a paintable surface. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { blocks, frdContact, must, pairParams, solve, type Blocks } from './support';

/** [COPEN, CSLIP1, CSLIP2, CPRESS, CSHEAR1, CSHEAR2] */
const uniform = (pressure: number, shear: number): Record<number, number[]> =>
  Object.fromEntries([9, 10, 11, 12].map((node) => [node, [-1e-5, 0.03, 0.04, pressure, shear, 0]]));

function solved(frd: string): ReturnType<typeof solve> & { b: Blocks } {
  const b = blocks({ holdUpper: true });
  const added = must(b.doc, 'add_contact_pair', pairParams(b, { friction: { mu: 0.2 } }));
  return { ...solve(b, added.doc, [added.affected[1] ?? ''], frd), b };
}

const surfaceOf = (data: unknown): { values: number[]; positions: number[]; triangles: number } =>
  (data as { surface: { values: number[]; positions: number[]; triangles: number } }).surface;

describe('contact_field', () => {
  it('cstatus: sliding at mu p, one flat value per face, categories and counts, is pure', () => {
    const { doc, ctx, b } = solved(frdContact(1, 1, uniform(10, 2)));
    const before = structuredClone(doc);
    const result = execute(doc, 'contact_field', { analysisId: b.analysisId, field: 'cstatus' }, ctx);
    expect(result.error).toBeUndefined();
    expect(doc).toEqual(before);
    expect(result.affected).toEqual([]);
    const data = result.data as { counts: Record<string, number>; categories: { label: string }[]; levels: number[]; unit: string };
    expect(data.counts).toEqual({ open: 0, sticking: 0, sliding: 2 });
    expect(data.categories.map((entry) => entry.label)).toEqual(['open', 'sticking', 'sliding']);
    expect(data.levels).toEqual([-0.5, 0.5, 1.5, 2.5]);
    const surface = surfaceOf(result.data);
    expect(surface.triangles).toBe(2);
    expect(surface.values).toEqual([2, 2, 2, 2, 2, 2]);
    expect(surface.positions).toHaveLength(18);
    expect(surface.positions.filter((_, k) => k % 3 === 2).every((z) => z === 1)).toBe(true);
    expect(result.summary).toContain('not approved');
  });

  it('cstatus: sticking below the Coulomb limit and open where no pressure', () => {
    const sticking = solved(frdContact(1, 1, uniform(10, 1)));
    const a = execute(sticking.doc, 'contact_field', { analysisId: sticking.b.analysisId, field: 'cstatus' }, sticking.ctx);
    expect((a.data as { counts: Record<string, number> }).counts).toEqual({ open: 0, sticking: 2, sliding: 0 });
    const open = solved(frdContact(1, 1, uniform(0, 0)));
    const o = execute(open.doc, 'contact_field', { analysisId: open.b.analysisId, field: 'cstatus' }, open.ctx);
    expect((o.data as { counts: Record<string, number> }).counts).toEqual({ open: 2, sticking: 0, sliding: 0 });
  });

  it('cpress and cslip: nodal values with the analysis units and a 0..max colour range', () => {
    const { doc, ctx, b } = solved(frdContact(1, 1, uniform(10, 2)));
    const press = execute(doc, 'contact_field', { analysisId: b.analysisId, field: 'cpress' }, ctx);
    expect(surfaceOf(press.data).values).toEqual([10, 10, 10, 10, 10, 10]);
    expect(press.data).toMatchObject({ unit: 'MPa', max: { value: 10 }, min: { value: 10 }, categories: null });
    const slip = execute(doc, 'contact_field', { analysisId: b.analysisId, field: 'cslip' }, ctx);
    expect(surfaceOf(slip.data).values[0]).toBeCloseTo(0.05, 12);
    expect(slip.data).toMatchObject({ unit: 'mm' });
    expect((slip.data as { levels: number[] }).levels).toHaveLength(13);
  });

  it('refuses without pairs, with an unknown pair / step, unsolved, and with no CONTACT block', () => {
    const { doc, ctx, b } = solved(frdContact(1, 1, uniform(10, 2)));
    const run = (params: Record<string, unknown>, document = doc): ReturnType<typeof execute> =>
      execute(document, 'contact_field', { analysisId: b.analysisId, field: 'cpress', ...params }, ctx);
    expect(run({ pair: 'nope' }).summary).toContain('CNT_PAIR_NOT_FOUND');
    expect(run({ step: 'nope' }).summary).toContain('NLS_STEP_NOT_FOUND');
    expect(run({ pair: 'stack' }).error).toBeUndefined();
    expect(execute(b.doc, 'contact_field', { analysisId: b.analysisId, field: 'cpress' }).summary).toContain('CNT_PAIR_NOT_FOUND');
    const added = must(b.doc, 'add_contact_pair', pairParams(b));
    expect(execute(added.doc, 'contact_field', { analysisId: b.analysisId, field: 'cpress' }).summary).toContain('FEA_RESULTS_MISSING');
    expect(execute(doc, 'contact_field', { analysisId: 'nope', field: 'cpress' }, ctx).summary).toContain('FEA_ANALYSIS_NOT_FOUND');
    const noBlock = solved(frdContact(1, 1, uniform(10, 2), ['COPEN', 'CSLIP1']));
    expect(execute(noBlock.doc, 'contact_field', { analysisId: noBlock.b.analysisId, field: 'cpress' }, noBlock.ctx).summary).toContain(
      'CNT_CONTACT_RESULTS_MISSING',
    );
  });
});
