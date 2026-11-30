/** PHY-12 FR-SEL-14 / D-SEL-15: cost and CO2e objectives of compare_materials / material_index on the synthetic fixture (sources stated per value). */
import { describe, expect, it } from 'vitest';
import { redactLicensedOutcome } from '@protocol/redactLicensed';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { parseMaterialLibrary } from '@core/commands/materials/libraryFormat';
import { call, ctxWith, hashOf, libraryFile, mmDocument, providerOf } from '../materials/support';
import { dataOf, empty, expectedCase, inputs, run, step, syntheticDocument, withMaterial } from './fixtures';

const CITATION = 'synthetic test fixture: selection_materials.json (round numbers, not a price list)';
const ids = inputs.synthetic.map((entry) => entry.id);

const priceParams = (material: string, value: number, unit = 'EUR/kg', accessed = '2026-01-15'): Record<string, unknown> => ({
  material,
  property: 'pricePerMass',
  value,
  unit,
  basis: 'company',
  source: { citation: CITATION, accessed },
});
const carbonParams = (material: string, value: number, boundary = 'cradle_to_gate', id?: string): Record<string, unknown> => ({
  material,
  property: 'embodiedCarbon',
  value,
  unit: 'kg/kg',
  basis: 'company',
  boundary,
  source: { citation: CITATION, licence: 'company-proprietary' },
  ...(id === undefined ? {} : { id }),
});

/** The synthetic document with every price (EUR) and every CO2e (cradle_to_gate) of selection_materials.json. */
function pricedDocument(): CadDocument {
  return inputs.synthetic.reduce(
    (doc, entry) =>
      step(
        step(doc, 'set_material_property', priceParams(entry.id, entry.costPerKg)),
        'set_material_property',
        carbonParams(entry.id, entry.co2KgPerKg),
      ),
    syntheticDocument(),
  );
}

const beam = { index: 'beam_stiffness' };
const compare = (doc: CadDocument, objectives: Record<string, unknown>[], extra: Record<string, unknown> = {}): ReturnType<typeof run> =>
  run(doc, 'compare_materials', { materials: ids, objectives, ...extra });

interface Ranked {
  readonly material: string;
  readonly rank: number;
  readonly score: number;
  readonly objectives: { readonly value: number; readonly unit: string; readonly scoped?: Record<string, unknown> }[];
}
const rankedOf = (result: ReturnType<typeof run>): Ranked[] => dataOf(result)['ranked'] as Ranked[];

/** Beam stiffness index sqrt(E GPa) / rho (Mg/m^3), by hand. */
const index = (eGPa: number, rho: number): number => Math.sqrt(eGPa) / rho;

