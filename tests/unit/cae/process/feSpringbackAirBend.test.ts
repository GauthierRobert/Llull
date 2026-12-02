/** fe_springback_report closedForm.airBend: direction of the fibre, hardening, near-elastic warning, straight FE release, failed closed-form fit. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { fibreNodes } from '@cae/process/feSpringback';
import { airBendFromFits } from '@cae/process/feSpringbackAirBend';
import { bentStrip, type BentStrip } from './feSpringbackFixture';

const SOURCE = 'test input (not a material claim)';
const MATERIAL = {
  thickness_mm: 1,
  E: { value: 210, unit: 'GPa', source: SOURCE },
  yield: { value: 250, unit: 'MPa', source: SOURCE },
  stressState: 'uniaxial',
};
const AIR = { punchToSupport_mm: 30, fibreStartFromPunch_mm: 0 };
const FORWARD = { from: [0, 0.5, 0], to: [2, 0.5, 0], tolerance: 1e-6 };
const SWAPPED = { from: [2, 0.5, 0], to: [0, 0.5, 0], tolerance: 1e-6 };

interface Data {
  readonly closedFormAirBend: Record<string, number | string | null>;
  readonly items: { readonly code: string; readonly message: string }[];
}

const ask = (strip: BentStrip, fibre: Record<string, unknown>, closedForm: Record<string, unknown>): Data => {
  const result = execute(
    strip.doc,
    'fe_springback_report',
    { analysisId: strip.analysisId, formStep: strip.formStep, releaseStep: strip.releaseStep, fibre, closedForm },
    strip.ctx,
  );
  expect(result.rejected, result.summary).not.toBe(true);
  return result.data as unknown as Data;
};

describe('closedForm.airBend', () => {
  it('offsets run away from fibre.from whatever the order of the nodes (here the swapped fibre, still starting at the punch line, gives the same result): a fibre given support -> punch is analysed as if the moment rose along it (documented, not detected)', () => {
    const strip = bentStrip({ formedRadius: 300, releasedRadius: 700 });
    const forward = ask(strip, FORWARD, { ...MATERIAL, airBend: AIR }).closedFormAirBend;
    const swapped = ask(strip, SWAPPED, { ...MATERIAL, airBend: AIR }).closedFormAirBend;
    expect(typeof forward['peakMoment']).toBe('number');
    expect(swapped['peakMoment']).toBe(forward['peakMoment']);
    expect(swapped['regime']).toBe(forward['regime']);
  });

  it('hardening: the unreachable message names the T/2 limit; EPP names the missing hardening', () => {
    const tight = bentStrip({ formedRadius: 0.4, releasedRadius: 0.5 });
    const epp = ask(tight, FORWARD, { ...MATERIAL, airBend: AIR });
    expect(epp.closedFormAirBend['regime']).toBe('unreachable');
    expect(epp.items.find((item) => item.code === 'PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE')?.message).toContain('tangentModulus');
    const hardening = ask(tight, FORWARD, { ...MATERIAL, tangentModulus: { value: 500, unit: 'MPa', source: SOURCE }, airBend: AIR });
    expect(hardening.closedFormAirBend['regime']).toBe('unreachable');
    expect(hardening.items.find((item) => item.code === 'PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE')?.message).toContain('T/2');
  });

  it('warns when the closed-form release is nearly straight and reports the curvature difference', () => {
    const strip = bentStrip({ formedRadius: 400, releasedRadius: 2000 });
    const data = ask(strip, FORWARD, { ...MATERIAL, airBend: AIR });
    expect(data.closedFormAirBend['regime']).toBe('plastic');
    expect(data.items.map((item) => item.code)).toContain('PRC_FE_SPRINGBACK_AIR_BEND_NEAR_ELASTIC');
    expect(typeof data.closedFormAirBend['curvatureDifference']).toBe('number');
  });

  it('a straight FE release leaves radiusDifference null and gives the curvature difference as minus the closed-form curvature', () => {
    const strip = bentStrip({ formedRadius: 300, releasedRadius: Number.POSITIVE_INFINITY });
    const air = ask(strip, FORWARD, { ...MATERIAL, airBend: AIR }).closedFormAirBend;
    expect(air['radiusDifference']).toBeNull();
    expect(air['curvatureDifference']).toBeCloseTo(-1 / (air['releasedRadius'] as number), 9);
  });

  it('a fibre whose nodes repeat has no strictly increasing offsets: INPUT_INVALID, not a number', () => {
    const strip = bentStrip({ formedRadius: 300, releasedRadius: 700 });
    const fibre = fibreNodes(strip.mesh, [0, 0.5, 0], [2, 0.5, 0], 1e-6);
    const repeated = { nodes: [fibre.nodes[0] ?? 0, ...fibre.nodes] };
    const arc = { centre: [0, 0, 0] as [number, number, number], radius: 300, residualRms: 0, angleRad: 0.01, points: 9 };
    const material = {
      E: { value: 210000, unit: 'MPa', source: SOURCE, defaulted: false },
      Y: { value: 250, unit: 'MPa', source: SOURCE, defaulted: false },
      nu: null,
      tangent: null,
      stressState: 'uniaxial' as const,
      unverified: false,
      unverifiedReasons: [],
    };
    const outcome = airBendFromFits(AIR, strip.mesh, repeated, 1, material, { formed: arc, released: { ...arc, radius: 700 }, mm: 1 });
    expect(outcome.refusal?.code).toBe('PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID');
  });

  it('a fibre outside the plastic zone has a straight closed-form release: released null, NEAR_ELASTIC, curvature difference still defined', () => {
    const strip = bentStrip({ formedRadius: 600, releasedRadius: 900 });
    const data = ask(strip, FORWARD, { ...MATERIAL, airBend: { ...AIR, fibreStartFromPunch_mm: 12 } });
    expect(data.closedFormAirBend['regime']).toBe('plastic');
    expect(data.closedFormAirBend['releasedRadius']).toBeNull();
    expect(data.closedFormAirBend['radiusDifference']).toBeNull();
    expect(data.closedFormAirBend['curvatureDifference']).toBeCloseTo(1 / 900, 9);
    expect(data.items.map((item) => item.code)).toContain('PRC_FE_SPRINGBACK_AIR_BEND_NEAR_ELASTIC');
  });
});
