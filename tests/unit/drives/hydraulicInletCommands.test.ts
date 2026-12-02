/** inletCompressibility and inletOrificeAreaMm2 of add_hydraulic_cylinder (PHY-23 DRV-V1, 13.53): stored, validated, refused off meter_out, named in a hostile file, in the step limit. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { dynamicsProblems } from '@core/commands/persistence/dynamicsValidation';
import type { CadDocument } from '@core/model/types';
import type { DynamicsModel } from '@core/model/dynamics';
import { dynamicsOf } from '@dynamics/commands/bodies';
import { buildHydraulics } from '@dynamics/sim/hydraulic/block';
import { noGravity, runSteps, slider } from './fixtures';

const params = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  joint: 'j_p',
  boreMm: 50,
  rodDiameterMm: 22,
  strokeMm: 200,
  initialExtensionMm: 20,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: 1e7,
  orificeAreaMm2: 2,
  dischargeCoefficient: 0.62,
  oilDensityKgM3: 850,
  bulkModulusPa: 1.2e9,
  deadVolumeCm3: 300,
  opening: 0.5,
  circuit: 'meter_out',
  returnDeadVolumeCm3: 80,
  source: { name: 'test sheet', grade: 'B' },
  id: 'hc',
  ...extra,
});
const base = (): CadDocument => runSteps([...slider('p', 10), noGravity]).doc;
const stored = (doc: CadDocument): Record<string, unknown> => ({ ...dynamicsOf(doc).hydraulicCylinders?.['hc'] });

type Dynamics = Record<string, Record<string, Record<string, unknown>>>;
function problemsAfter(extra: Record<string, unknown>, mutate: (cylinder: Record<string, unknown>) => void): string {
  const text = serializeDocument(execute(base(), 'add_hydraulic_cylinder', params(extra)).document);
  const dynamics = (JSON.parse(text) as { document: { dynamics: Dynamics } }).document.dynamics;
  mutate(dynamics['hydraulicCylinders']?.['hc'] ?? {});
  return dynamicsProblems(dynamics).join(' | ');
}
const context = { timestep: 1e-4, inertiaOf: () => 100, signOf: () => 1, auxOffset: 0 };
const buildWith = (extra: Record<string, unknown>, cylinder: Record<string, unknown> = {}): unknown => {
  const doc = execute(base(), 'add_hydraulic_cylinder', params(extra)).document;
  return buildHydraulics(
    { ...dynamicsOf(doc), hydraulicCylinders: { hc: { ...stored(doc), ...cylinder } } } as unknown as DynamicsModel,
    context,
  );
};

describe('inletCompressibility', () => {
  it('is stored, pure, absent by default (false is not stored) and survives a save and load', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ inletCompressibility: true, inletOrificeAreaMm2: 40 }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    expect(stored(result.document)).toMatchObject({ inletCompressibility: true, inletOrificeAreaMm2: 40 });
    expect(stored(deserializeDocument(serializeDocument(result.document)))).toMatchObject({
      inletCompressibility: true,
      inletOrificeAreaMm2: 40,
    });
    expect(stored(execute(doc, 'add_hydraulic_cylinder', params()).document)).not.toHaveProperty('inletCompressibility');
    expect(stored(execute(doc, 'add_hydraulic_cylinder', params({ inletCompressibility: false })).document)).not.toHaveProperty(
      'inletCompressibility',
    );
  });

  it('an invalid value is refused as invalid params, a hostile file is named', () => {
    const doc = base();
    for (const bad of [
      { inletCompressibility: 'yes' },
      { inletCompressibility: true, inletOrificeAreaMm2: 0 },
      { inletCompressibility: true, inletOrificeAreaMm2: -3 },
    ]) {
      const result = execute(doc, 'add_hydraulic_cylinder', params(bad));
      expect(result.summary).toMatch(/rejected: invalid params/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    const on = { inletCompressibility: true, inletOrificeAreaMm2: 40 };
    expect(problemsAfter(on, () => undefined)).toBe('');
    expect(problemsAfter(on, (c) => void (c['inletCompressibility'] = 'yes'))).toMatch(/inletCompressibility must be a boolean/);
    expect(problemsAfter(on, (c) => void (c['inletOrificeAreaMm2'] = 0))).toMatch(/inletOrificeAreaMm2 must be a finite number > 0/);
    expect(problemsAfter(on, (c) => void (c['circuit'] = 'meter_in'))).toMatch(/inletCompressibility needs circuit 'meter_out'/);
    expect(problemsAfter(on, (c) => void (c['inletCompressibility'] = false))).toMatch(
      /inletOrificeAreaMm2 needs inletCompressibility true/,
    );
  });

  it.each([{ circuit: 'meter_in' }, { circuit: undefined }, { circuit: 'regenerative' }])(
    'is refused on circuit $circuit with HYD_MODE_INVALID (the orifice alone too, and without the field on meter_out)',
    ({ circuit }) => {
      const doc = base();
      for (const extra of [{ inletCompressibility: true }, { inletOrificeAreaMm2: 5 }]) {
        const result = execute(doc, 'add_hydraulic_cylinder', params({ ...extra, circuit, returnDeadVolumeCm3: 80 }));
        expect(result.summary).toMatch(/HYD_MODE_INVALID.*feeding chamber of a meter_out cylinder/);
        expect(result.document).toBe(doc);
        expect(result.affected).toEqual([]);
      }
    },
  );

  it('the orifice without the field on meter_out is refused', () => {
    const doc = base();
    const result = execute(doc, 'add_hydraulic_cylinder', params({ inletOrificeAreaMm2: 5 }));
    expect(result.summary).toMatch(/HYD_MODE_INVALID.*set inletCompressibility true/);
    expect(result.document).toBe(doc);
  });

  it('the run refuses the wrong circuits of a stored document (HYD_MODE_INVALID) and takes the right one', () => {
    expect(buildWith({ inletCompressibility: true }, { circuit: 'meter_in' })).toMatchObject({ code: 'HYD_MODE_INVALID' });
    expect(buildWith({ inletCompressibility: true }, { inletOrificeAreaMm2: 5, inletCompressibility: false })).toMatchObject({
      code: 'HYD_MODE_INVALID',
    });
    expect(buildWith({}, { inletOrificeAreaMm2: 5 })).toMatchObject({ code: 'HYD_MODE_INVALID' });
    expect(buildWith({}, { inletCompressibility: true, circuit: 'regenerative' })).toMatchObject({ code: 'HYD_MODE_INVALID' });
    expect(buildWith({ inletCompressibility: true })).toHaveProperty('runs');
    expect(buildWith({ inletCompressibility: true, pumpFlowLimitLpm: 5, supplyCheckValve: { crackingPressurePa: 0 } })).toHaveProperty(
      'runs',
    );
  });

  it('the step limit adds the feeding chamber to the hydraulic spring: omega² = beta (A_in² / V_in + A_out² / V_out) / m', () => {
    const area = (mm: number): number => (Math.PI * (mm / 1000) ** 2) / 4;
    const [aIn, aOut] = [area(50), area(50) - area(22)];
    const one = buildWith({}) as { runs: { omega: number }[] };
    const two = buildWith({ inletCompressibility: true }) as { runs: { omega: number }[] };
    expect(one.runs[0]?.omega).toBeCloseTo(Math.sqrt((1.2e9 * aOut * aOut) / (80e-6 * 100)), 6);
    expect(two.runs[0]?.omega).toBeCloseTo(Math.sqrt((1.2e9 * ((aIn * aIn) / 300e-6 + (aOut * aOut) / 80e-6)) / 100), 6);
    const fine = { ...context, timestep: 1e-3 };
    const doc = execute(base(), 'add_hydraulic_cylinder', params({ inletCompressibility: true })).document;
    const refused = buildHydraulics({ ...dynamicsOf(doc) } as unknown as DynamicsModel, fine);
    expect(refused).toMatchObject({ code: 'DRV_STEP_TOO_COARSE' });
    expect(JSON.stringify(refused)).toMatch(/returnDeadVolumeCm3 or deadVolumeCm3/);
  });
});