describe('minimise cost (FR-SEL-14)', () => {
  it('ranks by price per function = EUR/kg / index: the order and the values of VC-SEL-05 relCost, best scores 1', () => {
    const result = compare(pricedDocument(), [{ ...beam, minimise: 'cost' }]);
    const ranked = rankedOf(result);
    expect(result.rejected).toBeUndefined();
    expect(ranked.map((entry) => entry.material)).toEqual(['syn_c', 'syn_a', 'syn_e', 'syn_b', 'syn_d']);
    expect(ranked[0]?.score).toBe(1);
    const relCost = (expectedCase('VC-SEL-05') as unknown as { relCost: Record<string, number> }).relCost;
    for (const entry of ranked) {
      const scoped = entry.objectives[0]?.scoped as { perFunction: number; currency: string; date: string; minimise: string };
      expect(scoped.perFunction).toBeCloseTo(relCost[entry.material] ?? Number.NaN, 9);
      expect(scoped).toMatchObject({ currency: 'EUR', date: '2026-01-15', minimise: 'cost' });
    }
    // syn_a by hand: index sqrt(70) / 2 = 4.18330, price 4 EUR/kg -> 4 / 4.18330 = 0.95618 EUR/kg per index unit
    expect(ranked.find((entry) => entry.material === 'syn_a')?.objectives[0]?.value).toBeCloseTo(index(70, 2) / 4, 12);
    expect(ranked.find((entry) => entry.material === 'syn_c')?.score).toBe(1);
    expect(ranked.find((entry) => entry.material === 'syn_a')?.score).toBeCloseTo(0.565685424949 / 0.956182887468, 9);
    expect(dataOf(result)['unverified']).toBe(false);
    expect(dataOf(result)['objectives']).toEqual([{ index: 'beam_stiffness', minimise: 'cost', currency: 'EUR' }]);
  });

  it('Pareto of (mass, cost) is the VC-SEL-05 set syn_a, syn_c, syn_d', () => {
    const result = compare(pricedDocument(), [beam, { ...beam, minimise: 'cost' }], { pareto: true });
    expect(dataOf(result)['pareto']).toEqual(expectedCase('VC-SEL-05').value);
  });

  it('excludes a material without a price with SEL_PROPERTY_MISSING and never ranks it', () => {
    const doc = withMaterial(pricedDocument(), 'syn_noprice', [
      { property: 'density', value: 3, unit: 'g/cm^3', basis: 'company', citation: CITATION },
      { property: 'E', value: 90, unit: 'GPa', basis: 'company', citation: CITATION },
    ]);
    const result = run(doc, 'compare_materials', { materials: [...ids, 'syn_noprice'], objectives: [{ ...beam, minimise: 'cost' }] });
    const excluded = dataOf(result)['excluded'] as { material: string; code: string; missing: string[] }[];
    expect(excluded).toEqual([
      expect.objectContaining({ material: 'syn_noprice', code: 'SEL_PROPERTY_MISSING', missing: ['pricePerMass'] }),
    ]);
    expect(rankedOf(result)).toHaveLength(5);
  });

  it('merges every missing name when the index input and the price are both missing', () => {
    const doc = withMaterial(pricedDocument(), 'syn_bare', [
      { property: 'density', value: 3, unit: 'g/cm^3', basis: 'company', citation: CITATION },
    ]);
    const result = run(doc, 'compare_materials', { materials: ['syn_bare'], objectives: [{ ...beam, minimise: 'cost' }] });
    expect((dataOf(result)['excluded'] as { missing: string[] }[])[0]?.missing).toEqual(['E', 'pricePerMass']);
  });

  it('refuses a ranking with two currencies by name (SEL_CURRENCY_MIXED): no exchange rate', () => {
    const doc = step(pricedDocument(), 'set_material_property', priceParams('syn_b', 33, 'USD/kg', '2026-01-16'));
    // syn_b now has an EUR and a USD price, both usable: ambiguous inside the material, not a pick
    const ambiguous = compare(doc, [{ ...beam, minimise: 'cost' }]);
    expect((dataOf(ambiguous)['excluded'] as { material: string; code: string }[]).map((entry) => [entry.material, entry.code])).toEqual([
      ['syn_b', 'SEL_PROPERTY_AMBIGUOUS'],
    ]);
    const usd = step(
      withMaterial(empty(), 'x_usd', [
        { property: 'density', value: 2, unit: 'g/cm^3', basis: 'company', citation: CITATION },
        { property: 'E', value: 70, unit: 'GPa', basis: 'company', citation: CITATION },
      ]),
      'set_material_property',
      priceParams('x_usd', 5, 'USD/lb'),
    );
    const both = { ...pricedDocument(), materials: { ...pricedDocument().materials, x_usd: usd.materials['x_usd'] as never } };
    const refused = run(both, 'compare_materials', { materials: ['syn_a', 'x_usd'], objectives: [{ ...beam, minimise: 'cost' }] });
    expect(refused.error?.code).toBe('SEL_CURRENCY_MIXED');
    expect(refused.document).toBe(both);
    expect(refused.affected).toEqual([]);
    expect(refused.summary).toContain('SEL_CURRENCY_MIXED');
    expect(refused.summary).toContain('EUR: syn_a');
    expect(refused.summary).toContain('USD: x_usd');
    // asking for one currency reads only those values: the USD material is then excluded, never converted
    const eur = run(both, 'compare_materials', {
      materials: ['syn_a', 'x_usd'],
      objectives: [{ ...beam, minimise: 'cost', currency: 'EUR' }],
    });
    expect(eur.rejected).toBeUndefined();
    expect(rankedOf(eur).map((entry) => entry.material)).toEqual(['syn_a']);
    expect((dataOf(eur)['excluded'] as { material: string; code: string }[])[0]).toMatchObject({
      material: 'x_usd',
      code: 'SEL_PROPERTY_MISSING',
    });
    const usdOnly = run(both, 'compare_materials', {
      materials: ['syn_a', 'x_usd'],
      objectives: [{ ...beam, minimise: 'cost', currency: 'USD' }],
    });
    expect(rankedOf(usdOnly).map((entry) => entry.material)).toEqual(['x_usd']);
    expect((rankedOf(usdOnly)[0]?.objectives[0]?.scoped as { currency: string }).currency).toBe('USD');
  });

  it('keeps a price in lb exact in its own unit (USD/lb read as USD/kg per the unit scale)', () => {
    const doc = step(
      withMaterial(empty(), 'm', [
        { property: 'density', value: 2, unit: 'g/cm^3', basis: 'company', citation: CITATION },
        { property: 'E', value: 70, unit: 'GPa', basis: 'company', citation: CITATION },
      ]),
      'set_material_property',
      priceParams('m', 1, 'USD/lb'),
    );
    const result = run(doc, 'material_index', { materials: ['m'], indices: ['beam_stiffness'], minimise: 'cost' });
    const scoped = ((dataOf(result)['results'] as { scoped: { perFunction: number } }[])[0] as { scoped: { perFunction: number } }).scoped;
    expect(scoped.perFunction).toBeCloseTo(1 / 0.45359237 / index(70, 2), 12);
  });
});

