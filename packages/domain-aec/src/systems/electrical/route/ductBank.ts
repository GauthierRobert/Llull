/**
 * Duct bank section (S3P-ELE-02): `rows` x `columns` conduits at `pitchMm` in a concrete envelope `coverMm` thick all round. Pure closed forms, mm and mm^2:
 * envelope width = (columns - 1) x pitch + OD + 2 x cover (height likewise with rows); net concrete = envelope area - ways x pi OD^2 / 4.
 * @invariant a way is one conduit of the configured trade size; the way count is rows x columns
 */

import type { ContainmentSpec, DuctBankConfig } from '../model';

export interface DuctBankSection {
  readonly config: DuctBankConfig;
  readonly ways: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly conduitOdMm: number;
  readonly conduitIdMm: number;
  /** Concrete cross-section net of the conduit voids, mm^2. */
  readonly concreteAreaMm2: number;
}

/** The configuration `name` of `spec`, if it has one. */
export const ductBankConfig = (spec: ContainmentSpec, name: string | undefined): DuctBankConfig | undefined =>
  spec.ductBanks?.find((config) => config.name === name);

/** The section of configuration `name` under `spec`, or null when the configuration or its conduit size is not in the spec. */
export function ductBankSection(spec: ContainmentSpec, name: string | undefined): DuctBankSection | null {
  const config = ductBankConfig(spec, name);
  const conduit = config === undefined ? undefined : spec.conduitSizes.find((size) => size.size === config.conduitSize);
  if (config === undefined || conduit === undefined) return null;
  const conduitOdMm = conduit.outerDiameterMm ?? conduit.innerDiameterMm;
  const widthMm = (config.columns - 1) * config.pitchMm + conduitOdMm + 2 * config.coverMm;
  const heightMm = (config.rows - 1) * config.pitchMm + conduitOdMm + 2 * config.coverMm;
  const ways = config.rows * config.columns;
  return {
    config,
    ways,
    widthMm,
    heightMm,
    conduitOdMm,
    conduitIdMm: conduit.innerDiameterMm,
    concreteAreaMm2: widthMm * heightMm - (ways * Math.PI * conduitOdMm * conduitOdMm) / 4,
  };
}
