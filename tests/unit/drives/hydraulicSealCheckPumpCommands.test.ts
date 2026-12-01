/** pistonSealLeakageLpmPerMPa, supplyCheckValve and pumpFlowLimitLpm of add_hydraulic_cylinder (PHY-23 DRV-V1, 13.51): stored, validated, refused per circuit, named in a hostile file. */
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

const fields = { pistonSealLeakageLpmPerMPa: 0.4, supplyCheckValve: { crackingPressurePa: 2e5 }, pumpFlowLimitLpm: 30 } as const;

describe.each(Object.entries(fields))('%s', (key, value) => {
  it('is stored, pure, absent by default and survives a save and load', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ [key]: value }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    expect(stored(result.document)[key]).toEqual(value);
    expect(stored(deserializeDocument(serializeDocument(result.document)))[key]).toEqual(value);
    expect(stored(execute(doc, 'add_hydraulic_cylinder', params()).document)).not.toHaveProperty(key);
  });

  it('an invalid value is refused as invalid params, a hostile file is named, the stored one is clean', () => {
    const doc = base();
    const bad: unknown[] =
      key === 'supplyCheckValve'
        ? [{ crackingPressurePa: -1 }, {}, 5]
        : key === 'pumpFlowLimitLpm'
          ? [0, -3, Number.NaN, '1']
          : [-1, Number.NaN, Number.POSITIVE_INFINITY, '1'];
    for (const wrong of bad) {
      const result = execute(doc, 'add_hydraulic_cylinder', params({ [key]: wrong }));
      expect(result.summary).toMatch(/rejected: invalid params/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    for (const wrong of [-1, null, 'x', { crackingPressurePa: -1 }, {}])
      expect(problemsAfter({ [key]: value }, (c) => void (c[key] = wrong))).toMatch(
        new RegExp(`hydraulicCylinders\\['hc'\\]: ${key} must be`),
      );
    expect(problemsAfter({ [key]: value }, () => undefined)).toBe('');
  });
});

describe('the circuits that cannot carry them', () => {
  it('a piston seal on a regenerative circuit is refused with HYD_MODE_INVALID and named in a file; zero is fine', () => {
    const doc = base();
    const result = execute(
      doc,
      'add_hydraulic_cylinder',
      params({ circuit: 'regenerative', returnDeadVolumeCm3: 80, pistonSealLeakageLpmPerMPa: 0.4 }),
    );
    expect(result.summary).toMatch(/HYD_MODE_INVALID.*no piston seal/);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(
      execute(doc, 'add_hydraulic_cylinder', params({ circuit: 'regenerative', returnDeadVolumeCm3: 80, pistonSealLeakageLpmPerMPa: 0 }))
        .affected,
    ).toEqual(['hc']);
    expect(problemsAfter({ circuit: 'regenerative', returnDeadVolumeCm3: 80 }, (c) => void (c['pistonSealLeakageLpmPerMPa'] = 1))).toMatch(
      /no piston seal between two chambers/,
    );
  });

  it.each(['supplyCheckValve', 'pumpFlowLimitLpm'] as const)(
    '%s on a meter_out circuit is refused with HYD_MODE_INVALID without inletCompressibility, and named in a file; meter_in, regenerative and meter_out with it take it',
    (key) => {
      const doc = base();
      const result = execute(doc, 'add_hydraulic_cylinder', params({ circuit: 'meter_out', returnDeadVolumeCm3: 80, [key]: fields[key] }));
      expect(result.summary).toMatch(/HYD_MODE_INVALID.*set inletCompressibility true/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
      expect(problemsAfter({ circuit: 'meter_out', returnDeadVolumeCm3: 80 }, (c) => void (c[key] = fields[key]))).toMatch(
        /need inletCompressibility true/,
      );
      expect(
        execute(
          doc,
          'add_hydraulic_cylinder',
          params({ circuit: 'meter_out', returnDeadVolumeCm3: 80, inletCompressibility: true, [key]: fields[key] }),
        ).affected,
      ).toEqual(['hc']);
      for (const circuit of ['meter_in', 'regenerative'])
        expect(execute(doc, 'add_hydraulic_cylinder', params({ circuit, returnDeadVolumeCm3: 80, [key]: fields[key] })).affected).toEqual([
          'hc',
        ]);
    },
  );

  it('the run refuses a document that carries them on the wrong circuit (HYD_MODE_INVALID)', () => {
    const doc = execute(base(), 'add_hydraulic_cylinder', params({ circuit: 'meter_out', returnDeadVolumeCm3: 80 })).document;
    const dynamics = dynamicsOf(doc);
    const context = { timestep: 1e-4, inertiaOf: () => 100, signOf: () => 1, auxOffset: 0 };
    for (const extra of [{ pumpFlowLimitLpm: 5 }, { supplyCheckValve: { crackingPressurePa: 0 } }]) {
      const built = buildHydraulics(
        { ...dynamics, hydraulicCylinders: { hc: { ...stored(doc), ...extra } } } as unknown as DynamicsModel,
        context,
      );
      expect(built).toMatchObject({ code: 'HYD_MODE_INVALID' });
    }
    const regenerative = execute(base(), 'add_hydraulic_cylinder', params({ circuit: 'regenerative', returnDeadVolumeCm3: 80 })).document;
    const seal = buildHydraulics(
      {
        ...dynamicsOf(regenerative),
        hydraulicCylinders: { hc: { ...stored(regenerative), pistonSealLeakageLpmPerMPa: 1 } },
      } as unknown as DynamicsModel,
      context,
    );
    expect(seal).toMatchObject({ code: 'HYD_MODE_INVALID' });
  });
});