describe('minimise co2 (FR-SEL-14)', () => {
  it('ranks by kg CO2e per function = embodiedCarbon / index (hand-computed)', () => {
    const result = compare(pricedDocument(), [{ ...beam, minimise: 'co2' }]);
    const ranked = rankedOf(result);
    expect(ranked.map((entry) => entry.material)).toEqual(['syn_c', 'syn_a', 'syn_e', 'syn_d', 'syn_b']);
    const byHand: Record<string, number> = {
      syn_c: 2 / index(200, 8),
      syn_a: 10 / index(70, 2),
      syn_e: 12 / index(60, 2.5),
      syn_d: 30 / index(70, 1.6),
      syn_b: 40 / index(110, 4),
    };
    for (const entry of ranked) {
      const scoped = entry.objectives[0]?.scoped as { perFunction: number; boundary: string; licence: string };
      expect(scoped.perFunction).toBeCloseTo(byHand[entry.material] ?? Number.NaN, 12);
      expect(scoped).toMatchObject({ boundary: 'cradle_to_gate', licence: 'company-proprietary' });
    }
    expect(byHand['syn_c']).toBeCloseTo(1.131371, 6);
    expect(dataOf(result)['objectives']).toEqual([{ index: 'beam_stiffness', minimise: 'co2', boundary: 'cradle_to_gate' }]);
  });

  it('weights a cost and a CO2 objective together (0.5 / 0.5): scores normalised to each best', () => {
    const result = compare(pricedDocument(), [
      { ...beam, minimise: 'cost', weight: 1 },
      { ...beam, minimise: 'co2', weight: 1 },
    ]);
    const ranked = rankedOf(result);
    expect(ranked[0]?.material).toBe('syn_c');
    expect(ranked[0]?.score).toBe(1);
    expect(ranked[1]?.material).toBe('syn_a');
    // syn_a: cost best/own = 0.565685/0.956183, co2 best/own = 1.131371/2.390457
    expect(ranked[1]?.score).toBeCloseTo(0.5 * (0.565685424949 / 0.956182887468) + 0.5 * (1.131370849898 / 2.390457218669), 9);
  });

  it('refuses two boundaries in one ranking (SEL_BOUNDARY_MIXED) and reads one when asked', () => {
    const doc = step(pricedDocument(), 'set_material_property', carbonParams('syn_a', 25, 'cradle_to_grave', 'EC.grave'));
    // syn_a holds both boundaries and neither is preferred: ambiguous inside the material
    const ambiguous = compare(doc, [{ ...beam, minimise: 'co2' }]);
    expect((dataOf(ambiguous)['excluded'] as { material: string; code: string }[])[0]).toMatchObject({
      material: 'syn_a',
      code: 'SEL_PROPERTY_AMBIGUOUS',
    });
    const onlyGrave = {
      ...doc,
      materials: {
        ...doc.materials,
        syn_a: {
          ...doc.materials['syn_a'],
          propertyModels: (doc.materials['syn_a']?.propertyModels ?? []).filter(
            (model) => model.id !== 'embodiedCarbon.company.cradle_to_gate',
          ),
        },
      },
    } as CadDocument;
    const graveOnly = run(onlyGrave, 'compare_materials', { materials: ['syn_a', 'syn_c'], objectives: [{ ...beam, minimise: 'co2' }] });
    expect(graveOnly.error?.code).toBe('SEL_BOUNDARY_MIXED');
    expect(graveOnly.summary).toContain('SEL_BOUNDARY_MIXED');
    expect(graveOnly.summary).toContain('cradle_to_grave: syn_a');
    expect(graveOnly.summary).toContain('cradle_to_gate: syn_c');
    const gate = run(doc, 'compare_materials', { materials: ids, objectives: [{ ...beam, minimise: 'co2', boundary: 'cradle_to_gate' }] });
    expect(rankedOf(gate)).toHaveLength(5);
    const grave = run(doc, 'compare_materials', {
      materials: ids,
      objectives: [{ ...beam, minimise: 'co2', boundary: 'cradle_to_grave' }],
    });
    expect(rankedOf(grave).map((entry) => entry.material)).toEqual(['syn_a']);
    expect((dataOf(grave)['excluded'] as { code: string; reason: string }[]).every((entry) => entry.code === 'SEL_PROPERTY_MISSING')).toBe(
      true,
    );
    expect((dataOf(grave)['excluded'] as { reason: string }[])[0]?.reason).toContain('boundary cradle_to_grave');
  });

  it('material_index minimise co2 lists one scoped value per material and refuses mixed boundaries', () => {
    const doc = pricedDocument();
    const result = run(doc, 'material_index', { materials: ['syn_a', 'syn_c'], indices: ['beam_stiffness'], minimise: 'co2' });
    const results = dataOf(result)['results'] as { material: string; value: number; scoped: { perFunction: number } }[];
    expect(results.map((entry) => entry.material)).toEqual(['syn_a', 'syn_c']);
    expect(results[1]?.value).toBeCloseTo(index(200, 8) / 2, 12);
    expect(result.summary).toContain('best beam_stiffness: syn_c');
    const grave = step(doc, 'set_material_property', carbonParams('syn_d', 30, 'cradle_to_grave', 'EC.d.grave'));
    const withGrave = {
      ...grave,
      materials: {
        ...grave.materials,
        syn_d: {
          ...grave.materials['syn_d'],
          propertyModels: (grave.materials['syn_d']?.propertyModels ?? []).filter(
            (model) => model.id !== 'embodiedCarbon.company.cradle_to_gate',
          ),
        },
      },
    } as CadDocument;
    const refused = run(withGrave, 'material_index', { materials: ['syn_a', 'syn_d'], indices: ['beam_stiffness'], minimise: 'co2' });
    expect(refused.error?.code).toBe('SEL_BOUNDARY_MIXED');
    expect(refused.summary).toContain('SEL_BOUNDARY_MIXED');
  });
});

