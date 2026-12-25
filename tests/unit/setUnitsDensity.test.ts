/** Audit C-03: a density is stored in g per (document unit)³, so `set_units` must restate it; the material stays the same material. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { resolveDensity } from '@core/geometry/resolveDensity';
import { apply, data } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';
import { AS4 } from './aero/composites/fixtures';

const kgPerM3 = (doc: CadDocument, name = 'alu'): number => {
  const resolved = resolveDensity(doc, name);
  if (resolved?.available !== true) throw new Error('no density');
  return resolved.kgPerM3;
};

function aluminiumBox(material: Record<string, unknown> = { density: 0.00278 }): { doc: CadDocument; id: string } {
  const box = execute(apply(createEmptyDocument(), 'create_material', { name: 'alu', ...material }), 'add_box', { size: [10, 10, 10] });
  const id = box.affected[0]!;
  return { doc: apply(box.document, 'assign_material', { entityIds: [id], materialName: 'alu' }), id };
}

describe('set_units keeps the physical density', () => {
  it.each(['cm', 'm', 'in', 'ft'] as const)('aluminium stays 2,780 kg/m³ from mm to %s and back', (units) => {
    const { doc, id } = aluminiumBox();
    expect(kgPerM3(doc)).toBeCloseTo(2780, 6);
    const changed = apply(doc, 'set_units', { units });
    expect(kgPerM3(changed)).toBeCloseTo(2780, 6);
    // 10 x 10 x 10 of the new unit at 2,780 kg/m³
    const side = { cm: 0.1, m: 10, in: 0.254, ft: 3.048 }[units];
    const mass = data<{ mass: number }>(changed, 'mass_properties', { entityId: id, massUnit: 'kg' }).mass;
    expect(mass / (2780 * side * side * side)).toBeCloseTo(1, 9);
    expect(kgPerM3(apply(changed, 'set_units', { units: 'mm' }))).toBeCloseTo(2780, 6);
  });

  it('says what it did: lengths keep their number, one density converted', () => {
    const { doc } = aluminiumBox();
    const result = execute(doc, 'set_units', { units: 'cm' });
    expect(result.summary).toContain('1 mm now reads 1 cm');
    expect(result.summary).toContain('1 stored density converted to g/cm³');
    expectPure(doc, () => execute(doc, 'set_units', { units: 'cm' }));
  });

  it('converts lamina densities too', () => {
    const doc = apply(createEmptyDocument(), 'create_lamina_material', AS4);
    const before = doc.composites!.materials[AS4.name]!.density!;
    const after = apply(doc, 'set_units', { units: 'cm' }).composites!.materials[AS4.name]!.density!;
    expect(after / before).toBeCloseTo(1000, 9);
  });

  it.each([{ density: 0.00278 }, { density: 2780, densityUnit: 'kg/m^3' }])('replay reads %o in the unit it was given in', (material) => {
    const { doc } = aluminiumBox(material);
    const changed = apply(doc, 'set_units', { units: 'cm' });
    expect(kgPerM3(apply(changed, 'replay_history', {}))).toBeCloseTo(2780, 6);
    const reloaded = deserializeDocument(serializeDocument(changed));
    expect(kgPerM3(apply(reloaded, 'replay_history', {}))).toBeCloseTo(2780, 6);
    const legacy = { ...changed };
    delete legacy.historyUnits;
    expect(kgPerM3(apply(legacy, 'replay_history', {}))).toBeCloseTo(2780, 6);
  });

  it('a material without a recorded step survives replay, and suppressing the unit step restores the first unit', () => {
    const { doc } = aluminiumBox();
    const seeded: CadDocument = { ...doc, materials: { ...doc.materials, loaded: { ...doc.materials['alu']!, name: 'loaded' } } };
    const changed = apply(seeded, 'set_units', { units: 'cm' });
    expect(kgPerM3(apply(changed, 'replay_history', {}), 'loaded')).toBeCloseTo(2780, 6);
    const step = changed.featureHistory.at(-1)!.id;
    const suppressed = apply(changed, 'set_step_suppressed', { stepId: step, suppressed: true });
    expect(suppressed.units).toBe('mm');
    expect(kgPerM3(suppressed)).toBeCloseTo(2780, 6);
    expect(kgPerM3(suppressed, 'loaded')).toBeCloseTo(2780, 6);
  });

  it('after clear_document the next history starts in the kept unit', () => {
    const cleared = apply(apply(aluminiumBox().doc, 'set_units', { units: 'cm' }), 'clear_document', {});
    const next = apply(apply(cleared, 'create_material', { name: 'alu', density: 2.78 }), 'set_units', { units: 'm' });
    expect(kgPerM3(next)).toBeCloseTo(2780, 6);
    expect(kgPerM3(apply(next, 'replay_history', {}))).toBeCloseTo(2780, 6);
  });
});
