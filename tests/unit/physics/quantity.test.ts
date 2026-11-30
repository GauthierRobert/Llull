/** lib/quantity: unit grammar shared by the PHY-00 judge and PHY-01 property models. */
import { describe, expect, it } from 'vitest';
import { convertValue, currencyPerMass, CURRENCIES, isUnitFailure, parseUnit, sameDimension } from '@lib/quantity';

const convert = (value: number, from: string, to: string): number => {
  const result = convertValue(value, from, to);
  if (isUnitFailure(result)) throw new Error(result.message);
  return result.value;
};

describe('lib/quantity', () => {
  it('converts prefixed and compound units', () => {
    expect(convert(92.7e6, 'Pa', 'MPa')).toBeCloseTo(92.7, 12);
    expect(convert(1, 'W/(m*K)', 'W/(mm*K)')).toBeCloseTo(1e-3, 15);
    expect(convert(1, 'J/(kg*K)', 'J/(g*K)')).toBeCloseTo(1e-3, 15);
    expect(convert(1, 'ksi', 'MPa')).toBeCloseTo(6.894757293168361, 12);
    expect(convert(1, 'kJ/mol', 'J/mol')).toBe(1000);
    expect(convert(2, 'm^2', 'mm^2')).toBeCloseTo(2e6, 6);
    expect(convert(1, 'h', 's')).toBe(3600);
    expect(convert(1, 'N·m', 'J')).toBe(1);
    expect(convert(100, '%', '1')).toBe(1);
    expect(convert(1, '1e-5', 'ppm')).toBeCloseTo(10, 12);
    expect(convert(1, '1/degC', '1/K')).toBe(1);
  });

  it('reads shorthand exponents (m3, cm², s2) like carets, but not a number exponent', () => {
    expect(convert(7850, 'kg/m3', 'g/cm^3')).toBeCloseTo(7.85, 12);
    expect(convert(7.85, 'g/cm3', 'kg/m^3')).toBeCloseTo(7850, 9);
    expect(convert(1, 'mm²', 'm^2')).toBeCloseTo(1e-6, 18);
    expect(convert(1, 'm³', 'mm3')).toBeCloseTo(1e9, 3);
    expect(convert(9.81, 'm/s2', 'mm/s^2')).toBeCloseTo(9810, 9);
    expect(convert(1, '1e5', '1')).toBe(1e5);
  });

  it('converts absolute temperatures affinely', () => {
    expect(convert(-196, 'degC', 'K')).toBeCloseTo(77.15, 12);
    expect(convert(-320, 'degF', 'K')).toBeCloseTo(77.59444444444, 9);
    expect(convert(212, 'degF', 'degC')).toBeCloseTo(100, 12);
  });

  it('refuses unknown units and mismatched dimensions', () => {
    for (const bad of ['furlong', 'm^', '(m', 'm*', '', 'kmin', '0']) expect(isUnitFailure(parseUnit(bad)), bad).toBe(true);
    const mismatch = convertValue(1, 'MPa', 'mm');
    expect(isUnitFailure(mismatch) && mismatch.code).toBe('MAT_UNIT_DIMENSION');
    expect(isUnitFailure(convertValue(1, 'x', 'm')) && 'invalid').toBe('invalid');
    expect(isUnitFailure(convertValue(1, 'm', 'x'))).toBe(true);
  });
});

describe('lib/quantity currencies (PHY-12 D-SEL-15)', () => {
  const unitOf = (text: string): ReturnType<typeof parseUnit> => parseUnit(text);
  const currencyOfUnit = (text: string): string | null => {
    const parsed = unitOf(text);
    return isUnitFailure(parsed) ? null : currencyPerMass(parsed);
  };

  it('reads a currency per mass and converts the mass part only', () => {
    expect(currencyOfUnit('EUR/kg')).toBe('EUR');
    expect(currencyOfUnit('USD/lb')).toBe('USD');
    expect(currencyOfUnit('JPY/t')).toBe('JPY');
    expect(convertValue(1000, 'EUR/t', 'EUR/kg')).toEqual({ value: 1 });
    const lb = convertValue(1, 'USD/lb', 'USD/kg');
    expect('value' in lb && lb.value).toBeCloseTo(1 / 0.45359237, 12);
    for (const code of CURRENCIES) expect(currencyOfUnit(`${code}/kg`)).toBe(code);
  });

  it('never converts between two currencies: each is its own dimension (no exchange rate)', () => {
    const result = convertValue(1, 'EUR/kg', 'USD/kg');
    expect(isUnitFailure(result) && result.code).toBe('MAT_UNIT_DIMENSION');
    expect(convertValue(1, 'EUR', 'USD')).toMatchObject({ code: 'MAT_UNIT_DIMENSION' });
    expect(convertValue(1, 'EUR', 'kg')).toMatchObject({ code: 'MAT_UNIT_DIMENSION' });
    expect(convertValue(1, 'EUR/kg', 'MPa')).toMatchObject({ code: 'MAT_UNIT_DIMENSION' });
    const eur = unitOf('EUR');
    const usd = unitOf('USD');
    expect(!isUnitFailure(eur) && !isUnitFailure(usd) && sameDimension(eur.dimension, usd.dimension)).toBe(false);
    expect(!isUnitFailure(eur) && sameDimension(eur.dimension, eur.dimension)).toBe(true);
  });

  it('a currency ratio is dimensionless; a physical unit never reads as a currency', () => {
    expect(convertValue(3, 'EUR/EUR', '1')).toEqual({ value: 3 });
    expect(currencyOfUnit('kg/kg')).toBeNull();
    expect(currencyOfUnit('1/kg')).toBeNull();
    expect(currencyOfUnit('MPa')).toBeNull();
  });

  it('refuses hostile currency strings: prefixes, unknown codes, products of currencies, fractional / squared currency, wrong mass power', () => {
    for (const text of ['kEUR/kg', 'mEUR', 'EURO/kg', 'eur/kg', 'XXX/kg', 'EUR kg', 'EUR//kg', 'EUR/', '/kg', '(EUR/kg', 'EUR^x']) {
      expect(isUnitFailure(unitOf(text)), text).toBe(true);
    }
    for (const text of ['EUR', 'EUR/m', 'EUR*USD/kg', 'EUR^2/kg', 'EUR^0.5/kg', 'EUR/kg^2', 'EUR*kg', 'EUR/kg/kg', 'EUR/g/s']) {
      expect(currencyOfUnit(text), text).toBeNull();
    }
  });
});