describe('cost / carbon edge values', () => {
  it('a typical-basis carbon value makes the ranking unverified (SEL_VALUE_UNVERIFIED), a company-basis one does not', () => {
    const doc = step(syntheticDocument(), 'set_material_property', { ...carbonParams('syn_a', 10), basis: 'typical' });
    const result = run(doc, 'compare_materials', { materials: ['syn_a'], objectives: [{ ...beam, minimise: 'co2' }] });
    expect(dataOf(result)['unverified']).toBe(true);
    expect((dataOf(result)['warnings'] as { code: string }[]).map((entry) => entry.code)).toContain('SEL_VALUE_UNVERIFIED');
  });

  it('a stored non-positive price (a hand-edited document) excludes the material instead of dividing by zero', () => {
    const doc = pricedDocument();
    const broken = {
      ...doc,
      materials: {
        ...doc.materials,
        syn_a: {
          ...doc.materials['syn_a'],
          propertyModels: (doc.materials['syn_a']?.propertyModels ?? []).map((model) =>
            model.property === 'pricePerMass' ? { ...model, form: { kind: 'constant', value: 0 } } : model,
          ),
        },
      },
    } as CadDocument;
    const result = run(broken, 'compare_materials', { materials: ['syn_a', 'syn_c'], objectives: [{ ...beam, minimise: 'cost' }] });
    expect((dataOf(result)['excluded'] as { material: string; code: string }[])[0]).toMatchObject({
      material: 'syn_a',
      code: 'SEL_PROPERTY_MISSING',
    });
    expect(rankedOf(result).map((entry) => entry.material)).toEqual(['syn_c']);
  });

  it('refuses to store a price <= 0; a biogenic (negative) carbon value is stored and excluded from a ranking with a named reason', () => {
    expect(run(syntheticDocument(), 'set_material_property', priceParams('syn_a', 0)).error?.code).toBe('PROP_FORM_INVALID');
  });

  it('stores a negative embodiedCarbon and excludes it at ranking (SEL_PROPERTY_MISSING, not positive)', () => {
    const doc = step(syntheticDocument(), 'set_material_property', carbonParams('syn_a', -2));
    const result = run(doc, 'compare_materials', { materials: ['syn_a'], objectives: [{ ...beam, minimise: 'co2' }] });
    const excluded = (dataOf(result)['excluded'] as { code: string; reason: string }[])[0];
    expect(excluded?.code).toBe('SEL_PROPERTY_MISSING');
    expect(excluded?.reason).toContain('not positive');
  });
});

