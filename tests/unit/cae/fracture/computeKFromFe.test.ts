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

  it('gives the same K and J in MPa sqrt(m) and N/m in every analysis unit system', () => {
    const reference = data(execute(feK().doc, 'compute_k_from_fe', { analysisId: feK().analysisId, tip }, feK().ctx));
    for (const unitSystem of ['N-m-kg-s', 'lbf-in-slinch-s'] as const) {
      const fixture = feK({ unitSystem });
      const out = data(execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip }, fixture.ctx));
      expect(relative(out['KIMPaSqrtM'] as number, reference['KIMPaSqrtM'] as number), unitSystem).toBeLessThan(1e-6);
      expect(relative(out['J_NPerM'] as number, reference['J_NPerM'] as number), unitSystem).toBeLessThan(1e-6);
      expect(out['material']).toEqual({ E: 210000, nu: 0.3, unit: 'MPa' });
    }
  });

  const run = (options: Parameters<typeof feK>[0], params: Record<string, unknown> = {}): ReturnType<typeof execute> => {
    const fixture = feK(options);
    return execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx);
  };
  const codes = (result: ReturnType<typeof execute>): string[] => (data(result)['items'] as { code: string }[]).map((entry) => entry.code);

  it('is plane stress and flags review; a plain analysis has no items', () => {
    const plain = feK();
    const out = data(execute(plain.doc, 'compute_k_from_fe', { analysisId: plain.analysisId, tip, loadCase: 'LC1', rings: 3 }, plain.ctx));
    expect(out).toMatchObject({ state: 'plane_stress', reviewRequired: true, unverified: false, items: [] });
  });

  it('refuses a load or support node inside a ring used for K, naming the rings and suggesting fewer', () => {
    const near = run({ withLoad: true, loadRadius: 0.1 }, { rings: 5 });
    expect(code(near)).toBe('FRC_LOAD_IN_DOMAIN');
    expect(near.summary).toMatch(/ring\(s\) 2, 3, 4, 5/);
    expect(near.summary).toContain('enlarge');
    const far = run({ withLoad: true, loadRadius: 0.4 }, { rings: 4 });
    expect(code(far)).toBe('FRC_LOAD_IN_DOMAIN');
    expect(far.summary).toContain('rings = 3');
    const support = run({ supportRadius: 0.1 });
    expect(code(support)).toBe('FRC_LOAD_IN_DOMAIN');
    expect(support.summary).toContain('support');
  });

  it('does not flag loads and supports outside every ring used for K, but keeps unresolved loads unverified by name', () => {
    const outside = data(run({ withLoad: true, loadRadius: 0.7, supportRadius: 0.7 }, { rings: 4 }));
    expect(outside).toMatchObject({ items: [], unverified: false });
    const unresolved = run({ withLoad: true });
    expect(codes(unresolved)).toEqual(['FRC_LOAD_IN_DOMAIN_UNCHECKED']);
    expect((data(unresolved)['items'] as { message: string }[])[0]?.message).toContain("force load 'pull'");
    expect(data(unresolved)['unverified']).toBe(true);
    const other = run({ withLoad: true, otherCaseLoad: true });
    expect((data(other)['items'] as { message: string }[])[0]?.message).not.toContain('other');
    const body = run({ gravity: true });
    expect(codes(body)).toEqual(['FRC_LOAD_IN_DOMAIN_UNCHECKED']);
    expect((data(body)['items'] as { message: string }[])[0]?.message).toContain("gravity load 'weight'");
  });

  it('refuses what the thermal term cannot evaluate; accepts uniform-at-reference, no CTE and (now) a straining field', () => {
    expect(code(run({ thermal: 'unset' }))).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(code(run({ thermal: 'uniform', directionalCte: true, freeExpansion: true }))).toBeUndefined();
    expect(code(run({ thermal: 'uniform', noCteBasis: true }))).toBe('FRC_THERMAL_IN_DOMAIN');
    expect(code(run({ thermal: 'uniform', cteVariable: true, freeExpansion: true }))).toBeUndefined();
    expect(data(run({ thermal: 'reference' }))).toMatchObject({ items: [], unverified: false, thermal: null });
    expect(data(run({ thermal: 'uniform', noCte: true }))).toMatchObject({ items: [], unverified: false, thermal: null });
    expect(code(run({ thermal: 'uniform', freeExpansion: true }))).toBeUndefined();
    expect(code(run({ thermal: 'expression', freeExpansion: true }))).toBeUndefined();
  });

  it('refuses analysis types other than linear static, naming the type', () => {
    const modal = run({ analysisType: 'modal' });
    expect(code(modal)).toBe('FRC_ANALYSIS_TYPE_UNSUPPORTED');
    expect(modal.summary).toContain("'modal'");
    expect(code(run({ analysisType: 'nonlinear_static', plastic: true }))).toBe('FRC_ANALYSIS_TYPE_UNSUPPORTED');
    expect(code(run({ analysisType: 'nonlinear_static', nlgeom: true }))).toBe('FRC_ANALYSIS_TYPE_UNSUPPORTED');
    expect(code(run({ analysisType: 'nonlinear_static' }))).toBeUndefined();
  });

  it('refuses a ring across parts of different thickness', () => {
    expect(code(run({ twoBlocks: true, ghostThickness: true }))).toBe('FRC_THICKNESS_VARIES');
  });

  it('refuses a ring that reaches the mesh boundary, a domain across materials and a non-planar mesh', () => {
    const run = (fixture: ReturnType<typeof feK>, params: Record<string, unknown> = {}): string | undefined =>
      code(execute(fixture.doc, 'compute_k_from_fe', { analysisId: fixture.analysisId, tip, ...params }, fixture.ctx));
    expect(run(feK(), { rings: 12 })).toBe('FRC_RING_OUTSIDE_MESH');
    expect(run(feK({ twoBlocks: true }))).toBe('FRC_MULTI_MATERIAL_DOMAIN');
    expect(run(feK({ tiltZ: 0.01 }))).toBe('FRC_MESH_UNSUPPORTED');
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
