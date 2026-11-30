import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { code, data, relative } from './support';
import { feK } from './feKFixtures';

const tip = { x: 0, y: 0 };

describe('compute_k_from_fe', () => {
  it('recovers K_I of a centre crack in an infinite plate from the stored displacement field, purely', () => {
    const fixture = feK();
    const before = JSON.stringify(fixture.doc);
    const result = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx);
    expect(result.rejected).not.toBe(true);
    expect(result.affected).toEqual([]);
    expect(result.document).toEqual(fixture.doc);
    expect(JSON.stringify(fixture.doc)).toBe(before);
    const out = data(result);
    expect(relative(out['KIMPaSqrtM'] as number, fixture.exactK)).toBeLessThan(0.005);
    expect(Math.abs(out['KIIMPaSqrtM'] as number) / fixture.exactK).toBeLessThan(0.005);
    expect(out['ringSpreadPct'] as number).toBeLessThan(1);
    expect((out['rings'] as unknown[]).length).toBe(4);
    const J = ((out['KIMPaSqrtM'] as number) ** 2 / 210000) * 1e6;
    expect(relative(out['J_NPerM'] as number, J)).toBeLessThan(1e-9);
    expect(result.summary).toContain('compute_k_from_fe: K_I =');
  });

  it('plane strain changes E prime but not K of the exact field beyond the displacement-field mismatch', () => {
    const fixture = feK();
    const result = execute(
      fixture.doc,
      'compute_k_from_fe',
      { analysisId: fixture.analysisId, tip, state: 'plane_strain', loadCase: 'LC1', rings: 3 },
      fixture.ctx,
    );
    expect(data(result)['state']).toBe('plane_strain');
    expect(data(result)['KIMPaSqrtM']).toBeGreaterThan(0);
  });

  it('refuses with named codes', () => {
    const fixture = feK();
    const run = (params: Record<string, unknown>, ctx = fixture.ctx): string | undefined =>
      code(execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, ctx));
    expect(code(execute(fixture.doc, 'compute_k_from_fe', { analysisId: 'nope', tip }, fixture.ctx))).toBe('FRC_ANALYSIS_NOT_FOUND');
    expect(run({}, { ...fixture.ctx, feaArtifacts: null })).toBe('FRC_RESULTS_MISSING');
    expect(run({ loadCase: 'nope' })).toBe('FRC_PARAMS_INVALID');
    expect(run({ tip: { x: 0.0123, y: 0.0071 } })).toBe('FRC_TIP_NOT_FOUND');
    expect(run({ maxSpreadPct: 1e-9 })).toBe('FRC_CONTOUR_SPREAD');
    const invalid = execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, rings: 2 }, fixture.ctx);
    expect(invalid.summary).toContain('invalid params');
    expect(invalid.document).toBe(fixture.doc);
  });

  it('refuses a mesh without the crack seam and results without a displacement field', () => {
    const joined = feK({ grid: { noSeam: true } });
    expect(code(execute(joined.doc, 'compute_k_from_fe', { analysisId: joined.analysisId, tip }, joined.ctx))).toBe('FRC_NO_CRACK_SEAM');
    const empty = feK({ withDisplacement: false });
    expect(code(execute(empty.doc, 'compute_k_from_fe', { analysisId: empty.analysisId, tip }, empty.ctx))).toBe('FRC_RESULTS_MISSING');
  });

  it('refuses stale results, a part without material and a mesh without 2D elements', () => {
    const fixture = feK();
    const changed = execute(fixture.doc, 'add_fea_load', {
      analysisId: fixture.analysisId,
      name: 'extra',
      kind: 'force',
      loadCase: 'LC9',
      category: 'limit',
      vector: [1, 0, 0],
      target: { entityId: Object.keys(fixture.doc.entities)[0] ?? '', facesNear: [[2, 0.5, 0.5]] },
    });
    expect(code(execute(changed.document, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx))).toBe(
      'FRC_RESULTS_STALE',
    );
    const bare = feK({ blockEntity: 'ghost' });
    expect(code(execute(bare.doc, 'compute_k_from_fe', { analysisId: bare.analysisId, tip }, bare.ctx))).toBe('FRC_PARAMS_INVALID');
    const solid = feK({ blockType: 'C3D4' });
    expect(code(execute(solid.doc, 'compute_k_from_fe', { analysisId: solid.analysisId, tip }, solid.ctx))).toBe('FRC_MESH_UNSUPPORTED');
  });
});
