/**
 * Property catalogue (PHY-01 §3.2): name -> canonical unit (which fixes the dimension), positivity and owning pack. Open/closed: a pack
 * adds its rows here instead of adding `switch`es.
 */

import type { Basis } from './propertyModel';

export interface PropertyCatalogEntry {
  readonly name: string;
  readonly canonicalUnit: string;
  readonly positive: boolean;
  readonly strength: boolean;
  readonly ownerPack: string;
  readonly description: string;
  /** Inclusive bounds every value of a model must respect (PHY-15 emissivity / absorptivity in [0, 1]); absent = unbounded. */
  readonly range?: { readonly min: number; readonly max: number };
  /** Cost / carbon rule of the value (PHY-12 §3.3): currency per mass with a dated source, or mass CO2e per mass with a boundary and a licence flag. */
  readonly scoped?: 'currencyPerMass' | 'carbonPerMass';
  /** Bases a value of this property may carry (absent = any). */
  readonly allowedBases?: readonly Basis[];
}

const SCOPES = {
  pricePerMass: { scoped: 'currencyPerMass', allowedBases: ['supplier_unstated', 'company'] },
  embodiedCarbon: { scoped: 'carbonPerMass', allowedBases: ['typical', 'company'] },
} as const;

const row = (
  name: string,
  canonicalUnit: string,
  description: string,
  options: { positive?: boolean; strength?: boolean; ownerPack?: string; range?: { min: number; max: number } } = {},
): PropertyCatalogEntry => ({
  name,
  canonicalUnit,
  positive: options.positive ?? true,
  strength: options.strength ?? false,
  ownerPack: options.ownerPack ?? '08 MAT',
  description,
  ...(options.range === undefined ? {} : { range: options.range }),
  ...(Object.hasOwn(SCOPES, name) ? SCOPES[name as keyof typeof SCOPES] : {}),
});

const PROPERTY_CATALOG: readonly PropertyCatalogEntry[] = [
  row('density', 'kg/m^3', 'mass density'),
  row('E', 'Pa', "Young's modulus (tension)"),
  row('Ec', 'Pa', "Young's modulus (compression)"),
  row('G', 'Pa', 'shear modulus'),
  row('nu', '1', "Poisson's ratio"),
  row('Ftu', 'Pa', 'ultimate tensile strength', { strength: true }),
  row('Fty', 'Pa', 'tensile yield strength', { strength: true }),
  row(
    'Et',
    'Pa',
    'tangent (hardening) modulus beyond yield of the linear isotropic hardening law sigma = Y + Et (eps - Y/E), 0 < Et < E (omit the property for Et = 0)',
    { ownerPack: 'PHY-16' },
  ),
  row('Fcy', 'Pa', 'compressive yield strength', { strength: true }),
  row('Fsu', 'Pa', 'ultimate shear strength', { strength: true }),
  row('Fbru', 'Pa', 'ultimate bearing strength', { strength: true }),
  row('Fbry', 'Pa', 'bearing yield strength', { strength: true }),
  row('elongation', '1', 'elongation at break'),
  row('cte', '1/K', 'coefficient of thermal expansion', { positive: false }),
  row('k', 'W/(m*K)', 'thermal conductivity'),
  row('cp', 'J/(kg*K)', 'specific heat capacity'),
  row('thermalStrain', '1', 'thermal strain (L - L_ref)/L_ref', { positive: false, ownerPack: 'PHY-01' }),
  row('pipingAllowableStress', 'Pa', 'basic allowable stress S / S_h of a piping code table at temperature', { ownerPack: '07 PST' }),
  row('thermalDiffusivity', 'm^2/s', 'thermal diffusivity', { ownerPack: 'PHY-01' }),
  row('diffusionRate', '1/s', 'thermally activated rate (Arrhenius)', { ownerPack: 'PHY-01' }),
  row('rateFactor', '1', 'dimensionless strain-rate multiplier of a flow stress', { ownerPack: 'PHY-01' }),
  row('maxServiceTemperature', 'K', 'maximum continuous service temperature: a constraint of material selection, never a model input', {
    ownerPack: '12 SEL',
  }),
  row(
    'pricePerMass',
    'EUR/kg',
    'price per mass in any one currency atom (EUR/kg, USD/lb; no exchange rates); needs source.accessed (the price date)',
    { ownerPack: '12 SEL' },
  ),
  row(
    'embodiedCarbon',
    '1',
    'embodied carbon, mass CO2e per mass (kg/kg; may be <= 0 for biogenic carbon, then never ranked); needs condition.boundary (cradle_to_gate | cradle_to_grave) and source.licence',
    { positive: false, ownerPack: '12 SEL' },
  ),
  row('structuralLossFactor', '1', 'structural (hysteretic) damping loss factor eta, written as *DAMPING,STRUCTURAL', {
    positive: false,
    ownerPack: 'PHY-09',
  }),
  row('TML', '1', 'ASTM E595 total mass loss, mass fraction (enter in % with unit "%")', { positive: false, ownerPack: 'PHY-14' }),
  row('CVCM', '1', 'ASTM E595 collected volatile condensable material, mass fraction (unit "%")', { positive: false, ownerPack: 'PHY-14' }),
  row('WVR', '1', 'ASTM E595 water vapour regained, mass fraction (unit "%")', { positive: false, ownerPack: 'PHY-14' }),
  row('RML', '1', 'recovered mass loss (ECSS-Q-ST-70-02: TML minus water regained), mass fraction (unit "%")', {
    positive: false,
    ownerPack: 'PHY-14',
  }),
  row('moistureDiffusivity', 'm^2/s', 'Fickian moisture diffusivity through the thickness', { ownerPack: 'PHY-14' }),
  row('moistureSaturation', '1', 'equilibrium moisture content, mass fraction (unit "%")', { positive: false, ownerPack: 'PHY-14' }),
  row('cme', '1', 'coefficient of moisture expansion: strain per unit moisture mass fraction (unit "1/%" = strain per % moisture)', {
    positive: false,
    ownerPack: 'PHY-14',
  }),
  row('aoErosionYield', 'm^3', 'atomic-oxygen erosion yield: volume eroded per incident atom (enter 3e-24 with unit "cm^3")', {
    ownerPack: 'PHY-14',
  }),
  row('electricalResistivity', 'ohm*m', 'electrical resistivity rho; R = rho L / A (bond-path straps)', { ownerPack: 'PHY-15' }),
  row('emissivityIr', '1', 'thermal infrared emissivity in [0, 1]; condition opticalKind hemispherical_total | normal_total', {
    positive: false,
    ownerPack: 'PHY-15',
    range: { min: 0, max: 1 },
  }),
  row('absorptivitySolar', '1', 'solar absorptivity in [0, 1]; condition lifeState BOL | EOL', {
    positive: false,
    ownerPack: 'PHY-15',
    range: { min: 0, max: 1 },
  }),
];

export function catalogEntry(name: string): PropertyCatalogEntry | undefined {
  return PROPERTY_CATALOG.find((entry) => entry.name === name);
}