describe('cost / carbon guards', () => {
  it('refuses currency without minimise cost and boundary without minimise co2 (SEL_PARAMS_INVALID)', () => {
    const doc = pricedDocument();
    expect(compare(doc, [{ ...beam, currency: 'EUR' }]).summary).toContain('SEL_PARAMS_INVALID');
    expect(compare(doc, [{ ...beam, minimise: 'cost', boundary: 'cradle_to_gate' }]).summary).toContain('SEL_PARAMS_INVALID');
    expect(run(doc, 'material_index', { materials: ['syn_a'], indices: ['tie_stiffness'], currency: 'EUR' }).summary).toContain(
      'SEL_PARAMS_INVALID',
    );
    expect(
      run(doc, 'material_index', { materials: ['syn_a'], indices: ['tie_stiffness'], minimise: 'cost', currency: 'XXX' }).rejected,
    ).toBe(true);
  });

  it('does not let a constraint, a user index or a chart axis read a price or carbon value (a currency or boundary would mix silently)', () => {
    const doc = pricedDocument();
    expect(compare(doc, [beam], { constraints: [{ property: 'pricePerMass', max: { value: 10, unit: 'EUR/kg' } }] }).summary).toContain(
      'SEL_PARAMS_INVALID',
    );
    expect(compare(doc, [{ index: 'user', exponents: { embodiedCarbon: -1 }, derivationNote: 'n' }]).summary).toContain(
      'SEL_PARAMS_INVALID',
    );
    expect(
      run(doc, 'material_chart_data', { materials: ids, x: { property: 'density' }, y: { property: 'pricePerMass' } }).summary,
    ).toContain('SEL_PARAMS_INVALID');
  });

  it('the seed library ships no price or carbon value', () => {
    const doc = syntheticDocument();
    for (const material of Object.values(doc.materials))
      expect(
        (material.propertyModels ?? []).some((model) => model.property === 'pricePerMass' || model.property === 'embodiedCarbon'),
      ).toBe(false);
  });
});

