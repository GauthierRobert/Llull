/** Cost and embodied-carbon values (PHY-12 §3.3, FR-SEL-14): the unit, basis, date, boundary and licence rules checked wherever such a value is stored or loaded. */

import { currencyPerMass, isUnitFailure, parseUnit } from '../lib/quantity';
import { LICENCE_FLAGS } from './materialLibrary';
import { catalogEntry } from './propertyCatalog';
import { CARBON_BOUNDARIES, type Basis } from './propertyModel';

export interface ScopedProblem {
  readonly code: string;
  /** Field of the value the problem is about: unit, basis, source, boundary. */
  readonly field: 'unit' | 'basis' | 'source' | 'boundary' | 'value';
  readonly message: string;
}

export interface ScopedValue {
  readonly property: string;
  readonly unit: string;
  readonly basis: Basis;
  readonly accessed?: string | undefined;
  readonly licence?: string | undefined;
  readonly boundary?: string | undefined;
  /** The constant value, when the value is a constant. */
  readonly value?: number | undefined;
}

const problem = (code: string, field: ScopedProblem['field'], message: string): ScopedProblem => ({ code, field, message });

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * First problem of a pricePerMass / embodiedCarbon value, or null (any other property: null).
 * @invariant licensed-no-redistribution is refused unless `storage` is 'private' (a private library never reaches a document file); a price is > 0, a carbon value may be <= 0 (biogenic) and is excluded at ranking;
 * pricePerMass: a unit of exactly one currency atom per mass, basis supplier_unstated | company, a YYYY-MM-DD source.accessed;
 *   embodiedCarbon: basis typical | company, a boundary and a source.licence from LICENCE_FLAGS (the unit is the catalogue's dimensionless mass / mass)
 */
export function scopedProblem(value: ScopedValue, storage: 'document' | 'embedded' | 'private' = 'document'): ScopedProblem | null {
  const entry = catalogEntry(value.property);
  if (entry?.scoped === undefined) return null;
  if (value.licence === 'licensed-no-redistribution' && storage !== 'private')
    return problem(
      'MAT_LICENCE_EMBED_FORBIDDEN',
      'source',
      'values under licensed-no-redistribution stay in a private library: a document value is embedded in the file',
    );
  if (entry.scoped === 'currencyPerMass' && value.value !== undefined && !(value.value > 0))
    return problem('PROP_FORM_INVALID', 'value', `${value.property} must be > 0, got ${value.value}`);
  if (entry.allowedBases !== undefined && !entry.allowedBases.includes(value.basis))
    return problem(
      'MAT_BASIS_NOT_ALLOWED',
      'basis',
      `${value.property} takes a basis of ${entry.allowedBases.join(' | ')}, got '${value.basis}'`,
    );
  if (entry.scoped === 'currencyPerMass') {
    const parsed = parseUnit(value.unit);
    if (isUnitFailure(parsed) || currencyPerMass(parsed) === null)
      return problem(
        'MAT_UNIT_DIMENSION',
        'unit',
        `pricePerMass needs one currency per mass such as 'EUR/kg' or 'USD/lb', got '${value.unit}'`,
      );
    if (value.accessed === undefined || !ISO_DATE.test(value.accessed))
      return problem('MAT_PROVENANCE_MISSING', 'source', 'pricePerMass needs source.accessed (the price date, YYYY-MM-DD)');
    return null;
  }
  if (value.boundary === undefined || !(CARBON_BOUNDARIES as readonly string[]).includes(value.boundary))
    return problem('MAT_BOUNDARY_MISSING', 'boundary', `embodiedCarbon needs boundary ${CARBON_BOUNDARIES.join(' | ')}`);
  if (value.licence === undefined || !(LICENCE_FLAGS as readonly string[]).includes(value.licence))
    return problem('MAT_LICENCE_MISSING', 'source', `embodiedCarbon needs source.licence, one of ${LICENCE_FLAGS.join(', ')}`);
  return null;
}
