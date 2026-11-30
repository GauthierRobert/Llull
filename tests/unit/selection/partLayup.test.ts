import type { CompositesModel } from '@core/model/composites';
import { describe, expect, it } from 'vitest';
import { panel } from '../aero/composites/fixtures';
import { dataOf, run } from './fixtures';

interface Row {
  readonly material: string;
  readonly inputs: readonly { readonly property: string; readonly value: number; readonly provenance?: string }[];
  readonly warnings: readonly { readonly code: string }[];
}

const { doc: base, part } = panel();
const withDensity = ((): typeof base => {
  const model = base.composites as unknown as { materials: Record<string, object> };
  const composites = { ...model, materials: { ...model.materials, T300_5208: { ...model.materials['T300_5208'], density: 0.0016 } } };
  return { ...base, composites: composites as unknown as CompositesModel };
})();
const index = (layups: Record<string, unknown>, source = withDensity): ReturnType<typeof run> =>
  run(source, 'material_index', { materials: ['T300_5208'], indices: ['beam_stiffness'], layups });
const ex = (point: number[]): number => {
  const rows = dataOf(index({ T300_5208: { part, point } }))['results'] as Row[];
  return rows[0]?.inputs.find((input) => input.property === 'E')?.value ?? Number.NaN;
};

describe('layups read from a 06 composite part (FR-SEL-15)', () => {
  it('E is the in-plane Ex of the stack at the point, equal to the same stack given as a string, and differs between zones', () => {
    const viaPart = ex([50, 50, 0]);
    const listed = dataOf(index({ T300_5208: { laminate: '[45/-45/0/90]s' } }))['results'] as Row[];
    const viaString = listed[0]?.inputs.find((input) => input.property === 'E')?.value ?? Number.NaN;
    expect(viaPart).toBeGreaterThan(0);
    expect(Math.abs(viaPart - viaString)).toBeLessThan(1e-9);
    expect(ex([300, 200, 0])).not.toBe(viaPart);
    const rows = dataOf(index({ T300_5208: { part, point: [50, 50, 0] } }))['results'] as Row[];
    expect(rows[0]?.warnings.map((entry) => entry.code)).toContain('SEL_ANISOTROPIC');
  });

  it('a point off the part, an unknown part, and a layup naming nothing leave the candidate excluded', () => {
    for (const layup of [{ part, point: [-10, -10, 0] }, { part: 'nope', point: [0, 0, 0] }, {}]) {
      const result = index({ T300_5208: layup });
      expect(dataOf(result)['results']).toEqual([]);
      expect(dataOf(result)['excluded']).toHaveLength(1);
    }
  });

  it('names the plies of the stack in the provenance; at the pad edge Ex is stable over two runs and is neither the base stack nor the pad interior (ramp)', () => {
    const read = (): { e: number; provenance: string } => {
      const rows = dataOf(index({ T300_5208: { part, point: [200, 200, 0] } }))['results'] as Row[];
      const input = rows[0]?.inputs.find((entry) => entry.property === 'E');
      return { e: input?.value ?? Number.NaN, provenance: input?.provenance ?? '' };
    };
    const first = read();
    expect(read()).toEqual(first);
    expect(first.provenance).toMatch(/; plies ply-/);
    expect(first.e).toBeGreaterThan(0);
    expect(first.e).not.toBe(ex([50, 50, 0]));
    expect(first.e).not.toBe(ex([300, 200, 0]));
  });

  it('refuses a stack of another lamina than the candidate lamina (SEL_LAYUP_MATERIAL_MISMATCH)', () => {
    const model = withDensity.composites as unknown as { materials: Record<string, object> };
    const as4 = {
      ...withDensity,
      composites: { ...model, materials: { ...model.materials, AS4_3501_6: { ...model.materials['AS4_3501_6'], density: 0.0016 } } },
    };
    const result = run(as4 as unknown as typeof base, 'material_index', {
      materials: ['AS4_3501_6'],
      indices: ['beam_stiffness'],
      layups: { AS4_3501_6: { part, point: [50, 50, 0] } },
    });
    expect(dataOf(result)['results']).toEqual([]);
    expect(dataOf(result)['excluded']).toEqual([expect.objectContaining({ code: 'SEL_LAYUP_MATERIAL_MISMATCH' })]);
  });

  it('refuses a layup naming both forms, a part without a point, and a point without a part, each with its own reason', () => {
    const reasons = [
      { layup: { laminate: '[0/90]s', part, point: [50, 50, 0] }, text: /not both/ },
      { layup: { part }, text: /needs a point/ },
      { layup: { point: [50, 50, 0] }, text: /needs the composite part/ },
    ].map(({ layup, text }) => {
      const excluded = (dataOf(index({ T300_5208: layup }))['excluded'] as { code: string; reason: string }[])[0];
      expect(excluded?.code).toBe('SEL_LAYUP_REQUIRED');
      return text.test(excluded?.reason ?? '');
    });
    expect(reasons).toEqual([true, true, true]);
  });
});