describe('storing a price or a carbon value', () => {
  const doc = syntheticDocument();
  const set = (params: Record<string, unknown>): ReturnType<typeof run> => run(doc, 'set_material_property', params);

  it('stores currency (in the unit), date, boundary, licence and source, and reloads them (persistence)', () => {
    const next = step(pricedDocument(), 'set_material_property', {
      ...priceParams('syn_a', 4.5, 'EUR/kg', '2026-02-01'),
      id: 'price.2',
      replace: false,
    });
    const reloaded = deserializeDocument(serializeDocument(next));
    const models = reloaded.materials['syn_a']?.propertyModels ?? [];
    const price = models.find((model) => model.id === 'price.2');
    expect(price).toMatchObject({
      property: 'pricePerMass',
      unit: 'EUR/kg',
      basis: 'company',
      provenance: { accessed: '2026-02-01', citation: CITATION },
    });
    const carbon = models.find((model) => model.property === 'embodiedCarbon');
    expect(carbon).toMatchObject({ condition: { boundary: 'cradle_to_gate' }, provenance: { licence: 'company-proprietary' } });
    expect(serializeDocument(reloaded)).toBe(serializeDocument(next));
  });

  it('refuses a price without a currency unit, without a date, on a basis outside the spec, in a non-mass unit', () => {
    const code = (params: Record<string, unknown>): string => set(params).summary;
    expect(code({ ...priceParams('syn_a', 4, 'MPa') })).toContain('MAT_UNIT_DIMENSION');
    expect(code({ ...priceParams('syn_a', 4, 'EUR/m') })).toContain('MAT_UNIT_DIMENSION');
    expect(code({ ...priceParams('syn_a', 4, 'EUR*USD/kg') })).toContain('MAT_UNIT_DIMENSION');
    expect(code({ ...priceParams('syn_a', 4, 'kEUR/kg') })).toContain('MAT_UNIT_INVALID');
    expect(code({ ...priceParams('syn_a', 4, 'EUR/kg', 'yesterday') })).toContain('MAT_PROVENANCE_MISSING');
    expect(code({ ...priceParams('syn_a', 4), basis: 'A' })).toContain('MAT_BASIS_NOT_ALLOWED');
    expect(code({ ...priceParams('syn_a', 4), basis: undefined })).toContain('MAT_BASIS_NOT_ALLOWED');
    expect(set(priceParams('syn_a', -1)).rejected).toBe(true);
    expect(set(priceParams('syn_a', 4, 'EUR/kg', '2026-01-15')).rejected).toBeUndefined();
  });

  it('refuses a carbon value without boundary or licence, with licensed-no-redistribution, or on a basis outside the spec', () => {
    const base = carbonParams('syn_a', 10);
    expect(set({ ...base, boundary: undefined }).summary).toContain('MAT_BOUNDARY_MISSING');
    expect(set({ ...base, boundary: 'cradle_to_cradle' }).rejected).toBe(true);
    expect(set({ ...base, source: { citation: CITATION } }).summary).toContain('MAT_LICENCE_MISSING');
    expect(set({ ...base, source: { citation: CITATION, licence: 'licensed-no-redistribution' } }).summary).toContain(
      'MAT_LICENCE_EMBED_FORBIDDEN',
    );
    expect(set({ ...base, basis: 'B' }).summary).toContain('MAT_BASIS_NOT_ALLOWED');
    expect(set({ ...base, unit: 'MPa' }).summary).toContain('MAT_UNIT_DIMENSION');
  });

  it('a loaded document with an unsourced cost value is refused at load', () => {
    const json = serializeDocument(pricedDocument());
    const parsed = JSON.parse(json) as {
      document: { materials: Record<string, { propertyModels: { property: string; provenance: Record<string, string> }[] }> };
    };
    const price = parsed.document.materials['syn_a']?.propertyModels.find((model) => model.property === 'pricePerMass');
    if (price === undefined) throw new Error('fixture');
    delete price.provenance['accessed'];
    expect(() => deserializeDocument(JSON.stringify(parsed))).toThrow(/pricePerMass needs source.accessed/);
  });

  it('define_property_model validates a price the same way (currency unit, date)', () => {
    const form = { kind: 'constant', value: 4 };
    const result = run(doc, 'define_property_model', {
      material: 'syn_a',
      model: {
        id: 'p',
        property: 'pricePerMass',
        unit: 'EUR/kg',
        variables: [],
        form,
        validity: [],
        basis: 'company',
        source: { citation: CITATION },
      },
    });
    expect(result.rejected).toBe(true);
    expect(result.summary).toContain('MAT_PROVENANCE_MISSING');
  });
});

