/**
 * Insulation of a line (02 RTE §5.10): the thickness is given or read from the spec's insulation table by code, size and design temperature; the
 * envelope diameter is the pipe outside diameter + 2 x thickness. Pure.
 */

import type { LineInsulation, RoutedPart } from '@aec/plant/types';
import type { InsulationClass, InsulationExclusion } from './insulationBounds';
import { isMiss, type SpecLookup, type SpecMiss } from './specLookup';

/** The request that reads `insulation` (a spec-sourced record) from the table again, keeping a material the user gave. */
export const rereadRequest = (insulation: LineInsulation): InsulationRequest => ({
  code: insulation.code,
  thickness: 'fromSpec',
  ...(insulation.materialExplicit === true && insulation.material !== undefined ? { material: insulation.material } : {}),
  ...(insulation.exclusions === undefined ? {} : { exclusions: insulation.exclusions }),
});

export interface InsulationRequest {
  readonly code: string;
  /** mm, or `fromSpec` to read the spec's table. */
  readonly thickness: number | 'fromSpec';
  readonly material?: string | undefined;
  /** Per component class thickness overrides (0 = bare); at most one rule per class. */
  readonly exclusions?: readonly InsulationExclusion[] | undefined;
}

const CLASS_OF_KIND: Readonly<Record<RoutedPart['kind'], InsulationClass>> = {
  pipe: 'pipe',
  elbow: 'elbow',
  tee: 'branch',
  olet: 'branch',
  stubIn: 'branch',
  reducer: 'reducer',
  flange: 'flange',
  gasket: 'flange',
  boltSet: 'flange',
  sleeve: 'flange',
  valve: 'valve',
  inline: 'instrument',
  cap: 'cap',
};

/** The insulation class of a routed part. */
export const insulationClassOf = (part: Pick<RoutedPart, 'kind'>): InsulationClass => CLASS_OF_KIND[part.kind];

/**
 * Insulation thickness round a component class of a line: its exclusion rule when it has one (0 = bare), else the default (pipe pieces and elbows at the line thickness, every other class bare).
 * @invariant a line without exclusions behaves exactly as before the rules existed
 */
export function classInsulationMm(insulation: LineInsulation | undefined, cls: InsulationClass): number {
  if (insulation === undefined) return 0;
  const rule = insulation.exclusions?.find((candidate) => candidate.class === cls);
  if (rule !== undefined) return rule.thicknessMm;
  return cls === 'pipe' || cls === 'elbow' ? insulation.thicknessMm : 0;
}

export const partInsulationMm = (insulation: LineInsulation | undefined, part: Pick<RoutedPart, 'kind'>): number =>
  classInsulationMm(insulation, insulationClassOf(part));

/** The exclusion rules as one text ("valve bare, flange bare, instrument 25 mm"), or null when the line has none. */
export function exclusionNote(insulation: LineInsulation | undefined): string | null {
  const rules = insulation?.exclusions ?? [];
  if (rules.length === 0) return null;
  return rules.map((rule) => `${rule.class} ${rule.thicknessMm === 0 ? 'bare' : `${rule.thicknessMm} mm`}`).join(', ');
}

/**
 * The insulation record for a line of size `dn` at `designTempC`.
 * @failure fromSpec without a design temperature, a spec without a table or without a row for the code / size / temperature -> the spec miss
 */
export function resolveInsulation(
  lookup: SpecLookup,
  dn: number,
  designTempC: number | undefined,
  request: InsulationRequest,
): LineInsulation | SpecMiss {
  const material = request.material === undefined ? {} : { material: request.material };
  const exclusions = request.exclusions === undefined || request.exclusions.length === 0 ? {} : { exclusions: request.exclusions };
  if (request.thickness !== 'fromSpec')
    return { code: request.code, thicknessMm: request.thickness, ...material, ...exclusions, source: 'explicit' };
  if (designTempC === undefined)
    return {
      miss: 'RTE_SPEC_NO_COMPONENT',
      detail: `insulation "${request.code}" from the spec needs the line design temperature (designTempC) to pick the table row`,
      ids: [],
      paths: ['designTempC'],
    };
  const choice = lookup.insulation(request.code, dn, designTempC);
  if (isMiss(choice)) return choice;
  return {
    code: request.code,
    thicknessMm: choice.thicknessMm,
    material: request.material ?? choice.material,
    ...(request.material === undefined ? {} : { materialExplicit: true }),
    ...exclusions,
    source: 'spec',
    row: choice.row,
  };
}

/** Outer diameter of the insulation around a pipe of outside diameter `odMm`. */
export const envelopeDiameter = (odMm: number, insulation: Pick<LineInsulation, 'thicknessMm'>): number =>
  odMm + 2 * insulation.thicknessMm;
