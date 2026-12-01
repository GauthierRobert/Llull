/** Valve-mode fields of add_hydraulic_cylinder (PHY-23 DRV-V1, 13.44): stored, refused when invalid, purity, persistence, hostile files. */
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

type Dynamics = Record<string, Record<string, Record<string, unknown>>>;
/** Problems the loader names after `mutate` edits the stored cylinder of a saved document built with `extra`. */
function problemsAfter(extra: Record<string, unknown>, mutate: (cylinder: Record<string, unknown>) => void): string {
  const text = serializeDocument(execute(base(), 'add_hydraulic_cylinder', params(extra)).document);
  const dynamics = (JSON.parse(text) as { document: { dynamics: Dynamics } }).document.dynamics;
  mutate(dynamics['hydraulicCylinders']?.['hc'] ?? {});
  return dynamicsProblems(dynamics).join(' | ');
}

describe('leakageLpmPerMPa', () => {
  it('is stored, pure, absent by default and survives a save and load', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ leakageLpmPerMPa: 0.4 }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    expect(dynamicsOf(result.document).hydraulicCylinders?.['hc']?.leakageLpmPerMPa).toBe(0.4);
    expect(dynamicsOf(deserializeDocument(serializeDocument(result.document))).hydraulicCylinders?.['hc']?.leakageLpmPerMPa).toBe(0.4);
    const plain = execute(doc, 'add_hydraulic_cylinder', params());
    expect(dynamicsOf(plain.document).hydraulicCylinders?.['hc']).not.toHaveProperty('leakageLpmPerMPa');
  });

  it('a negative or non-finite value is refused as invalid params and a hostile file is named', () => {
    const doc = base();
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, '1']) {
      const result = execute(doc, 'add_hydraulic_cylinder', params({ leakageLpmPerMPa: value }));
      expect(result.summary).toMatch(/rejected: invalid params/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    for (const bad of [-1, null, 'x'])
      expect(problemsAfter({ leakageLpmPerMPa: 1 }, (c) => void (c['leakageLpmPerMPa'] = bad))).toMatch(
        /hydraulicCylinders\['hc'\]: leakageLpmPerMPa must be a finite number >= 0/,
      );
    expect(problemsAfter({ leakageLpmPerMPa: 1 }, () => undefined)).toBe('');
  });
});

describe('reliefValve', () => {
  const relief = { crackingPressurePa: 1.2e7, flowLpmPerMPa: 5 };

  it('is stored, pure, absent by default and survives a save and load', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ reliefValve: relief }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    expect(dynamicsOf(result.document).hydraulicCylinders?.['hc']?.reliefValve).toEqual(relief);
    expect(dynamicsOf(deserializeDocument(serializeDocument(result.document))).hydraulicCylinders?.['hc']?.reliefValve).toEqual(relief);
    expect(dynamicsOf(execute(doc, 'add_hydraulic_cylinder', params()).document).hydraulicCylinders?.['hc']).not.toHaveProperty(
      'reliefValve',
    );
  });

  it('a non-positive or missing field is refused as invalid params and a hostile file is named', () => {
    const doc = base();
    for (const bad of [
      { crackingPressurePa: 0, flowLpmPerMPa: 5 },
      { crackingPressurePa: 1e7, flowLpmPerMPa: -1 },
      { crackingPressurePa: 1e7 },
    ]) {
      const result = execute(doc, 'add_hydraulic_cylinder', params({ reliefValve: bad }));
      expect(result.summary).toMatch(/rejected: invalid params/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    for (const bad of [
      { crackingPressurePa: 0, flowLpmPerMPa: 5 },
      { crackingPressurePa: 1e7, flowLpmPerMPa: Number.NaN },
      { crackingPressurePa: 1e7 },
      3,
      null,
    ])
      expect(problemsAfter({ reliefValve: relief }, (c) => void (c['reliefValve'] = bad))).toMatch(
        /hydraulicCylinders\['hc'\]: reliefValve must be \{ crackingPressurePa > 0, flowLpmPerMPa > 0 \}/,
      );
    expect(problemsAfter({ reliefValve: relief }, () => undefined)).toBe('');
  });
});

