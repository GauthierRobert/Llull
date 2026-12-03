/**
 * Findings of `check_equipment` for one envelope assembly (S3P-M8 air cooler, fired heater, compressor, skid, imported shape): the missing weight and the
 * nozzle flanges. The body is an envelope, so reviewRequired is always true and the vendor drawing is named in `notChecked`. Pure.
 */

import type { EquipmentElement } from '@aec/building/types';
import { appendAll } from '@lib/appendAll';
import { issuesOf, warning, type ElementCheck, type Found } from './findings';
import { nozzleFindings } from './nozzleFindings';

export const ASSEMBLY_REVIEW_REASON =
  'the assembly is an envelope of boxes and cylinders, not a vendor model: its dimensions, duty and nozzle loads must be confirmed against the vendor drawing';

const NOT_CHECKED = [
  'duty, driver and process design',
  'pressure rating of coils, headers and casings',
  'nozzle loads',
  'envelope against the vendor drawing',
];

/**
 * @param element an assembly (`plant.template.kind === 'assembly'`)
 * @invariant a missing weight is a warning (floor loads and the foundation mass ratio see 0 kg); reviewRequired is always true, so a clean assembly is pass_with_review
 */
export function checkAssembly(element: EquipmentElement): ElementCheck {
  const plant = element.plant;
  if (plant === undefined || plant.template.kind !== 'assembly') return { issues: [], reviewRequired: false };
  const { template } = plant;
  const found: Found[] = [];
  if (template.weightKg === undefined)
    found.push(
      warning('EQP_DESIGN_DATA_MISSING', `no weightKg: the ${template.type} has no generic weight, floor loads see 0 kg`, 'weightKg'),
    );
  appendAll(found, nozzleFindings(template, plant.nozzles));
  return { issues: issuesOf(element, found), reviewRequired: true, reviewReason: ASSEMBLY_REVIEW_REASON, notChecked: NOT_CHECKED };
}
