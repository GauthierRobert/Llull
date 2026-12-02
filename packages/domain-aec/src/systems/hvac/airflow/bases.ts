/**
 * Airflow bases (TR-HVC-07, FR-HVC-05): pure functions of a space's area and volume and EXPLICIT rates; each returns the flow and the values it used
 * (traceability). Rates are project / rule-set data and never defaulted (TR-HVC-11); only physical constants live here.
 *   air_changes   Q = V n / 3600
 *   ashrae_62_1   Vbz = Rp Pz + Ra Az, Voz = Vbz / Ez                       (L/s)
 *   en_16798_1    q = n qp + A qB                                           (L/s)
 *   sensible_load Q = P / (rho cp dT) with the density of the system air
 *   it_load       Q[cfm] = 3.16 P[W] / dT[degF] (data-centre rule, standard air), converted to m3/s
 * @invariant pure; flows in m3/s, areas m2, volumes m3; a missing input names its field, an out-of-range one is invalid; never a silent default
 */

import type { AirflowBasis } from '../model';

/** Specific heat of air, J/(kg K) (physical constant; `specificHeatJPerKgK` overrides it). */
const CP_AIR_J_KGK = 1006;
/** Data-centre rule constant: cfm = 3.16 W / dT[degF] (ASHRAE TC 9.9, HVC-S14). */
const IT_CFM_PER_W_DEGF = 3.16;
const CFM_TO_M3S = 0.00047194745;
const DEGF_PER_K = 1.8;

export interface AirflowRates {
  readonly ach?: number | undefined;
  readonly people?: number | undefined;
  readonly rpLsPerPerson?: number | undefined;
  readonly raLsPerM2?: number | undefined;
  readonly zoneEffectiveness?: number | undefined;
  readonly qpLsPerPerson?: number | undefined;
  readonly qbLsPerM2?: number | undefined;
  readonly loadW?: number | undefined;
  readonly deltaTK?: number | undefined;
  readonly specificHeatJPerKgK?: number | undefined;
}

export interface SpaceMeasure {
  readonly areaM2: number;
  readonly volumeM3: number;
}

export type AirflowOutcome =
  | { readonly ok: true; readonly flowM3s: number; readonly values: Readonly<Record<string, number>> }
  | { readonly ok: false; readonly missing: readonly string[]; readonly invalid: readonly string[] };

const REQUIRED: Readonly<Record<AirflowBasis, readonly (keyof AirflowRates)[]>> = {
  air_changes: ['ach'],
  ashrae_62_1: ['people', 'rpLsPerPerson', 'raLsPerM2', 'zoneEffectiveness'],
  en_16798_1: ['people', 'qpLsPerPerson', 'qbLsPerM2'],
  sensible_load: ['loadW', 'deltaTK'],
  it_load: ['loadW', 'deltaTK'],
};

/** Inputs that must be strictly positive (the others, rates and counts, may be 0). */
const POSITIVE: ReadonlySet<keyof AirflowRates> = new Set(['ach', 'zoneEffectiveness', 'loadW', 'deltaTK', 'specificHeatJPerKgK']);

/** Names of the inputs `basis` reads (for descriptions and the missing list). */
export const requiredRates = (basis: AirflowBasis): readonly string[] => REQUIRED[basis];

type Failure = Extract<AirflowOutcome, { ok: false }>;

function checked(basis: AirflowBasis, rates: AirflowRates): Failure | { readonly given: Record<string, number> } {
  const missing = REQUIRED[basis].filter((key) => rates[key] === undefined);
  const given: Record<string, number> = {};
  const invalid: string[] = [];
  for (const [key, value] of Object.entries(rates)) {
    if (value === undefined) continue;
    const name = key as keyof AirflowRates;
    const bad = !Number.isFinite(value) || (POSITIVE.has(name) ? !(value > 0) : !(value >= 0));
    if (bad && (REQUIRED[basis].includes(name) || name === 'specificHeatJPerKgK')) invalid.push(key);
    given[key] = value;
  }
  return missing.length > 0 || invalid.length > 0 ? { ok: false, missing, invalid } : { given };
}

/** The flow `basis` asks of a space measuring `space`, with the values used. */
export function airflowOf(basis: AirflowBasis, rates: AirflowRates, space: SpaceMeasure, densityKgM3: number | null): AirflowOutcome {
  const checkedRates = checked(basis, rates);
  if ('ok' in checkedRates) return checkedRates;
  const { given } = checkedRates;
  const read = (key: keyof AirflowRates): number => given[key] as number;
  const done = (flowM3s: number, values: Record<string, number>): AirflowOutcome =>
    flowM3s > 0 && Number.isFinite(flowM3s)
      ? { ok: true, flowM3s, values: { ...values, areaM2: space.areaM2, volumeM3: space.volumeM3 } }
      : { ok: false, missing: [], invalid: ['flow'] };
  switch (basis) {
    case 'air_changes':
      return done((space.volumeM3 * read('ach')) / 3600, { ach: read('ach') });
    case 'ashrae_62_1': {
      const vbzLs = read('rpLsPerPerson') * read('people') + read('raLsPerM2') * space.areaM2;
      const vozLs = vbzLs / read('zoneEffectiveness');
      return done(vozLs / 1000, { ...given, vbzLs, vozLs });
    }
    case 'en_16798_1': {
      const qLs = read('people') * read('qpLsPerPerson') + space.areaM2 * read('qbLsPerM2');
      return done(qLs / 1000, { ...given, qLs });
    }
    case 'sensible_load': {
      if (densityKgM3 === null) return { ok: false, missing: ['systemId'], invalid: [] };
      const cp = given['specificHeatJPerKgK'] ?? CP_AIR_J_KGK;
      return done(read('loadW') / (densityKgM3 * cp * read('deltaTK')), { ...given, densityKgM3, specificHeatJPerKgK: cp });
    }
    case 'it_load': {
      const deltaTF = read('deltaTK') * DEGF_PER_K;
      const cfm = (IT_CFM_PER_W_DEGF * read('loadW')) / deltaTF;
      return done(cfm * CFM_TO_M3S, { ...given, deltaTF, flowCfm: cfm });
    }
  }
}