describe('licensed values are redacted for a non-local client', () => {
  it('a value whose source.licence is licensed-no-redistribution (a loaded document) withholds the numbers of compare_materials', () => {
    const plain = pricedDocument();
    const licensed = {
      ...plain,
      materials: {
        ...plain.materials,
        syn_a: {
          ...plain.materials['syn_a'],
          propertyModels: (plain.materials['syn_a']?.propertyModels ?? []).map((model) =>
            model.property === 'embodiedCarbon'
              ? { ...model, provenance: { ...model.provenance, licence: 'licensed-no-redistribution' } }
              : model,
          ),
        },
      },
    } as CadDocument;
    const params = { materials: ['syn_a', 'syn_c'], objectives: [{ ...beam, minimise: 'co2' }] };
    const outcome = run(licensed, 'compare_materials', params);
    const local = JSON.stringify(outcome.data);
    expect(local).toMatch(/perFunction":\d/);
    const remote = redactLicensedOutcome(licensed, 'compare_materials', params, outcome);
    expect((remote.data as Record<string, unknown>)['redacted']).toBe(true);
    expect(JSON.stringify(remote.data)).not.toMatch(/perFunction":\d/);
    expect(remote.summary).toContain('redacted: true');
    const open = redactLicensedOutcome(plain, 'compare_materials', params, run(plain, 'compare_materials', params));
    expect((open.data as Record<string, unknown>)['redacted']).toBeUndefined();
  });
});

describe('several currencies on one material', () => {
  it('two prices (EUR and USD, one per currency) are ambiguous without currency and rank with currency', () => {
    const priced = (value: number, unit: string): Record<string, unknown> => ({
      ...priceParams('syn_a', value, unit),
      id: `price.${unit}`,
    });
    const doc = step(step(syntheticDocument(), 'set_material_property', priced(4, 'EUR/kg')), 'set_material_property', priced(5, 'USD/kg'));
    const none = run(doc, 'compare_materials', { materials: ['syn_a'], objectives: [{ ...beam, minimise: 'cost' }] });
    expect((dataOf(none)['excluded'] as { code: string }[])[0]?.code).toBe('SEL_PROPERTY_AMBIGUOUS');
    const usd = run(doc, 'compare_materials', { materials: ['syn_a'], objectives: [{ ...beam, minimise: 'cost', currency: 'USD' }] });
    expect((rankedOf(usd)[0]?.objectives[0]?.scoped as { currency: string; perFunction: number }).currency).toBe('USD');
    expect((rankedOf(usd)[0]?.objectives[0]?.scoped as { perFunction: number }).perFunction).toBeCloseTo(5 / index(70, 2), 12);
  });

  it('a candidate that fails a constraint does not make the ranking mixed (survivors only)', () => {
    const base = pricedDocument();
    const usd = step(
      withMaterial(base, 'x_usd', [
        { property: 'density', value: 2, unit: 'g/cm^3', basis: 'company', citation: CITATION },
        { property: 'E', value: 70, unit: 'GPa', basis: 'company', citation: CITATION },
        { property: 'Fty', value: 100, unit: 'MPa', basis: 'company', citation: CITATION },
      ]),
      'set_material_property',
      priceParams('x_usd', 5, 'USD/kg'),
    );
    const result = run(usd, 'compare_materials', {
      materials: ['syn_a', 'x_usd'],
      objectives: [{ ...beam, minimise: 'cost' }],
      constraints: [{ property: 'Fty', min: { value: 300, unit: 'MPa' } }],
    });
    expect(result.error).toBeUndefined();
    expect(rankedOf(result).map((entry) => entry.material)).toEqual(['syn_a']);
  });
});

describe('licensed carbon values in libraries (storage context)', () => {
  const withCarbon = (storage: 'embedded' | 'private'): Record<string, unknown> => {
    const file = libraryFile({
      id: 'ice',
      version: '1',
      storage,
      licence: storage === 'private' ? 'licensed-no-redistribution' : 'company-proprietary',
    });
    const materials = file['materials'] as { propertyModels: unknown[] }[];
    materials[0]?.propertyModels.push({
      id: 'EC.gate',
      property: 'embodiedCarbon',
      unit: 'kg/kg',
      variables: [],
      validity: [],
      form: { kind: 'constant', value: 7.5 },
      basis: 'typical',
      condition: { boundary: 'cradle_to_gate' },
      provenance: { citation: 'synthetic library', licence: 'licensed-no-redistribution' },
    });
    return file;
  };

  it('a private library may hold a licensed value; an embedded one is refused (MAT_LICENCE_EMBED_FORBIDDEN)', () => {
    expect(parseMaterialLibrary(withCarbon('private')).ok).toBe(true);
    const embedded = parseMaterialLibrary(withCarbon('embedded'));
    expect(embedded.ok).toBe(false);
    expect(embedded.ok === false && embedded.code).toBe('MAT_LICENCE_EMBED_FORBIDDEN');
  });

  it('compare_materials over the imported private record is withheld from a non-local client', () => {
    const file = withCarbon('private');
    const parsed = parseMaterialLibrary(file);
    if (!parsed.ok) throw new Error(parsed.message);
    const ctx = ctxWith(providerOf(parsed.library));
    const doc = call(mmDocument(), 'import_material_library', { libraryId: 'ice', version: '1', sha256: hashOf(file) }, ctx).document;
    const params = { materials: ['aa7075_t6'], objectives: [{ ...beam, minimise: 'co2' }] };
    const outcome = call(doc, 'compare_materials', params, ctx);
    expect(JSON.stringify(outcome.data)).toMatch(/perFunction":\d/);
    const remote = redactLicensedOutcome(doc, 'compare_materials', params, outcome);
    expect((remote.data as Record<string, unknown>)['redacted']).toBe(true);
    expect(JSON.stringify(remote.data)).not.toMatch(/perFunction":\d/);
  });
});