describe('circuit and returnDeadVolumeCm3', () => {
  it('are stored, pure, absent by default and survive a save and load', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'add_hydraulic_cylinder', params({ circuit: 'meter_out', returnDeadVolumeCm3: 80 }));
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.affected).toEqual(['hc']);
    const stored = (document: CadDocument): Record<string, unknown> => ({ ...dynamicsOf(document).hydraulicCylinders?.['hc'] });
    expect(stored(result.document)).toMatchObject({ circuit: 'meter_out', returnDeadVolumeCm3: 80 });
    expect(stored(deserializeDocument(serializeDocument(result.document)))).toMatchObject({
      circuit: 'meter_out',
      returnDeadVolumeCm3: 80,
    });
    const plain = stored(execute(doc, 'add_hydraulic_cylinder', params()).document);
    expect(plain).not.toHaveProperty('circuit');
    expect(plain).not.toHaveProperty('returnDeadVolumeCm3');
  });

  it('an unknown circuit or a non-positive volume is refused as invalid params and a hostile file is named', () => {
    const doc = base();
    for (const extra of [{ circuit: 'meter_sideways' }, { returnDeadVolumeCm3: 0 }, { returnDeadVolumeCm3: -3 }]) {
      const result = execute(doc, 'add_hydraulic_cylinder', params(extra));
      expect(result.summary).toMatch(/rejected: invalid params/);
      expect(result.document).toBe(doc);
      expect(result.affected).toEqual([]);
    }
    const mutated = (key: string, value: unknown): string =>
      problemsAfter({ circuit: 'meter_out', returnDeadVolumeCm3: 80 }, (c) => void (c[key] = value));
    expect(mutated('circuit', 'regen')).toMatch(/circuit must be 'meter_in', 'meter_out' or 'regenerative'/);
    expect(mutated('returnDeadVolumeCm3', 0)).toMatch(/returnDeadVolumeCm3 must be a finite number > 0/);
    expect(mutated('returnDeadVolumeCm3', null)).toMatch(/returnDeadVolumeCm3 must be a finite number > 0/);
    expect(mutated('circuit', 'meter_in')).toBe('');
  });
});

describe('the regenerative circuit', () => {
  it('is stored for an extending cylinder and refused with HYD_MODE_INVALID for a retracting one', () => {
    const doc = base();
    const stored = execute(doc, 'add_hydraulic_cylinder', params({ circuit: 'regenerative', returnDeadVolumeCm3: 80 }));
    expect(dynamicsOf(stored.document).hydraulicCylinders?.['hc']?.circuit).toBe('regenerative');
    const refused = execute(
      doc,
      'add_hydraulic_cylinder',
      params({ circuit: 'regenerative', returnDeadVolumeCm3: 80, direction: 'retract' }),
    );
    expect(refused.summary).toMatch(/HYD_MODE_INVALID.*extends only/);
    expect(refused.document).toBe(doc);
    expect(refused.affected).toEqual([]);
  });

  it('a hostile file with a regenerative retracting cylinder or an unknown circuit is named', () => {
    expect(problemsAfter({ circuit: 'regenerative', returnDeadVolumeCm3: 80 }, (c) => void (c['direction'] = 'retract'))).toMatch(
      /circuit 'regenerative' needs direction 'extend'/,
    );
    expect(problemsAfter({ circuit: 'regenerative', returnDeadVolumeCm3: 80 }, () => undefined)).toBe('');
  });
});

describe('returnDeadVolumeCm3 has no default', () => {
  it.each(['meter_out', 'regenerative'] as const)('%s without it is refused with HYD_MODE_INVALID and the remedy', (circuit) => {
    const doc = base();
    const result = execute(doc, 'add_hydraulic_cylinder', params({ circuit }));
    expect(result.summary).toMatch(/HYD_MODE_INVALID.*needs returnDeadVolumeCm3/);
    expect(JSON.stringify(result.error)).toMatch(/Give returnDeadVolumeCm3/);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
  });

  it('meter_in does not need it, and a file that drops it from a meter_out or regenerative cylinder is named', () => {
    expect(execute(base(), 'add_hydraulic_cylinder', params({ circuit: 'meter_in' })).affected).toEqual(['hc']);
    for (const circuit of ['meter_out', 'regenerative'])
      expect(problemsAfter({ circuit, returnDeadVolumeCm3: 80 }, (c) => void delete c['returnDeadVolumeCm3'])).toMatch(
        new RegExp(`circuit '${circuit}' needs returnDeadVolumeCm3`),
      );
  });

  it('the run refuses a document whose cylinder lacks it (HYD_MODE_INVALID), without a fallback volume', () => {
    const doc = execute(base(), 'add_hydraulic_cylinder', params({ circuit: 'meter_out', returnDeadVolumeCm3: 80 })).document;
    const dynamics = dynamicsOf(doc);
    const cylinder = { ...dynamics.hydraulicCylinders?.['hc'] } as Record<string, unknown>;
    delete cylinder['returnDeadVolumeCm3'];
    const built = buildHydraulics({ ...dynamics, hydraulicCylinders: { hc: cylinder } } as unknown as DynamicsModel, {
      timestep: 1e-4,
      inertiaOf: () => 100,
      signOf: () => 1,
      auxOffset: 0,
    });
    expect(built).toMatchObject({ code: 'HYD_MODE_INVALID' });
  });
});
